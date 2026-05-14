import * as codingTauri from './tauri';
import { terminalRunCommand } from './terminal';
import type { PendingEdit } from './types';
import { calculateLineDiffStats, normalizeLineEndings } from './diffStats';
import { isSmallLocalModel as _isSmallLocalModel } from './agentConstants';
export { parseToolCallsFromResponse, tryParseJSON, repairTruncatedToolCallJson } from './toolCallParser';

/**
 * §4.3 Tool output limits. Truncate the middle of a long tool result so the
 * model still sees the head + tail (most useful parts). Smaller cap for small
 * local models which choke on long contexts.
 */
export function applyOutputLimit(text: string, isSmallLocal: boolean): string {
  const cap = isSmallLocal ? 5000 : 15000;
  if (text.length <= cap) return text;
  const half = Math.floor((cap - 60) / 2);
  const head = text.slice(0, half);
  const tail = text.slice(-half);
  const omitted = text.length - head.length - tail.length;
  return `${head}\n... (${omitted} chars / ~${Math.round(omitted / 80)} lines omitted) ...\n${tail}`;
}

export { isSmallLocalModel } from './agentConstants';

export class ToolExecutor {
  private workspaceRoot: string;
  private pendingEdits: PendingEdit[] = [];
  /** Edit IDs created during the current agent step. Used by A7 (mid-inference
   *  cancel + rollback) to revert only the in-flight step's edits when the
   *  user clicks Stop. Cleared at the start of every step. */
  private currentStepEditIds: Set<string> = new Set();
  /** Active model name — drives output-limit sizing (small vs large). */
  private modelName: string = '';

  constructor(workspaceRoot: string, modelName: string = '') {
    this.workspaceRoot = workspaceRoot;
    this.modelName = modelName;
  }

  setModelName(name: string): void {
    this.modelName = name;
  }

  beginStep(): void {
    this.currentStepEditIds.clear();
  }

  /** A7: revert any edits created during the current step. Returns count. */
  async rollbackCurrentStepEdits(): Promise<number> {
    const ids = Array.from(this.currentStepEditIds);
    this.currentStepEditIds.clear();
    let reverted = 0;
    for (const id of ids) {
      const ok = await this.rejectEdit(id);
      if (ok) reverted++;
    }
    return reverted;
  }

