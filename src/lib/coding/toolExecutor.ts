import * as codingTauri from './tauri';
import { terminalRunCommand, terminalWriteToActive } from './terminal';
import type { PendingEdit } from './types';

export class ToolExecutor {
  private workspaceRoot: string;
  private pendingEdits: PendingEdit[] = [];

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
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

      case 'edit_file':
        return this.editFile(
          resolvedPath!,
          args.search as string,
          args.replace as string,
          args.description as string
        );

      case 'write_file':
        return this.writeFile(
          resolvedPath!,
          args.content as string,
          args.description as string
        );

      case 'search_code':
        return this.searchCode(
          args.query as string,
          args.file_pattern as string | undefined
        );

      case 'run_command':
        return this.runCommand(args.command as string);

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
      let content = await codingTauri.readWorkspaceFile(path, this.workspaceRoot);
      const lines = content.split('\n');

      // Smart file reading: if file is large and no offset/limit specified, show outline
      if (!offset && !limit && lines.length > 500) {
        const outline = this.extractOutline(lines, path);
        const first50 = lines.slice(0, 50).map((line, i) => `${i + 1}: ${line}`).join('\n');
        const last20 = lines.slice(-20).map((line, i) => `${lines.length - 20 + i + 1}: ${line}`).join('\n');
        return {
          result: `File is ${lines.length} lines. Showing outline + first 50 + last 20 lines. Specify a function name or line range for targeted reading.\n\n${outline}\n\n--- First 50 lines ---\n${first50}\n\n--- Last 20 lines ---\n${last20}`,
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

      return { result: content };
    } catch (err) {
      return { result: `Error reading file: ${err}` };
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
    return outline.length > 0 ? `Outline of ${path}:\n${outline.join('\n')}` : `No function/class signatures found in ${path}`;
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
      const original = await codingTauri.readWorkspaceFile(path, this.workspaceRoot);

      // Verify search string exists in the file before proposing edit
      if (!original.includes(search)) {
        // Find the closest match to help the model self-correct
        const lines = original.split('\n');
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
        const contextStart = Math.max(0, bestLine - 2);
        const contextEnd = Math.min(lines.length, bestLine + searchLines.length + 2);
        const context = lines.slice(contextStart, contextEnd)
          .map((line, i) => `${contextStart + i + 1}: ${line}`)
          .join('\n');
        return {
          result: `Error: Search string not found in ${path}. The search string must be an EXACT copy of the code in the file.\n\nNearby lines (closest match):\n${context}\n\nPlease read the file first to get the exact content.`,
        };
      }

      const edit: PendingEdit = {
        id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed: this.applySearchReplace(original, search, replace),
        description,
        status: 'pending',
      };

      this.pendingEdits.push(edit);

      return {
        result: `Edit proposed for ${path}. Description: ${description}. Awaiting user approval.`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error proposing edit: ${err}`,
        pendingEdit: {
          id: `edit-err-${Date.now()}`,
          path,
          original: '',
          proposed: '',
          description,
          status: 'rejected',
        },
      };
    }
  }

  private async writeFile(
    path: string,
    content: string,
    description: string
  ): Promise<{ result: string; pendingEdit: PendingEdit }> {
    try {
      let original = '';
      try {
        original = await codingTauri.readWorkspaceFile(path, this.workspaceRoot);
      } catch {
        // File doesn't exist yet - that's fine for new files
      }

      const edit: PendingEdit = {
        id: `write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed: content,
        description,
        status: 'pending',
      };

      this.pendingEdits.push(edit);

      return {
        result: `File write proposed for ${path}. Description: ${description}. Awaiting user approval.`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error proposing file write: ${err}`,
        pendingEdit: {
          id: `write-err-${Date.now()}`,
          path,
          original: '',
          proposed: content,
          description,
          status: 'rejected',
        },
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
      const formatted = results
        .map(
          (r) =>
            `${r.path}:${r.line_number}: ${r.line_content}`
        )
        .join('\n');
      return { result: formatted };
    } catch (err) {
      return { result: `Error searching code: ${err}` };
    }
  }

  // Blocked commands that are always rejected
  private static readonly BLOCKED_COMMANDS = [
    /rm\s+-rf\s+\//,
    /del\s+\/s\s+\/q\s+C:\\/,
    /format\s+[A-Z]:/i,
    /mkfs/,
    /dd\s+if=/,
    /:(){ :|:&\s*};:/,
  ];

  // Commands that require user confirmation (returned as warning)
  private static readonly CONFIRM_COMMANDS = [
    /npm\s+publish/,
    /git\s+push\s+--force/,
    /docker\s+rm/,
    /cargo\s+publish/,
  ];

  private async runCommand(command: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      // Check blocked commands
      for (const pattern of ToolExecutor.BLOCKED_COMMANDS) {
        if (pattern.test(command)) {
          return { result: `Error: Destructive commands are not allowed. Blocked: ${command}` };
        }
      }

      // Check confirmation-required commands — pause for user approval
      for (const pattern of ToolExecutor.CONFIRM_COMMANDS) {
        if (pattern.test(command)) {
          return { result: `Command requires user approval: ${command}`, needsApproval: true, command };
        }
      }

      // Show the command in the user's visible terminal (non-blocking, ignore if no terminal)
      try { await terminalWriteToActive(`${command}\r`); } catch { /* no terminal open */ }

      // Execute in a temporary PTY and capture the output for the agent
      const output = await terminalRunCommand(command, this.workspaceRoot);
      return { result: `Command: ${command}\n${output}` };
    } catch (err) {
      return { result: `Error running command: ${err}` };
    }
  }

  /** Run a command that was previously approved by the user (bypasses confirmation check) */
  async runApprovedCommand(command: string): Promise<string> {
    try {
      try { await terminalWriteToActive(`${command}\r`); } catch { /* no terminal open */ }
      const output = await terminalRunCommand(command, this.workspaceRoot);
      return output;
    } catch (err) {
      return `Error running command: ${err}`;
    }
  }

  async acceptEdit(editId: string): Promise<{ success: boolean; lintIssues?: codingTauri.LintIssue[] }> {
    const edit = this.pendingEdits.find((e) => e.id === editId);
    if (!edit || edit.status !== 'pending') return { success: false };

    try {
      // Create git checkpoint before applying edit (non-blocking)
      try {
        await codingTauri.gitCheckpoint(this.workspaceRoot, edit.description || 'agent edit');
      } catch { /* not a git repo or git not available — skip */ }

      await codingTauri.writeWorkspaceFile(
        edit.path,
        edit.proposed,
        this.workspaceRoot
      );
      edit.status = 'accepted';

      // Run linter on the accepted file for feedback
      let lintIssues: codingTauri.LintIssue[] | undefined;
      try {
        lintIssues = await codingTauri.runLinter(edit.path, this.workspaceRoot);
        if (lintIssues.length > 0) {
          console.log(`[lint] ${lintIssues.length} issue(s) in ${edit.path} after accept`);
        }
      } catch {
        // Linter not available or failed — non-blocking
      }

      return { success: true, lintIssues };
    } catch (err) {
      console.error(`Failed to apply edit for "${edit.path}":`, err);
      return { success: false };
    }
  }

  rejectEdit(editId: string): boolean {
    const edit = this.pendingEdits.find((e) => e.id === editId);
    if (!edit || edit.status !== 'pending') return false;
    edit.status = 'rejected';
    return true;
  }

  async acceptAllPending(): Promise<number> {
    let accepted = 0;
    for (const edit of this.pendingEdits) {
      if (edit.status === 'pending') {
        const { success } = await this.acceptEdit(edit.id);
        if (success) accepted++;
      }
    }
    return accepted;
  }

  rejectAllPending(): number {
    let rejected = 0;
    for (const edit of this.pendingEdits) {
      if (edit.status === 'pending') {
        edit.status = 'rejected';
        rejected++;
      }
    }
    return rejected;
  }

  private applySearchReplace(
    original: string,
    search: string,
    replace: string
  ): string {
    // Exact match
    const idx = original.indexOf(search);
    if (idx !== -1) {
      return original.slice(0, idx) + replace + original.slice(idx + search.length);
    }

    // Whitespace-normalized match
    const normalize = (s: string) => s.replace(/\s+/g, '').toLowerCase();
    const normOriginal = normalize(original);
    const normSearch = normalize(search);

    const normIdx = normOriginal.indexOf(normSearch);
    if (normIdx !== -1) {
      // Find approximate position in original
      let charCount = 0;
      let bytePos = 0;
      for (let i = 0; i < original.length; i++) {
        if (!/\s/.test(original[i])) {
          if (charCount === normIdx) {
            bytePos = i;
            break;
          }
          charCount++;
        }
      }
      // Approximate replacement - not perfect but good enough for preview
      return original.slice(0, bytePos) + replace + original.slice(bytePos + search.length);
    }

    // Fallback: just append as a comment that fuzzy match failed
    return original + '\n// ⚠️ Fuzzy match failed - original search text not found\n' + replace;
  }
}

/** Try to parse JSON, with fallback for unescaped newlines in string values */
export function tryParseJSON(raw: string): Record<string, unknown> | null {
  // Try direct parse first
  try {
    return JSON.parse(raw);
  } catch {
    // noop
  }

  // Fix common issue: unescaped newlines inside JSON string values
  // Replace literal newlines that are inside quoted strings with \n
  try {
    let fixed = raw;
    // Replace literal newlines/carriage returns with escaped versions
    // but only when they appear inside string values
    fixed = fixed.replace(/(["'])([\s\S]*?)\1/g, (match) => {
      return match
        .replace(/(?<!\\)\n/g, '\\n')
        .replace(/(?<!\\)\r/g, '\\r')
        .replace(/(?<!\\)\t/g, '\\t');
    });
    return JSON.parse(fixed);
  } catch {
    // noop
  }

  // Last resort: try to extract key-value pairs manually
  try {
    const nameMatch = raw.match(/["']name["']\s*:\s*["']([^"']+)["']/);
    if (!nameMatch) return null;

    const argsMatch = raw.match(/["']arguments["']\s*:\s*\{([\s\S]*)\}\s*\}?\s*$/);
    if (!argsMatch) return null;

    // Try to parse the arguments block
    let argsStr = '{' + argsMatch[1] + '}';
    argsStr = argsStr.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
    const args = JSON.parse(argsStr);
    return { name: nameMatch[1], arguments: args };
  } catch {
    return null;
  }
}

export function parseToolCallsFromResponse(content: string): Array<{
  tool: string;
  args: Record<string, unknown>;
}> {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];

  function pushParsed(raw: string) {
    const parsed = tryParseJSON(raw.trim());
    if (parsed) {
      calls.push({
        tool: (parsed.name || parsed.tool) as string,
        args: (parsed.arguments || parsed.args || parsed.parameters || {}) as Record<string, unknown>,
      });
    }
  }

  // Match patterns like: <tool_call>{...}</tool_call>
  const toolCallRegex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  let match;
  while ((match = toolCallRegex.exec(content)) !== null) {
    pushParsed(match[1]);
  }

  // Also match Ollama-style function calls: ```tool_call\n{...}\n```
  const funcCallRegex = /```tool_call\n([\s\S]*?)\n```/g;
  while ((match = funcCallRegex.exec(content)) !== null) {
    pushParsed(match[1]);
  }

  // Also match JSON code blocks that look like tool calls: ```json\n{"name":...}\n```
  const jsonBlockRegex = /```json\n([\s\S]*?)\n```/g;
  while ((match = jsonBlockRegex.exec(content)) !== null) {
    const raw = match[1].trim();
    if (raw.includes('"name"') && (raw.includes('"arguments"') || raw.includes('"args"'))) {
      pushParsed(raw);
    }
  }

  return calls;
}
