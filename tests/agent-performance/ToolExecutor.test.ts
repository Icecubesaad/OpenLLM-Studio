/**
 * Test-specific ToolExecutor that uses mock Tauri functions
 */

import * as mockTauri from './mock-tauri';
import { terminalRunCommand } from '../../src/lib/coding/terminal';
import type { PendingEdit } from '../../src/lib/coding/types';
import { execSync } from 'child_process';

export class ToolExecutor {
  private workspaceRoot: string;
  private pendingEdits: PendingEdit[] = [];
  private apiKey: string | null = null;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  setApiKey(key: string | null): void {
    this.apiKey = key;
  }

  setSessionId(_id: string): void {
    // Test executor doesn't need session isolation
  }

  getSessionId(): string {
    return 'test';
  }

  /** Resolve a potentially-relative path against the workspace root */
  private resolvePath(path: string): string {
    // If already absolute (starts with drive letter on Windows or / on Unix), return as-is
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

  getPendingEdits(): PendingEdit[] {
    return this.pendingEdits.filter((e) => e.status === 'pending');
  }

  getAllEdits(): PendingEdit[] {
    return this.pendingEdits;
  }

  clearEdits(): void {
    this.pendingEdits = [];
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
          return { result: `Error: edit_file called without a search string for ${resolvedPath}. You must provide the exact code to find. Read the file first, then copy the exact text.` };
        }
        if (replaceStr === undefined || replaceStr === null) {
          return { result: `Error: edit_file called without a replace string for ${resolvedPath}. You must provide the replacement code.` };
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
          return { result: `Error: write_file called with empty or missing content for ${resolvedPath}. You must provide the full file content. Try again with the complete content.` };
        }
        const lineCount = writeContent.split('\n').length;
        if (lineCount > 4000) {
          return {
            result: `Error: write_file content is ${lineCount} lines — too large (max 4000). Break into steps:\n1. write_file with a minimal skeleton (~50 lines)\n2. edit_file to add each section one at a time`,
          };
        }
        return this.writeFile(
          resolvedPath!,
          writeContent,
          (args.description as string) || 'No description provided'
        );
      }

      case 'apply_patch': {
        const diff = args.diff as string | undefined;
        const searchStr = args.search as string | undefined;
        const replaceStr = args.replace as string | undefined;
        // Support both apply_patch (diff format) and edit_file-style args
        if (diff) {
          return this.applyPatch(
            resolvedPath!,
            diff,
            (args.description as string) || 'No description provided'
          );
        }
        // Fall back to edit_file behavior
        if (searchStr && replaceStr !== undefined) {
          return this.editFile(resolvedPath!, searchStr, replaceStr, (args.description as string) || '');
        }
        return { result: `Error: apply_patch requires a "diff" argument with ===search=== / ===replace=== hunks.` };
      }