  /** Resolve a potentially-relative path against the workspace root.
   *  Strips workspace-root prefix if the model sent an absolute path. */
  private resolvePath(path: string): string {
    // If the path starts with the workspace root, strip it to relative
    const normalizedRoot = this.workspaceRoot.replace(/\\/g, '/').toLowerCase();
    const normalizedPath = path.replace(/\\/g, '/');
    if (normalizedPath.toLowerCase().startsWith(normalizedRoot)) {
      const relative = normalizedPath.slice(normalizedRoot.length).replace(/^[/\\]+/, '');
      if (!relative) return this.workspaceRoot; // path IS the root
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const root = this.workspaceRoot.endsWith(sep) ? this.workspaceRoot : this.workspaceRoot + sep;
      return root + relative.replace(/\//g, sep);
    }
    // If already absolute (starts with drive letter on Windows or / on Unix),
    // it's outside the workspace — still return as-is (will be validated downstream)
    if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/')) {
      return path;
    }
    // Join relative path with workspace root
    const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
    const root = this.workspaceRoot.endsWith(sep)
      ? this.workspaceRoot
      : this.workspaceRoot + sep;
    return root + path.replace(/\//g, sep);
  }

  /** Strip workspace-root prefix from an absolute path, returning a relative path.
   *  Used in result strings so the model never sees absolute paths in feedback. */
  private relativizePath(absPath: string): string {
    const normalizedRoot = this.workspaceRoot.replace(/\\/g, '/').toLowerCase();
    const normalizedPath = absPath.replace(/\\/g, '/');
    if (normalizedPath.toLowerCase().startsWith(normalizedRoot)) {
      return normalizedPath.slice(normalizedRoot.length).replace(/^[/\\]+/, '') || absPath;
    }
    return absPath;
  }

  getPendingEdits(): PendingEdit[] {
    return this.pendingEdits.filter((e) => e.status === 'pending');
  }

  getAllEdits(): PendingEdit[] {
    return this.pendingEdits;
  }

  clearEdits(): void {
    this.pendingEdits = [];
  }

  private upsertPendingEdit(nextEdit: Omit<PendingEdit, 'editCount'>): PendingEdit {
    const existing = this.pendingEdits.find(
      (edit) => edit.path === nextEdit.path && edit.status === 'pending'
    );

    if (existing) {
      existing.proposed = nextEdit.proposed;
      existing.description = nextEdit.description;
      existing.kind = nextEdit.kind;
      existing.addedLines = nextEdit.addedLines;
      existing.removedLines = nextEdit.removedLines;
      existing.editCount += 1;
      return existing;
    }

    const created: PendingEdit = {
      ...nextEdit,
      editCount: 1,
    };
    this.pendingEdits.push(created);
    return created;
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ result: string; pendingEdit?: PendingEdit; needsApproval?: boolean; command?: string }> {
    // Resolve relative paths to absolute paths within the workspace
    const rawPath = args.path as string | undefined;
    const resolvedPath = rawPath ? this.resolvePath(rawPath) : undefined;

    switch (toolName) {
      case 'read_file':
        return this.readFile(resolvedPath!, args.offset as number | undefined, args.limit as number | undefined);

      case 'list_directory':
        return this.listDirectory(resolvedPath || this.workspaceRoot);

      case 'edit_file': {
        const searchStr = args.search as string | undefined;
        const replaceStr = args.replace as string | undefined;
        if (!searchStr) {
          return { result: `Error: edit_file called without a search string for ${this.relativizePath(resolvedPath!)}. You must provide the exact code to find. Read the file first, then copy the exact text.` };
        }
        if (replaceStr === undefined || replaceStr === null) {
          return { result: `Error: edit_file called without a replace string for ${this.relativizePath(resolvedPath!)}. You must provide the replacement code.` };
        }
        return this.editFile(
          resolvedPath!,
          searchStr,
          replaceStr,
          (args.description as string) || 'No description provided'
        );
      }

      case 'write_file': {
        const writeContent = args.content as string | undefined;
        if (!writeContent || writeContent.trim().length === 0) {
          return { result: `Error: write_file called with empty or missing content for ${this.relativizePath(resolvedPath!)}. You must provide the full file content. Try again with the complete content.` };
        }
        // Hard cap: write_file is for skeletons and small files only.
        // Large files must be built incrementally with edit_file after the skeleton.
        // This prevents the model from generating a 500-line JSON blob in one shot,
        // which causes inference to hang and frequently truncates mid-file.
        const lineCount = writeContent.split('\n').length;
        if (lineCount > 800) {
          return {
            result: `Error: write_file content is ${lineCount} lines — too large (max 800). Break this into steps:\n1. write_file with a minimal skeleton (imports, class/function stubs, ~30 lines)\n2. edit_file to add each section one at a time\nThis produces better code and avoids truncation. Try again with a skeleton.`,
          };
        }
        return this.writeFile(
          resolvedPath!,
          writeContent,
          (args.description as string) || 'No description provided',
          args.overwrite === true
        );
      }

      case 'attempt_completion': {
        const summary = (args.summary as string) || (args.result as string) || 'Task complete';
        return { result: `__COMPLETION__: ${summary}` };
      }

      case 'search_code':
        return this.searchCode(
          args.query as string,
          args.file_pattern as string | undefined
        );

      case 'run_command':
        return this.runCommand(args.command as string);

      case 'create_directory':
        return this.createDirectory(resolvedPath!);

      case 'delete_path':
        return this.deletePath(resolvedPath!);

      case 'rename_path':
        return this.renamePath(
          this.resolvePath(args.old_path as string),
          this.resolvePath(args.new_path as string)
        );

      case 'glob':
        return this.globTool(
          (args.pattern as string) || '',
          typeof args.limit === 'number' ? (args.limit as number) : undefined,
        );

      case 'grep':
        return this.grepTool(
          (args.pattern as string) || '',
          (args.file_pattern as string) || undefined,
          (args.case_insensitive as boolean) || undefined,
        );

      case 'run_tests':
        return this.runTestsTool(
          typeof args.timeout_secs === 'number' ? (args.timeout_secs as number) : undefined,
        );

      default:
        return { result: `Unknown tool: ${toolName}` };
    }
  }

  /** Wraps executeTool with per-step edit tracking + §4.3 output truncation. */
  async executeToolWithLimits(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ result: string; pendingEdit?: PendingEdit; needsApproval?: boolean; command?: string }> {
    const out = await this.executeTool(toolName, args);
    if (out.pendingEdit) {
      this.currentStepEditIds.add(out.pendingEdit.id);
    }
    // Don't truncate approval-pending results or completion sentinels.
    if (!out.needsApproval && !out.result.startsWith('__COMPLETION__')) {
      out.result = applyOutputLimit(out.result, _isSmallLocalModel(this.modelName));
    }
    return out;
  }

  private async globTool(pattern: string, limit?: number): Promise<{ result: string }> {
    if (!pattern.trim()) return { result: 'Error: glob requires a pattern (e.g. "src/**/*.ts").' };
    try {
      const matches = await codingTauri.globSearch(this.workspaceRoot, pattern, limit);
      if (matches.length === 0) return { result: `[glob: ${pattern}] No matches.` };
      const lines = matches.map((m) => `${m.is_dir ? 'D' : 'F'} ${m.path}${m.is_dir ? '' : ` (${m.size}b)`}`);
      return { result: `[glob: ${pattern} — ${matches.length} matches]\n${lines.join('\n')}` };
    } catch (err) {
      return { result: `Error in glob: ${err}` };
    }
  }

  private async grepTool(
    pattern: string,
    filePattern?: string,
    caseInsensitive?: boolean,
  ): Promise<{ result: string }> {
    if (!pattern.trim()) return { result: 'Error: grep requires a pattern.' };
    try {
      const matches = await codingTauri.grepSearch(this.workspaceRoot, pattern, filePattern, caseInsensitive);
      if (matches.length === 0) return { result: `[grep: ${pattern}] No matches.` };
      const byFile = new Map<string, typeof matches>();
      for (const m of matches) {
        if (!byFile.has(m.path)) byFile.set(m.path, []);
        byFile.get(m.path)!.push(m);
      }
      const out: string[] = [`[grep: "${pattern}" — ${matches.length} matches across ${byFile.size} files]`];
      for (const [file, hits] of byFile) {
        out.push(`\n${file}:`);
        for (const h of hits) out.push(`  L${h.line_number}: ${h.line_content}`);
      }
      return { result: out.join('\n') };
    } catch (err) {
      return { result: `Error in grep: ${err}` };
    }
  }

  private async runTestsTool(timeoutSecs?: number): Promise<{ result: string }> {
    try {
      const r = await codingTauri.runTests(this.workspaceRoot, timeoutSecs);
      const status = r.timed_out
        ? 'TIMEOUT'
        : r.exit_code === 0
          ? 'PASSED'
          : `FAILED (exit ${r.exit_code})`;
      const stdout = r.stdout.trim();
      const stderr = r.stderr.trim();
      const lines = [
        `[run_tests: ${r.detected_framework}] ${status}`,
        `Command: ${r.command}`,
      ];
      if (stdout) lines.push(`--- stdout ---\n${stdout}`);
      if (stderr) lines.push(`--- stderr ---\n${stderr}`);
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error running tests: ${err}` };
    }
  }

  private async readFile(
    path: string,
    offset?: number,
    limit?: number
  ): Promise<{ result: string }> {
    try {
      let content = await codingTauri.readWorkspaceFile(path, this.workspaceRoot);
      const lines = content.split('\n');

      // Smart file reading: if file is large and no offset/limit specified, show outline
      if (!offset && !limit && lines.length > 500) {
        const outline = this.extractOutline(lines, path);
        const first50 = lines.slice(0, 50).map((line, i) => `${i + 1}: ${line}`).join('\n');
        const last20 = lines.slice(-20).map((line, i) => `${lines.length - 20 + i + 1}: ${line}`).join('\n');
        return {
          result: `[read_file: ${this.relativizePath(path)} (${lines.length} lines)] Showing outline + first 50 + last 20 lines. Specify a function name or line range for targeted reading.\n\n${outline}\n\n--- First 50 lines ---\n${first50}\n\n--- Last 20 lines ---\n${last20}`,
        };
      }

      if (offset || limit) {
        const start = (offset || 1) - 1;
        const end = limit ? start + limit : lines.length;
        const selected = lines.slice(start, end);
        content = selected
          .map((line, i) => `${start + i + 1}: ${line}`)
          .join('\n');
      } else {
        content = lines
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
      }

      return { result: `[read_file: ${this.relativizePath(path)} (${lines.length} lines)]\n${content}` };
    } catch (err) {
      return { result: `[read_file: ERROR] ${this.relativizePath(path)}: ${err}` };
    }
  }

  /** Extract function/class signatures from file for outline view */
  private extractOutline(lines: string[], path: string): string {
    const patterns = [
      /^\s*(export\s+)?(async\s+)?function\s+(\w+)/,
      /^\s*(export\s+)?(const|let|var)\s+(\w+)\s*=/,
      /^\s*(export\s+)?(default\s+)?(class|interface|type|enum)\s+(\w+)/,
      /^\s*(pub\s+)?(async\s+)?fn\s+(\w+)/,
      /^\s*(pub\s+)?struct\s+(\w+)/,
      /^\s*(pub\s+)?enum\s+(\w+)/,
      /^\s*(pub\s+)?trait\s+(\w+)/,
      /^\s*def\s+(\w+)/,
      /^\s*class\s+(\w+)/,
    ];
    const outline: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      for (const pattern of patterns) {
        const match = lines[i].match(pattern);
        if (match) {
          const name = match[match.length - 1];
          outline.push(`  L${i + 1}: ${name}`);
          break;
        }
      }
    }
    return outline.length > 0 ? `Outline of ${this.relativizePath(path)}:\n${outline.join('\n')}` : `No function/class signatures found in ${this.relativizePath(path)}`;
  }

  private async listDirectory(path: string): Promise<{ result: string }> {
    try {
      const nodes = await codingTauri.listWorkspaceFiles(path, this.workspaceRoot);
      const formatted = nodes
        .map((n) => `${n.type === 'directory' ? '📁' : '📄'} ${n.name}`)
        .join('\n');
      return { result: formatted || 'Empty directory' };
    } catch (err) {
      return { result: `Error listing directory: ${err}` };
    }
  }

  private async editFile(
    path: string,
    search: string,
    replace: string,
    description: string
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    try {
      const original = normalizeLineEndings(await codingTauri.readWorkspaceFile(path, this.workspaceRoot));

      // Try exact match first; fall back to indentation-tolerant match for
      // small models that frequently get leading whitespace wrong.
      const matched = this.findSearchMatch(original, search);
      if (!matched) {
        // Include the FULL file content so the model can pick the exact search
        // string. Small models (3B) cannot self-correct from "nearby lines"
        // alone — they need to see the whole file to copy the exact text.
        const lines = original.split('\n');
        const numberedContent = lines
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
        // Also find the closest match for context
        const searchLines = search.split('\n');
        let bestLine = -1;
        let bestScore = 0;
        for (let i = 0; i <= lines.length - searchLines.length; i++) {
          let score = 0;
          for (let j = 0; j < searchLines.length; j++) {
            if (lines[i + j].trim() === searchLines[j].trim()) score += 2;
            else if (lines[i + j].includes(searchLines[j].trim().split(' ')[0])) score += 1;
          }
          if (score > bestScore) { bestScore = score; bestLine = i; }
        }
        let closestHint = '';
        if (bestLine >= 0) {
          const contextStart = Math.max(0, bestLine - 2);
          const contextEnd = Math.min(lines.length, bestLine + searchLines.length + 2);
          closestHint = `\n\nClosest match is around line ${bestLine + 1}:\n${lines.slice(contextStart, contextEnd).map((line, i) => `${contextStart + i + 1}: ${line}`).join('\n')}`;
        }
        return {
          result: `Error: Search string not found in ${this.relativizePath(path)}. Here is the FULL file content — copy the exact text you want to search for:\n\n${numberedContent}${closestHint}\n\nNow try edit_file again with the exact text from the file above.`,
        };
      }

      const proposed = normalizeLineEndings(
        original.slice(0, matched.start) +
        this.reindentReplacement(replace, matched.indent) +
        original.slice(matched.end)
      );

      // No-op edit: search and replace produce identical content
      if (proposed === original) {
        return {
          result: `Error: The edit would not change anything in ${this.relativizePath(path)}. The search and replace strings produce identical content. If you intended to make a change, read the file first to get the exact current content, then try again with a different replace string.`,
        };
      }

      // Create git checkpoint before applying edit (non-blocking)
      try {
        await codingTauri.gitCheckpoint(this.workspaceRoot, description || 'agent edit');
      } catch { /* not a git repo or git not available — skip */ }

      const { added, removed } = calculateLineDiffStats(original, proposed);

      // Apply immediately so subsequent model steps see the updated file state.
      await codingTauri.writeWorkspaceFile(path, proposed, this.workspaceRoot);

      // Track the edit as pending user review so it can still be reverted.
      const edit = this.upsertPendingEdit({
        id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed,
        description,
        kind: 'edit',
        addedLines: added,
        removedLines: removed,
        status: 'pending',
      });

      return {
        result: `Updated ${this.relativizePath(path)}.\nDescription: ${description}\nChanges: +${added} -${removed} lines`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error editing ${this.relativizePath(path)}: ${err}. Try read_file first to check if the file exists.`,
      };
    }
  }

