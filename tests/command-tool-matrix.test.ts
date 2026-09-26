import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Command / Tool / Permission Matrix Tests
 *
 * These tests read the source files directly (no backend compilation) and
 * verify that the three layers of the coding agent stay in sync:
 *
 * 1. Backend command matrix: every Tauri command registered in the Rust
 *    invoke handler that belongs to the coding surface has a frontend wrapper
 *    in src/lib/coding/tauri.ts or src/lib/coding/terminal.ts. Non-coding
 *    commands are documented as intentionally wrapped elsewhere.
 *
 * 2. Tool executor matrix: every entry in CODING_TOOLS has a matching case in
 *    ToolExecutor.executeTool (or is documented as intentionally omitted).
 *
 * 3. Permission matrix: every non-read-only (risky) tool in CODING_TOOLS has a
 *    DEFAULT_PERMISSIONS entry in permissions.ts and is not accidentally
 *    defaulted to 'allow' (documented intentional exceptions are allowed).
 *
 * Intentional omissions and exceptions are listed explicitly in this file so
 * the matrix acts as living documentation.
 */

const ROOT = path.resolve(__dirname, '..');

function read(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf-8');
}

function extractRustCommands(libRs: string): string[] {
  const handlerMatch = libRs.match(/invoke_handler\s*\(\s*tauri::generate_handler!\s*\[([^\]]+)\]/s);
  if (!handlerMatch) throw new Error('Could not find invoke_handler in lib.rs');
  const block = handlerMatch[1];
  const commands: string[] = [];
  const regex = /(?:[\w]+::)+([\w]+)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(block)) !== null) {
    commands.push(m[1]);
  }
  return commands;
}