      case 'batch_patch': {
        const rawPatches = args.patches as string | undefined;
        if (!rawPatches) {
          return { result: 'Error: batch_patch requires a "patches" argument.' };
        }
        let patches: { path: string; diff: string; description: string }[];
        try {
          patches = JSON.parse(rawPatches);
          if (!Array.isArray(patches) || patches.length === 0) {
            return { result: 'Error: batch_patch patches must be a non-empty JSON array.' };
          }
        } catch {
          return { result: 'Error: batch_patch patches is not valid JSON.' };
        }
        const results: string[] = [];
        for (const patch of patches) {
          if (!patch.path || !patch.diff) { results.push(`SKIP: missing path or diff`); continue; }
          const resolved = this.resolvePath(patch.path);
          const r = await this.applyPatch(resolved, patch.diff, patch.description || 'batch');
          results.push(`${r.result}`);
        }
        return { result: `[batch_patch] ${results.join('\n')}` };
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

      default:
        return { result: `Unknown tool: ${toolName}` };
    }
  }

  private async readFile(
    path: string,
    offset?: number,
    limit?: number
  ): Promise<{ result: string }> {
    try {
      let content = await mockTauri.readWorkspaceFile(path, this.workspaceRoot);
      const lines = content.split('\n');

      if (!offset && !limit && lines.length > 500) {
        const outline = this.extractOutline(lines, path);
        const first50 = lines.slice(0, 50).map((line, i) => `${i + 1}: ${line}`).join('\n');
        const last20 = lines.slice(-20).map((line, i) => `${lines.length - 20 + i + 1}: ${line}`).join('\n');
        return {
          result: `[read_file: ${path} (${lines.length} lines)] Showing outline + first 50 + last 20 lines. Specify a function name or line range for targeted reading.\n\n${outline}\n\n--- First 50 lines ---\n${first50}\n\n--- Last 20 lines ---\n${last20}`,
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

      return { result: `[read_file: ${path} (${lines.length} lines)]\n${content}` };
    } catch (err) {
      return { result: `[read_file: ERROR] ${path}: ${err}` };
    }
  }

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
    return outline.length > 0 ? `Outline of ${path}:\n${outline.join('\n')}` : `No function/class signatures found in ${path}`;
  }

  private async listDirectory(path: string): Promise<{ result: string }> {
    try {
      const nodes = await mockTauri.listWorkspaceFiles(path, this.workspaceRoot);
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
      const original = await mockTauri.readWorkspaceFile(path, this.workspaceRoot);

      const matched = this.findSearchMatch(original, search);
      if (!matched) {
        const lines = original.split('\n');
        const numberedContent = lines
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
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
          result: `Error: Search string not found in ${path}. Here is the FULL file content — copy the exact text you want to search for:\n\n${numberedContent}${closestHint}\n\nNow try edit_file again with the exact text from the file above.`,
        };
      }

      const proposed =
        original.slice(0, matched.start) +
        this.reindentReplacement(replace, matched.indent) +
        original.slice(matched.end);

      if (proposed === original) {
        return {
          result: `Error: The edit would not change anything in ${path}. The search and replace strings produce identical content. If you intended to make a change, read the file first to get the exact current content, then try again with a different replace string.`,
        };
      }

      try {
        await mockTauri.gitCheckpoint(this.workspaceRoot, description || 'agent edit');
      } catch { /* not a git repo or git not available — skip */ }

      await mockTauri.writeWorkspaceFile(path, proposed, this.workspaceRoot);

      const edit: PendingEdit = {
        id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed,
        description,
        status: 'accepted',
      };

      this.pendingEdits.push(edit);

      const originalLines = original.split('\n');
      const proposedLines = proposed.split('\n');
      const added = proposedLines.length - originalLines.length;
      const removed = added < 0 ? Math.abs(added) : 0;
      const addedCount = added > 0 ? added : 0;

      const lintDiag = await this.getLintDiagnostics(path);

      return {
        result: `✅ Edited ${path} successfully.\nDescription: ${description}\nChanges: ${addedCount > 0 ? `+${addedCount}` : ''} ${removed > 0 ? `-${removed}` : ''} lines${lintDiag}\n\nThe file has been updated. User can review and revert if needed.`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error editing ${path}: ${err}. Try read_file first to check if the file exists.`,
      };
    }
  }

  private async writeFile(
    path: string,
    content: string,
    description: string
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    try {
      let original = '';
      let fileExists = false;
      try {
        original = await mockTauri.readWorkspaceFile(path, this.workspaceRoot);
        fileExists = true;
      } catch {
        // File doesn't exist yet - that's fine for new files
      }

      if (fileExists) {
        const lines = original.split('\n');
        const numberedContent = lines
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
        return {
          result: `Error: File ${path} already exists — write_file is ONLY for NEW files. Use edit_file instead. Here is the current file content so you can pick the exact search string:\n\n${numberedContent}\n\nNow use edit_file with the exact text from above as the "search" argument.`,
        };
      }

      try {
        await mockTauri.gitCheckpoint(this.workspaceRoot, description || 'agent write');
      } catch { /* not a git repo or git not available — skip */ }

      await mockTauri.writeWorkspaceFile(path, content, this.workspaceRoot);

      const edit: PendingEdit = {
        id: `write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed: content,
        description,
        status: 'accepted',
      };

      this.pendingEdits.push(edit);

      const lineCount = content.split('\n').length;
      const lintDiag = await this.getLintDiagnostics(path);

      return {
        result: `✅ Created ${path} successfully.\nDescription: ${description}\nSize: ${lineCount} lines, ${content.length} characters${lintDiag}\n\nThe file has been written. User can review and revert if needed.`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error writing file ${path}: ${err}`,
      };
    }
  }

  private async searchCode(
    query: string,
    filePattern?: string
  ): Promise<{ result: string }> {
    try {
      const results = await mockTauri.searchCode(query, this.workspaceRoot, filePattern);
      if (results.length === 0) {
        return { result: 'No results found.' };
      }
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
      await mockTauri.createWorkspaceDirectory(path, this.workspaceRoot);
      return { result: `Directory created: ${path}` };
    } catch (err) {
      return { result: `Error creating directory: ${err}` };
    }
  }

  private async deletePath(path: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      const isDir = await mockTauri.listWorkspaceFiles(path, this.workspaceRoot)
        .then(() => true).catch(() => false);
      const desc = isDir ? `Delete directory: ${path}` : `Delete file: ${path}`;
      return { result: `Deletion requires user approval: ${desc}`, needsApproval: true, command: `__DELETE__${path}` };
    } catch (err) {
      return { result: `Error checking path for deletion: ${err}` };
    }
  }

  private async renamePath(
    oldPath: string,
    newPath: string
  ): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      const oldName = oldPath.split(/[\\/]/).pop() || oldPath;
      const newName = newPath.split(/[\\/]/).pop() || newPath;
      return {
        result: `Rename requires user approval: ${oldName} -> ${newName}`,
        needsApproval: true,
        command: `__RENAME__${oldPath}::${newPath}`,
      };
    } catch (err) {
      return { result: `Error checking path for rename: ${err}` };
    }
  }

  async runApprovedFileOperation(operation: string): Promise<string> {
    try {
      if (operation.startsWith('__DELETE__')) {
        const path = operation.slice('__DELETE__'.length);
        await mockTauri.deleteWorkspacePath(path, this.workspaceRoot);
        return `Successfully deleted: ${path}`;
      }
      if (operation.startsWith('__RENAME__')) {
        const rest = operation.slice('__RENAME__'.length);
        const sep = rest.indexOf('::');
        if (sep === -1) return 'Error: Invalid rename operation format';
        const oldPath = rest.slice(0, sep);
        const newPath = rest.slice(sep + 2);
        await mockTauri.renameWorkspacePath(oldPath, newPath, this.workspaceRoot);
        return `Successfully renamed: ${oldPath} -> ${newPath}`;
      }
      return await this.runApprovedCommand(operation);
    } catch (err) {
      return `Error: ${err}`;
    }
  }

  private static readonly BLOCKED_COMMANDS = [
    /rm\s+-rf\s+\//,
    /del\s+\/s\s+\/q\s+C:\\/,
    /format\s+[A-Z]:/i,
    /mkfs/,
    /dd\s+if=/,
    /:(){ :|:&\s*};:/,
    /^\s*echo\s+/,
    /^\s*printf\s+/,
    /^\s*print\s+/,
  ];

  private static readonly CONFIRM_COMMANDS = [
    /npm\s+publish/,
    /git\s+push\s+--force/,
    /docker\s+rm/,
    /cargo\s+publish/,
  ];

  private async runCommand(command: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      for (const pattern of ToolExecutor.BLOCKED_COMMANDS) {
        if (pattern.test(command)) {
          return { result: `Error: Destructive commands are not allowed. Blocked: ${command}` };
        }
      }

      for (const pattern of ToolExecutor.CONFIRM_COMMANDS) {
        if (pattern.test(command)) {
          return { result: `Command requires user approval: ${command}`, needsApproval: true, command };
        }
      }

      let output: string;
      try {
        output = await Promise.race([
          terminalRunCommand(command, this.workspaceRoot),
          new Promise<string>((_, reject) =>
            setTimeout(() => reject(new Error('Command timed out after 30 seconds')), 30000)
          ),
        ]);
      } catch (err: any) {
        // Fallback: if Tauri is not available (window not defined), use Node child_process
        if (err?.message?.includes('window is not defined') || err?.toString?.().includes('window is not defined')) {
          output = execSync(command, { cwd: this.workspaceRoot, encoding: 'utf-8', timeout: 30000 });
        } else {
          throw err;
        }
      }

      return { result: `Command: ${command}\n${output}` };
    } catch (err) {
      if (err instanceof Error && err.message.includes('timed out')) {
        return { result: `Command timed out after 30 seconds: ${command}. If this is a long-running process (e.g., dev server), consider running it in the terminal panel instead.` };
      }
      return { result: `Error running command: ${err}` };
    }
  }

  async runApprovedCommand(command: string): Promise<string> {
    try {
      const output = await terminalRunCommand(command, this.workspaceRoot);
      return output;
    } catch (err: any) {
      // Fallback: if Tauri is not available, use Node child_process
      if (err?.message?.includes('window is not defined') || err?.toString?.().includes('window is not defined')) {
        return execSync(command, { cwd: this.workspaceRoot, encoding: 'utf-8', timeout: 30000 });
      }
      return `Error running command: ${err}`;
    }
  }

  async acceptEdit(editId: string): Promise<{ success: boolean; lintIssues?: any[] }> {
    const edit = this.pendingEdits.find((e) => e.id === editId);
    if (!edit) return { success: false };

    if (edit.status === 'accepted') {
      let lintIssues: any[] | undefined;
      try {
        lintIssues = await mockTauri.runLinter(edit.path, this.workspaceRoot);
        if (lintIssues.length > 0) {
          console.log(`[lint] ${lintIssues.length} issue(s) in ${edit.path}`);
        }
      } catch { /* non-blocking */ }

      return { success: true, lintIssues };
    }

    try {
      await mockTauri.writeWorkspaceFile(
        edit.path,
        edit.proposed,
        this.workspaceRoot
      );
      edit.status = 'accepted';

      let lintIssues: any[] | undefined;
      try {
        lintIssues = await mockTauri.runLinter(edit.path, this.workspaceRoot);
      } catch { /* non-blocking */ }

      return { success: true, lintIssues };
    } catch (err) {
      console.error(`Failed to apply edit for "${edit.path}":`, err);
      return { success: false };
    }
  }

  rejectEdit(editId: string): boolean {
    const edit = this.pendingEdits.find((e) => e.id === editId);
    if (!edit) return false;

    if (edit.status === 'accepted') {
      try {
        mockTauri.writeWorkspaceFile(edit.path, edit.original, this.workspaceRoot);
        edit.status = 'rejected';
        console.log(`[revert] Reverted ${edit.path} to original state`);
        return true;
      } catch (err) {
        console.error(`Failed to revert ${edit.path}:`, err);
        return false;
      }
    }

    edit.status = 'rejected';
    return true;
  }

  async acceptAllPending(): Promise<number> {
    let accepted = 0;
    for (const edit of this.pendingEdits) {
      if (edit.status === 'accepted') {
        accepted++;
      } else if (edit.status === 'pending') {
        const { success } = await this.acceptEdit(edit.id);
        if (success) accepted++;
      }
    }
    return accepted;
  }

  rejectAllPending(): number {
    let rejected = 0;
    for (const edit of this.pendingEdits) {
      if (edit.status === 'accepted' || edit.status === 'pending') {
        if (this.rejectEdit(edit.id)) rejected++;
      }
    }
    return rejected;
  }

  private async getLintDiagnostics(relPath: string): Promise<string> {
    try {
      const issues = await mockTauri.runLinter(relPath, this.workspaceRoot);
      if (issues.length === 0) return '';
      const errors = issues.filter(i => i.severity === 'error');
      const warnings = issues.filter(i => i.severity === 'warning');
      const lines: string[] = [`Lint: ${errors.length} error(s), ${warnings.length} warning(s)`];
      for (const issue of issues) {
        const loc = issue.line ? `:${issue.line}` : '';
        lines.push(`  ${issue.severity}${loc} — ${issue.message}`);
      }
      return '\n' + lines.join('\n');
    } catch {
      return '';
    }
  }

  private async applyPatch(
    path: string,
    diff: string,
    description: string
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    try {
      const original = await mockTauri.readWorkspaceFile(path, this.workspaceRoot);
      const hunks = this.parsePatchHunks(diff);
      if (hunks.length === 0) {
        return { result: `Error: No valid hunks found. Each hunk needs ===search=== and ===replace===.` };
      }

      let currentContent = original;
      const appliedHunks: { search: string; replace: string }[] = [];
      for (const hunk of hunks) {
        const matched = this.findSearchMatch(currentContent, hunk.search);
        if (!matched) {
          // Roll back
          if (appliedHunks.length > 0) {
            currentContent = original;
            for (const applied of appliedHunks) {
              const m = this.findSearchMatch(currentContent, applied.replace);
              if (m) {
                currentContent = currentContent.slice(0, m.start) + applied.search + currentContent.slice(m.end);
              }
            }
          }
          return { result: `Error: Hunk not found — search string does not match ${path}. All hunks rolled back.` };
        }
        currentContent = currentContent.slice(0, matched.start) +
          this.reindentReplacement(hunk.replace, matched.indent) +
          currentContent.slice(matched.end);
        appliedHunks.push(hunk);
      }

      await mockTauri.writeWorkspaceFile(path, currentContent, this.workspaceRoot);

      const diffLines = original.split('\n').length;
      const newLines = currentContent.split('\n').length;
      const added = Math.max(0, newLines - diffLines);
      const removed = Math.max(0, diffLines - newLines);

      const edit: PendingEdit = {
        id: `patch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed: currentContent,
        description,
        status: 'accepted',
      };
      this.pendingEdits.push(edit);

      const lintDiag = await this.getLintDiagnostics(path);
      return {
        result: `Applied patch to ${path}.\nDescription: ${description}\nChanges: +${added} -${removed} lines (${hunks.length} hunk${hunks.length > 1 ? 's' : ''})${lintDiag}`,
        pendingEdit: edit,
      };
    } catch (err) {
      return { result: `Error applying patch: ${err}` };
    }
  }

  private parsePatchHunks(diff: string): { search: string; replace: string }[] {
    const hunks: { search: string; replace: string }[] = [];
    const blocks = diff.split('===search===');
    for (let i = 1; i < blocks.length; i++) {
      const block = blocks[i];
      const replaceIdx = block.indexOf('===replace===');
      if (replaceIdx === -1) continue;
      const search = block.slice(0, replaceIdx).trim();
      const replace = block.slice(replaceIdx + '==replace==='.length).trim();
      if (search && replace !== undefined) {
        hunks.push({ search, replace });
      }
    }
    return hunks;
  }

  private findSearchMatch(
    original: string,
    search: string
  ): { start: number; end: number; indent: string } | null {
    const idx = original.indexOf(search);
    if (idx !== -1) {
      return { start: idx, end: idx + search.length, indent: '' };
    }

    const normalize = (s: string) =>
      s.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
    const origNorm = normalize(original);
    const searchNorm = normalize(search);
    const idx2 = origNorm.indexOf(searchNorm);
    if (idx2 !== -1) {
      const linesBefore = origNorm.slice(0, idx2).split('\n').length - 1;
      const searchLineCount = searchNorm.split('\n').length;
      const origLines = original.split('\n');
      const startOffset = origLines.slice(0, linesBefore).join('\n').length + (linesBefore > 0 ? 1 : 0);
      const endLine = linesBefore + searchLineCount;
      const endOffset = origLines.slice(0, endLine).join('\n').length;
      return { start: startOffset, end: endOffset, indent: '' };
    }

    const searchLines = search.replace(/\r\n/g, '\n').split('\n');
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
      }
      if (matchOk) {
        const startOffset = origLines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0);
        const endOffset = origLines.slice(0, i + trimmedSearch.length).join('\n').length;
        return { start: startOffset, end: endOffset, indent: indent || '' };
      }
    }

    return null;
  }

  private reindentReplacement(replace: string, targetIndent: string): string {
    if (!targetIndent) return replace;
    const lines = replace.replace(/\r\n/g, '\n').split('\n');
    const indentOf = (l: string) => l.length - l.trimStart().length;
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