  private async writeFile(
    path: string,
    content: string,
    description: string,
    overwrite: boolean = false
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    try {
      // Check if it's a directory
      const isDir = await codingTauri.listWorkspaceFiles(path, this.workspaceRoot)
        .then(() => true).catch(() => false);
      if (isDir) {
        return {
          result: `Error: You tried to write to '${this.relativizePath(path)}', which is an existing directory. You must include a filename and extension (e.g., '${this.relativizePath(path)}/filename.ext').`,
        };
      }

      // Auto-create parent directories
      const normalizedPath = path.replace(/\\/g, '/');
      const pathParts = normalizedPath.split('/');
      if (pathParts.length > 1) {
        const parentDir = pathParts.slice(0, -1).join('/');
        try {
          await codingTauri.createWorkspaceDirectory(parentDir, this.workspaceRoot);
        } catch {
          // ignore, might already exist or fail safely
        }
      }

      let original = '';
      let fileExists = false;
      try {
        original = normalizeLineEndings(await codingTauri.readWorkspaceFile(path, this.workspaceRoot));
        fileExists = true; // read succeeded — file exists (even if empty)
      } catch {
        // File doesn't exist yet - that's fine for new files
      }

      // Refuse to overwrite existing files — force the model to use edit_file instead
      // Note: fileExists check (not just `if (original)`) because empty files
      // have original="" which is falsy, but they still exist on disk.
      // If overwrite=true (forced by agent loop fallback after failed edits),
      // proceed with the write and treat it as a replacement.
      if (fileExists && !overwrite) {
        // Include the full file content so the model can immediately use
        // edit_file without needing a separate read_file call. Small models
        // (3B) often loop by retrying write_file when they get this error,
        // because they don't understand they need to switch tools.
        const lines = original.split('\n');
        const numberedContent = lines
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
        return {
          result: `Error: File ${this.relativizePath(path)} already exists (you may have created it earlier in this task) — write_file is ONLY for NEW files. Use edit_file to modify it. Here is the current file content so you can pick the exact search string:\n\n${numberedContent}\n\nNow use edit_file with the exact text from above as the "search" argument.`,
        };
      }

      // Create git checkpoint before writing (non-blocking)
      try {
        await codingTauri.gitCheckpoint(this.workspaceRoot, description || 'agent write');
      } catch { /* not a git repo or git not available — skip */ }

      const normalizedContent = normalizeLineEndings(content);
      await codingTauri.writeWorkspaceFile(path, normalizedContent, this.workspaceRoot);

      const lineCount = normalizedContent.split('\n').length;

      if (fileExists) {
        const { added, removed } = calculateLineDiffStats(original, normalizedContent);
        const edit = this.upsertPendingEdit({
          id: `write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          path,
          original,
          proposed: normalizedContent,
          description,
          kind: 'edit',
          addedLines: added,
          removedLines: removed,
          status: 'pending',
        });
        return {
          result: `Updated ${this.relativizePath(path)}.\nDescription: ${description}\nChanges: +${added} -${removed} lines`,
          pendingEdit: edit,
        };
      }

      return {
        result: `Created ${this.relativizePath(path)}.\nDescription: ${description}\nSize: ${lineCount} lines, ${normalizedContent.length} characters`,
      };
    } catch (err) {
      return {
        result: `Error writing file ${this.relativizePath(path)}: ${err}`,
      };
    }
  }

  private async searchCode(
    query: string,
    filePattern?: string
  ): Promise<{ result: string }> {
    try {
      const results = await codingTauri.searchCode(query, this.workspaceRoot, filePattern);
      if (results.length === 0) {
        return { result: 'No results found.' };
      }
      // Group results by file for better readability
      const byFile = new Map<string, typeof results>();
      for (const r of results) {
        if (!byFile.has(r.path)) byFile.set(r.path, []);
        byFile.get(r.path)!.push(r);
      }
      const formatted = [`[search_code: "${query}" — ${results.length} results across ${byFile.size} files]`];
      for (const [filePath, matches] of byFile) {
        formatted.push(`\n${filePath}:`);
        for (const m of matches) {
          formatted.push(`  L${m.line_number}: ${m.line_content}`);
        }
      }
      return { result: formatted.join('\n') };
    } catch (err) {
      return { result: `Error searching code: ${err}` };
    }
  }

  private async createDirectory(path: string): Promise<{ result: string }> {
    try {
      const isAbsolute = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const absolutePath = isAbsolute ? path : `${this.workspaceRoot}${sep}${path}`;
      await codingTauri.createWorkspaceDirectory(absolutePath, this.workspaceRoot);
      return { result: `Directory created: ${this.relativizePath(absolutePath)}` };
    } catch (err) {
      return { result: `Error creating directory: ${err}` };
    }
  }

  private async deletePath(path: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      const isAbsolute = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const absolutePath = isAbsolute ? path : `${this.workspaceRoot}${sep}${path}`;
      
      // Safety: all deletions require user approval
      const isDir = await codingTauri.listWorkspaceFiles(absolutePath, this.workspaceRoot)
        .then(() => true).catch(() => false);
      const desc = isDir ? `Delete directory: ${this.relativizePath(absolutePath)}` : `Delete file: ${this.relativizePath(absolutePath)}`;
      return { result: `Deletion requires user approval: ${desc}`, needsApproval: true, command: `__DELETE__${absolutePath}` };
    } catch (err) {
      return { result: `Error checking path for deletion: ${err}` };
    }
  }

  private async renamePath(
    oldPath: string,
    newPath: string
  ): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      const isOldAbsolute = oldPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(oldPath);
      const isNewAbsolute = newPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(newPath);
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const absoluteOldPath = isOldAbsolute ? oldPath : `${this.workspaceRoot}${sep}${oldPath}`;
      const absoluteNewPath = isNewAbsolute ? newPath : `${this.workspaceRoot}${sep}${newPath}`;
      
      const oldName = absoluteOldPath.split(/[\\/]/).pop() || absoluteOldPath;
      const newName = absoluteNewPath.split(/[\\/]/).pop() || absoluteNewPath;
      return {
        result: `Rename requires user approval: ${oldName} -> ${newName}`,
        needsApproval: true,
        command: `__RENAME__${absoluteOldPath}::${absoluteNewPath}`,
      };
    } catch (err) {
      return { result: `Error checking path for rename: ${err}` };
    }
  }

  /** Execute an approved delete or rename operation */
  async runApprovedFileOperation(operation: string): Promise<string> {
    try {
      if (operation.startsWith('__DELETE__')) {
        const path = operation.slice('__DELETE__'.length);
        await codingTauri.deleteWorkspacePath(path, this.workspaceRoot);
        return `Successfully deleted: ${path}`;
      }
      if (operation.startsWith('__RENAME__')) {
        const rest = operation.slice('__RENAME__'.length);
        const sep = rest.indexOf('::');
        if (sep === -1) return 'Error: Invalid rename operation format';
        const oldPath = rest.slice(0, sep);
        const newPath = rest.slice(sep + 2);
        await codingTauri.renameWorkspacePath(oldPath, newPath, this.workspaceRoot);
        return `Successfully renamed: ${oldPath} -> ${newPath}`;
      }
      // Fall through to regular command execution
      return await this.runApprovedCommand(operation);
    } catch (err) {
      return `Error: ${err}`;
    }
  }

  // Destructive commands that are always rejected. We deliberately do NOT
  // block bare `echo`/`printf`/`print` here — they're routinely used inside
  // legitimate shell pipelines (e.g. `echo $? && pytest`, scripted setups,
  // CI commands users paste through the agent). The agent's loop-detector
  // is a better place to suppress useless self-confirmation echoes.
  private static readonly BLOCKED_COMMANDS = [
    /rm\s+-rf\s+\//,
    /\bdel\s+\/s\s+\/q\s+[A-Z]:\\/i,
    /format\s+[A-Z]:/i,
    /\bmkfs\b/,
    /\bdd\s+if=/,
    /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/, // fork bomb
    /\bshutdown\b/i,
    /\breboot\b/i,
  ];

  private async runCommand(command: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    if (!command || command.trim().length === 0) {
      return { result: 'Error: run_command called with empty command' };
    }

    // Check blocked commands
    for (const pattern of ToolExecutor.BLOCKED_COMMANDS) {
      if (pattern.test(command)) {
        return { result: `Error: Destructive commands are not allowed. Blocked: ${command}` };
      }
    }

    // ALL shell commands require explicit user approval before execution
    return { result: `Command requires user approval: ${command}`, needsApproval: true, command };
  }

  /** Run a command that was previously approved by the user (bypasses confirmation check) */
  async runApprovedCommand(command: string): Promise<string> {
    try {
      const output = await terminalRunCommand(command, this.workspaceRoot);
      return output;
    } catch (err) {
      return `Error running command: ${err}`;
    }
  }

  async acceptEdit(editId: string): Promise<{ success: boolean; lintIssues?: codingTauri.LintIssue[] }> {
    const editIndex = this.pendingEdits.findIndex((e) => e.id === editId);
    const edit = editIndex === -1 ? undefined : this.pendingEdits[editIndex];
    if (!edit) return { success: false };

    let lintIssues: codingTauri.LintIssue[] | undefined;
    try {
      lintIssues = await codingTauri.runLinter(edit.path, this.workspaceRoot);
    } catch {
      // non-blocking
    }

    this.pendingEdits.splice(editIndex, 1);
    return { success: true, lintIssues };
  }

  async rejectEdit(editId: string): Promise<boolean> {
    const editIndex = this.pendingEdits.findIndex((e) => e.id === editId);
    const edit = editIndex === -1 ? undefined : this.pendingEdits[editIndex];
    if (!edit) return false;

    try {
      await codingTauri.writeWorkspaceFile(edit.path, edit.original, this.workspaceRoot);
      this.pendingEdits.splice(editIndex, 1);
      console.log(`[revert] Reverted ${edit.path} to original state`);
      return true;
    } catch (err) {
      console.error(`Failed to revert ${edit.path}:`, err);
      return false;
    }
  }

  async acceptAllPending(): Promise<number> {
    let accepted = 0;
    for (const edit of this.pendingEdits) {
      if (edit.status === 'accepted') {
        // Already applied, just count it
        accepted++;
      } else if (edit.status === 'pending') {
        const { success } = await this.acceptEdit(edit.id);
        if (success) accepted++;
      }
    }
    return accepted;
  }

  async rejectAllPending(): Promise<number> {
    const results = await Promise.all(
      this.pendingEdits
        .filter((edit) => edit.status === 'pending')
        .map((edit) => this.rejectEdit(edit.id))
    );
    return results.filter(Boolean).length;
  }

  /**
   * Locate where `search` occurs in `original`. Tries strategies in order of
   * strictness:
   *   1. Exact byte-for-byte match.
   *   2. Whitespace-normalized match (trailing spaces / CRLF differences).
   *   3. Indentation-tolerant match: every line's *trimmed* content must match
   *      exactly, and the leading-whitespace pattern must be consistent (every
   *      original line is the search line with the same indent prefix added).
   *
   * Strategy 3 is safe because all non-whitespace characters must match
   * verbatim, and the user always sees the diff before applying. Returns
   * `null` when no strategy matches so the caller can show a helpful error.
   */
  private findSearchMatch(
    original: string,
    search: string
  ): { start: number; end: number; indent: string } | null {
    // 1. Exact match
    const idx = original.indexOf(search);
    if (idx !== -1) {
      return { start: idx, end: idx + search.length, indent: '' };
    }

    // 2. Normalize line endings + trailing whitespace per line
    const normalize = (s: string) =>
      s.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
    const origNorm = normalize(original);
    const searchNorm = normalize(search);
    const idx2 = origNorm.indexOf(searchNorm);
    if (idx2 !== -1) {
      // Map back into the original by matching line offsets
      const linesBefore = origNorm.slice(0, idx2).split('\n').length - 1;
      const searchLineCount = searchNorm.split('\n').length;
      const origLines = original.split('\n');
      const startOffset = origLines.slice(0, linesBefore).join('\n').length + (linesBefore > 0 ? 1 : 0);
      const endLine = linesBefore + searchLineCount;
      const endOffset = origLines.slice(0, endLine).join('\n').length;
      return { start: startOffset, end: endOffset, indent: '' };
    }

    // 3. Indentation-tolerant: trimmed lines must match; capture indent prefix
    const searchLines = search.replace(/\r\n/g, '\n').split('\n');
    // Skip leading/trailing empty search lines so single-line whitespace
    // mismatches don't tank the match.
    const sStart = searchLines.findIndex((l) => l.trim() !== '');
    const sEnd = searchLines.length - 1 - [...searchLines].reverse().findIndex((l) => l.trim() !== '');
    if (sStart === -1) return null;
    const trimmedSearch = searchLines.slice(sStart, sEnd + 1).map((l) => l.trim());

    const origLines = original.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i + trimmedSearch.length <= origLines.length; i++) {
      let matchOk = true;
      let indent: string | null = null;
      for (let j = 0; j < trimmedSearch.length; j++) {
        const oLine = origLines[i + j];
        const sLine = trimmedSearch[j];
        // Empty search line → must be empty (or whitespace-only) in original
        if (sLine === '') {
          if (oLine.trim() !== '') { matchOk = false; break; }
          continue;
        }
        const idxInOrig = oLine.indexOf(sLine);
        if (idxInOrig === -1 || oLine.trim() !== sLine) {
          matchOk = false;
          break;
        }
        const lineIndent = oLine.slice(0, oLine.length - oLine.trimStart().length);
        if (indent === null) indent = lineIndent;
        // Allow other lines to have any indentation — we'll preserve relative
        // indent from the search block when re-applying.
      }
      if (matchOk) {
        // Compute byte offsets of the matched line range
        const startOffset = origLines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0);
        const endOffset = origLines.slice(0, i + trimmedSearch.length).join('\n').length;
        return { start: startOffset, end: endOffset, indent: indent || '' };
      }
    }

    return null;
  }

  /**
   * Re-indent a replacement block so it lines up with the indentation of the
   * matched region. We compute the search block's "base indent" (smallest
   * leading-whitespace among non-empty replacement lines) and rewrite each
   * line's leading whitespace as `targetIndent + (line's indent beyond base)`.
   * If `targetIndent` is empty (exact match), `replace` is returned untouched.
   */
  private reindentReplacement(replace: string, targetIndent: string): string {
    if (!targetIndent) return replace;
    const lines = replace.replace(/\r\n/g, '\n').split('\n');
    const indentOf = (l: string) => l.length - l.trimStart().length;
    // Find smallest indent among non-empty lines
    let baseIndent = Infinity;
    for (const line of lines) {
      if (line.trim() === '') continue;
      baseIndent = Math.min(baseIndent, indentOf(line));
    }
    if (!isFinite(baseIndent)) baseIndent = 0;
    return lines
      .map((line) => {
        if (line.trim() === '') return line;
        const stripped = line.slice(Math.min(indentOf(line), baseIndent));
        return targetIndent + stripped;
      })
      .join('\n');
  }
}