function extractInvokeNames(ts: string): string[] {
  const names = new Set<string>();
  // Match invoke with optional nested generic type argument.
  const regex = /invoke\s*(<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>)?\s*\(\s*['"]([\w_]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(ts)) !== null) {
    names.add(m[2]);
  }
  return Array.from(names);
}

function extractArrayToolNames(toolsTs: string, arrayName: string): string[] {
  const regex = new RegExp(`export\\s+const\\s+${arrayName}\\s*:\\s*ToolDefinition\\[\\]\\s*=\\s*\\[`);
  const startMatch = toolsTs.match(regex);
  if (!startMatch) return [];
  let depth = 1;
  let i = startMatch.index! + startMatch[0].length;
  const segment = toolsTs.slice(i);
  const names: string[] = [];
  const nameRegex = /name\s*:\s*['"]([\w_]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = nameRegex.exec(segment)) !== null) {
    const matchStart = m.index;
    for (let k = 0; k < matchStart; k++) {
      const ch = segment[k];
      if (ch === '[') depth++;
      if (ch === ']') depth--;
    }
    if (depth <= 0) break;
    names.push(m[1]);
    depth = 1;
  }
  return names;
}

function extractCodingToolNames(toolsTs: string): string[] {
  const direct = extractArrayToolNames(toolsTs, 'CODING_TOOLS');
  const processTools = extractArrayToolNames(toolsTs, 'PROCESS_TOOLS');
  const memoryTools = extractArrayToolNames(toolsTs, 'MEMORY_TOOLS');
  // CODING_TOOLS spreads ...PROCESS_TOOLS and ...MEMORY_TOOLS, so include them.
  return Array.from(new Set([...direct, ...processTools, ...memoryTools]));
}

function extractExecuteToolCases(toolExecutorTs: string): string[] {
  const switchMatch = toolExecutorTs.match(/switch\s*\(\s*toolName\s*\)\s*\{/);
  if (!switchMatch) throw new Error('Could not find executeTool switch');
  const start = switchMatch.index! + switchMatch[0].length;

  // Brace-aware scan that skips braces inside string/template literals.
  let braceDepth = 1;
  let end = start;
  let inString: "'" | '"' | '`' | null = null;
  let escape = false;
  while (braceDepth > 0 && end < toolExecutorTs.length) {
    const ch = toolExecutorTs[end];
    if (escape) {
      escape = false;
    } else if (ch === '\\') {
      escape = true;
    } else if (inString) {
      if (ch === inString) inString = null;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    } else {
      if (ch === '{') braceDepth++;
      if (ch === '}') braceDepth--;
    }
    end++;
  }
  const segment = toolExecutorTs.slice(start, end - 1);
  const names: string[] = [];
  const regex = /case\s+['"]([\w_]+)['"]\s*:/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(segment)) !== null) {
    names.push(m[1]);
  }
  return names;
}

/** Strip // line comments so brace scanning never trips on braces in prose. */
function stripLineComments(source: string): string {
  return source.replace(/\/\/[^\n]*/g, '');
}

/**
 * Extract the brace-delimited body of an object-literal constant, skipping
 * `//` line comments first. A naive `[^}]+` capture (or a plain brace scan)
 * truncates at the first '{'/'}' that appears inside a comment — e.g. the
 * "permissions starts as {}" prose — silently dropping every later entry.
 */
function extractObjectBody(source: string, headerRegex: RegExp): string {
  const clean = stripLineComments(source);
  const match = clean.match(headerRegex);
  if (!match) throw new Error('Could not find object literal');
  let braceDepth = 1;
  let i = match.index! + match[0].length;
  while (braceDepth > 0 && i < clean.length) {
    if (clean[i] === '{') braceDepth++;
    else if (clean[i] === '}') braceDepth--;
    i++;
  }
  return clean.slice(match.index! + match[0].length, i - 1);
}

function extractDefaultPermissionKeys(permissionsTs: string): string[] {
  const block = extractObjectBody(
    permissionsTs,
    /export\s+const\s+DEFAULT_PERMISSIONS\s*:\s*Record<[^>]+>\s*=\s*\{/,
  );
  const regex = /([\w_]+)\s*:\s*['"](allow|ask|deny)['"]/g;
  const result: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(block)) !== null) {
    result.push(m[1]);
  }
  return result;
}

function extractToolRiskClasses(toolExecutorTs: string): Record<string, string> {
  const block = extractObjectBody(
    toolExecutorTs,
    /const\s+TOOL_RISK_CLASSES\s*:\s*Record<[^>]+>\s*=\s*\{/,
  );
  const map: Record<string, string> = {};
  const regex = /([\w_]+)\s*:\s*['"]([\w-]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(block)) !== null) {
    map[m[1]] = m[2];
  }
  return map;
}

const libRs = read('src-tauri/src/lib.rs');
const codingTauriTs = read('src/lib/coding/tauri.ts');
const terminalTs = read('src/lib/coding/terminal.ts');
const checkpointTs = read('src/lib/coding/checkpoint.ts');
const toolsTs = read('src/lib/coding/tools.ts');
const toolExecutorTs = read('src/lib/coding/toolExecutor.ts');
const permissionsTs = read('src/lib/coding/permissions.ts');

const registeredCommands = extractRustCommands(libRs);
const codingWrappers = Array.from(
  new Set([
    ...extractInvokeNames(codingTauriTs),
    ...extractInvokeNames(terminalTs),
    ...extractInvokeNames(checkpointTs),
  ])
);
const codingToolNames = extractCodingToolNames(toolsTs);
const executorCases = extractExecuteToolCases(toolExecutorTs);
const defaultPermissionKeys = extractDefaultPermissionKeys(permissionsTs);
const riskClasses = extractToolRiskClasses(toolExecutorTs);

describe('Backend command matrix', () => {
  /**
   * Commands owned by coding modules (coding_commands, terminal, file_watcher,
   * search_commands, web_commands, mcp::commands, lsp::commands) must have a
   * frontend wrapper in the coding layer so the agent can call them.
   */
  const CODING_MODULE_PREFIXES = [
    'coding_commands::',
    'terminal::',
    'file_watcher::',
    'search_commands::',
    'web_commands::',
    'mcp::commands::',
    'lsp::commands::',
  ];

  /** Commands intentionally exposed to the UI layer outside coding/. */
  const INTENTIONALLY_UNWRAPPED_IN_CODING = new Set([
    'greet', // sample command, not used by the agent
    'parse_document', // wrapped in src/lib/tauri.ts
  ]);

  const codingCommandNames = registeredCommands.filter((cmd) => {
    if (INTENTIONALLY_UNWRAPPED_IN_CODING.has(cmd)) return false;
    return CODING_MODULE_PREFIXES.some((prefix) => libRs.includes(`${prefix}${cmd}`));
  });

  it('every coding Tauri command has a wrapper in the coding frontend layer', () => {
    const missing = codingCommandNames.filter((name) => !codingWrappers.includes(name));
    expect(missing).toEqual([]);
  });

  it('lists the expected number of coding commands and wrappers', () => {
    expect(codingCommandNames.length).toBeGreaterThan(20);
    expect(codingWrappers.length).toBeGreaterThanOrEqual(codingCommandNames.length);
  });
});

describe('Tool executor matrix', () => {
  /**
   * Tools that exist in CODING_TOOLS but are intentionally NOT dispatched
   * through the executeTool switch.
   */
  const INTENTIONALLY_OMITTED_FROM_EXECUTE_TOOL = new Set([
    // Meta-tool for MCP progressive discovery. It is handled by the agent
    // runner / prompt layer and never executed as a workspace operation.
    'search_mcp_tools',
  ]);

  const expectedToolCases = codingToolNames.filter(
    (name) => !INTENTIONALLY_OMITTED_FROM_EXECUTE_TOOL.has(name)
  );

  it('every CODING_TOOLS entry has a case in ToolExecutor.executeTool', () => {
    const missing = expectedToolCases.filter((name) => !executorCases.includes(name));
    expect(missing).toEqual([]);
  });

  it('does not contain stale executor cases for removed tools', () => {
    // Legacy LSP cases still present in the executeTool switch but not part
    // of CODING_TOOLS (LSP tools are dispatched through their own path).
    const LEGACY_LSP_CASES = new Set([
      'goToDefinition',
      'findReferences',
      'hover',
      'documentSymbol',
      'workspaceSymbol',
    ]);

    const stale = executorCases.filter(
      (name) =>
        !codingToolNames.includes(name) &&
        !name.startsWith('mcp_') &&
        !LEGACY_LSP_CASES.has(name),
    );
    expect(stale).toEqual([]);
  });
});

describe('Permission matrix', () => {
  /**
   * Risk classes that should never be defaulted to 'allow' without explicit
   * documentation. Read-only tools may be 'allow'.
   */
  const RISKY_CLASSES = new Set(['workspace-write', 'destructive', 'terminal', 'network']);

  /**
   * Tools intentionally allowed by default despite being non-read-only. These
   * are core agent operations whose UX requires them to run without prompting.
   */
  const INTENTIONAL_ALLOW_EXCEPTIONS = new Set([
    'edit_file',
    'write_file',
    'create_directory',
    'start_process',
    'kill_process',
    'skill',
  ]);

  /**
   * Meta/discovery tools not dispatched through the permission layer.
   */
  const PERMISSION_EXEMPT_TOOLS = new Set(['search_mcp_tools']);

  const riskyTools = codingToolNames.filter((name) => {
    const risk = riskClasses[name] ?? 'workspace-write';
    return RISKY_CLASSES.has(risk);
  });

  it('every risky tool has a DEFAULT_PERMISSIONS entry', () => {
    const missing = riskyTools.filter(
      (name) => !PERMISSION_EXEMPT_TOOLS.has(name) && !defaultPermissionKeys.includes(name),
    );
    expect(missing).toEqual([]);
  });

  it('risky tools are defaulted to ask or deny (allow is documented)', () => {
    const valueMatch = permissionsTs.match(/export\s+const\s+DEFAULT_PERMISSIONS\s*:[\s\S]*?\{([\s\S]*?)\n\};/);
    const block = valueMatch ? valueMatch[1] : '';
    const bad: string[] = [];
    for (const tool of riskyTools) {
      if (PERMISSION_EXEMPT_TOOLS.has(tool)) continue;
      if (INTENTIONAL_ALLOW_EXCEPTIONS.has(tool)) continue;
      const entry = new RegExp(`\\b${tool}\\s*:\\s*['\"]([^'\"]+)['\"]`).exec(block);
      if (!entry) {
        bad.push(`${tool}: missing entry`);
      } else if (entry[1] === 'allow') {
        bad.push(`${tool}: allow`);
      }
    }
    expect(bad).toEqual([]);
  });
});
