import { filterToolsByModel } from './modelTiers';

/** When the number of available MCP tools exceeds this threshold, the agent is
 *  shown only the `search_mcp_tools` meta-tool instead of the full enumerated list. */
export const MCP_PROGRESSIVE_DISCOVERY_THRESHOLD = 30;

// Shared MCP tools list cache — used by both getToolsForModel and
// buildMcpToolsSystemMessage so a single agent turn never waits twice.
let mcpToolsListCache: { tools: McpToolListEntry[]; fetchedAt: number } | null = null;
let mcpMessageCache: { message: string; fetchedAt: number } | null = null;
const MCP_MESSAGE_CACHE_TTL_MS = 30_000;
const MCP_LIST_TIMEOUT_MS = 400;

export interface McpToolListEntry {
  namespaced_name: string;
  server_name: string;
  tool_name: string;
  description?: string;
  input_schema?: unknown;
}

/** Invalidate MCP frontend caches (e.g. after start/stop servers). */
export function clearMcpToolsCache(): void {
  mcpToolsListCache = null;
  mcpMessageCache = null;
}

async function fetchMcpToolsList(): Promise<McpToolListEntry[]> {
  if (mcpToolsListCache && Date.now() - mcpToolsListCache.fetchedAt < MCP_MESSAGE_CACHE_TTL_MS) {
    return mcpToolsListCache.tools;
  }
  try {
    const { mcpListTools } = await import('./tauri');
    const tools = await Promise.race([
      mcpListTools(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('MCP tool listing timed out')), MCP_LIST_TIMEOUT_MS)
      ),
    ]) as McpToolListEntry[];
    mcpToolsListCache = { tools, fetchedAt: Date.now() };
    return tools;
  } catch {
    // Keep a short negative cache so we don't re-block the next step.
    mcpToolsListCache = { tools: [], fetchedAt: Date.now() };
    return [];
  }
}

/**
 * Keyword-search the available MCP tools (the `search_mcp_tools` meta-tool's
 * backend). Reuses the shared cache so it never blocks a step on a fresh
 * listing. Ranks by simple substring relevance across the namespaced name,
 * tool name, and description. Returns a formatted, ready-to-return string.
 */
export async function searchMcpTools(query: string, limit = 10): Promise<string> {
  const tools = await fetchMcpToolsList();
  if (tools.length === 0) {
    return 'No MCP tools are currently available. Check that MCP servers are configured and running in Settings.';
  }
  const q = query.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = tools
    .map((t) => {
      const haystack = `${t.namespaced_name} ${t.tool_name} ${t.description ?? ''}`.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (haystack.includes(term)) score += 1;
        if (t.tool_name.toLowerCase().includes(term)) score += 1; // tool-name match weighs more
      }
      return { t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));

  if (scored.length === 0) {
    return `No MCP tools matched "${query}". ${tools.length} MCP tools are available — try broader keywords.`;
  }
  const lines = scored.map(
    ({ t }) => `- ${t.namespaced_name}: ${t.description?.trim() || '(no description)'}`
  );
  return `Found ${scored.length} MCP tool(s) matching "${query}":\n${lines.join('\n')}\n\nCall one by emitting a tool call with its namespaced name and the tool's own parameters.`;
}

export interface ToolSystemMessageDescription {
  /** Natural language explanation of when/how to use this tool */
  prefix: string;
  /** Concrete example arguments: array of [key, value] pairs */
  exampleArgs: [string, string][];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  /** Used to build the tools system message for small models that need explicit examples */
  systemMessageDescription?: ToolSystemMessageDescription;
}

export interface ToolParameter {
  type: 'string' | 'number' | 'boolean';
  required: boolean;
  description: string;
}

export type AgentMode = 'plan' | 'build' | 'auto';

export const PROCESS_TOOLS: ToolDefinition[] = [
  {
    name: 'start_process',
    description: 'Start a long-running background process (server, dev server, watcher, etc.). Returns immediately — use read_process_output to poll output. The process output is buffered; read_process_output drains the buffer and returns new output since last read. Use kill_process to stop it. Use run_command for short-lived commands that should block.',
    systemMessageDescription: {
      prefix: 'To start a long-running process (server, dev server, watcher), use start_process with a unique id and the command to run. Then monitor with read_process_output.',
      exampleArgs: [['id', 'dev-server'], ['command', 'npm run dev']],
    },
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: 'Unique identifier for this process. Use the same id to read output, kill, etc.',
      },
      command: {
        type: 'string',
        required: true,
        description: 'The shell command to execute in the background',
      },
    },
  },
  {
    name: 'read_process_output',
    description: 'Read new buffered output from a background process started with start_process. Returns any stdout/stderr produced since the last call, plus process status (running or exit code). Call this repeatedly to monitor a long-running process.',
    systemMessageDescription: {
      prefix: 'To check on a background process, use read_process_output with the process id. If the result shows [running], the process started fine — do NOT poll again.',
      exampleArgs: [['id', 'dev-server']],
    },
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: 'The process id returned by start_process',
      },
    },
  },
  {
    name: 'kill_process',
    description: 'Kill a background process started with start_process and remove it from the registry. Use this when the process is no longer needed.',
    systemMessageDescription: {
      prefix: 'To stop a background process, use kill_process with the process id.',
      exampleArgs: [['id', 'dev-server']],
    },
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: 'The process id to kill',
      },
    },
  },
  {
    name: 'list_processes',
    description: 'List all running background process IDs. Returns only still-running processes (zombies are excluded).',
    systemMessageDescription: {
      prefix: 'To see what background processes are running, use list_processes with no arguments.',
      exampleArgs: [],
    },
    parameters: {},
  },
  {
    name: 'monitor',
    description:
      'Start a background monitor that watches a long-running command. Each new stdout line is delivered as a system reminder between turns so you can keep working. Prefer selective filters in the command (e.g. grep --line-buffered). Use kill_process with the returned id to stop. Prefer monitor over polling read_process_output in a loop.',
    systemMessageDescription: {
      prefix:
        'To watch a long-running command without polling, use monitor with command and a short description. Events arrive as system reminders; stop with kill_process(id).',
      exampleArgs: [
        ['command', 'npm run test -- --watch'],
        ['description', 'watch unit tests'],
        ['timeout_ms', '600000'],
      ],
    },
    parameters: {
      command: {
        type: 'string',
        required: true,
        description: 'Shell command or script. Each stdout line is an event; exit ends the watch.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Short human-readable description shown in every monitor reminder.',
      },
      timeout_ms: {
        type: 'number',
        required: false,
        description: 'Kill the monitor after this deadline (ms). Default 36000000 (10h). Max 36000000. Ignored when persistent is true.',
      },
      persistent: {
        type: 'boolean',
        required: false,
        description: 'Run until kill_process or session end (no timeout). Default false.',
      },
    },
  },
];

export const MEMORY_TOOLS: ToolDefinition[] = [
  {
    name: 'memory_store',
    description: 'Store a fact in long-term memory. Provide an entity, relation, and observation. The agent can recall this fact later with memory_recall.',
    parameters: {
      entity: {
        type: 'string',
        required: true,
        description: 'The subject of the fact, e.g. "user" or "project"',
      },
      relation: {
        type: 'string',
        required: true,
        description: 'The relationship, e.g. "prefers" or "uses"',
      },
      observation: {
        type: 'string',
        required: true,
        description: 'The fact to remember',
      },
      tags: {
        type: 'string',
        required: false,
        description: 'Optional comma-separated tags for filtering',
      },
    },
  },
  {
    name: 'memory_recall',
    description: 'Recall facts from long-term memory that match a query. Returns relevant entity/relation/observation triples.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Keywords to search for in entities, relations, observations, and tags',
      },
      limit: {
        type: 'number',
        required: false,
        description: 'Maximum number of facts to return (default 10)',
      },
    },
  },
  {
    name: 'memory_forget',
    description: 'Remove matching facts from long-term memory. Any fact matching all provided filters is deleted.',
    parameters: {
      entity: {
        type: 'string',
        required: false,
        description: 'Exact entity to match',
      },
      relation: {
        type: 'string',
        required: false,
        description: 'Exact relation to match',
      },
      observation: {
        type: 'string',
        required: false,
        description: 'Exact observation to match',
      },
      tags: {
        type: 'string',
        required: false,
        description: 'Comma-separated tags; a fact is deleted if it has any of these tags',
      },
    },
  },
];

export const CODING_TOOLS: ToolDefinition[] = [
  {
    name: 'read_file',
    description: 'Read the contents of a file. Returns the file content as a string.',
    systemMessageDescription: {
      prefix: 'To read a file and see its contents, use read_file with the filepath.',
      exampleArgs: [['path', 'src/index.ts']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path to the file (relative to workspace root, or absolute)',
      },
      offset: {
        type: 'number',
        required: false,
        description: 'Line number to start reading from (1-indexed)',
      },
      limit: {
        type: 'number',
        required: false,
        description: 'Maximum number of lines to read',
      },
    },
  },
  {
    name: 'list_directory',
    description: 'List files and directories at a given path. Returns a tree of FileNode objects.',
    systemMessageDescription: {
      prefix: 'To see what files are in a directory, use list_directory with the directory path.',
      exampleArgs: [['path', 'src/components']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path to the directory (relative to workspace root, or absolute)',
      },
    },
  },
  {
    name: 'edit_file',
    description:
      'Edit an existing file with a single search/replace block. The search block must match existing code in the file. The replace block will replace the matched code. Use edit_file ONLY for single, surgical edits (one search/replace block and ~10 lines or fewer changed). For any multi-hunk change (more than one search/replace block, or >10 lines changed), use apply_patch instead. You MUST read_file before calling edit_file on any file you haven\'t read in this conversation, or the edit will fail.',
    systemMessageDescription: {
      prefix: 'To make a single surgical change to an existing file, use edit_file with the filepath, the exact code to find (search), and the replacement code (replace). Always read_file first! Use apply_patch as the default for any multi-hunk edit (more than one search/replace block or >10 lines changed).',
      exampleArgs: [['path', 'src/App.tsx'], ['search', 'const count = 0'], ['replace', 'const count = 1'], ['description', 'Initialize count to 1']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path to the file to edit (relative to workspace root, or absolute)',
      },
      search: {
        type: 'string',
        required: true,
        description: 'The exact code to find in the file',
      },
      replace: {
        type: 'string',
        required: true,
        description: 'The code to replace the search match with',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Human-readable description of what this edit does',
      },
    },
  },
  {
    name: 'write_file',
    description:
      'Create a NEW file with the complete content provided. write_file is REJECTED on files that already exist — you MUST use edit_file (single surgical change) or apply_patch (multi-hunk edit) to modify an existing file. Only call write_file for files that do not exist yet. If unsure whether a file exists, read_file or list_directory first; if it exists, switch to edit_file/apply_patch.',
    systemMessageDescription: {
      prefix: 'To create a NEW file that does not exist yet, use write_file with the filepath and the complete file contents. If the file ALREADY exists, do NOT use write_file — use edit_file (one change) or apply_patch (multiple changes) instead; write_file is rejected on existing files.',
      exampleArgs: [['path', 'src/utils.ts'], ['content', 'export function add(a: number, b: number) { return a + b; }'], ['description', 'Create utility file with add function']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path for the new file (relative to workspace root, or absolute)',
      },
      content: {
        type: 'string',
        required: true,
        description: 'The COMPLETE content for the new file (must include everything — headers, boilerplate, etc.)',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Human-readable description of what this file contains',
      },
    },
  },
  {
    name: 'search_code',
    description:
      'Search for a text pattern across files in the workspace. Returns matching lines with file paths and line numbers.',
    systemMessageDescription: {
      prefix: 'To find where a function or pattern is used across the codebase, use search_code with a query string.',
      exampleArgs: [['query', 'useAuth'], ['file_pattern', 'ts,tsx']],
    },
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'The text pattern to search for',
      },
      file_pattern: {
        type: 'string',
        required: false,
        description: 'Optional file extension filter (e.g., "ts,tsx,js")',
      },
    },
  },
  {
    name: 'search_codebase',
    description:
      'Search the codebase for relevant files, functions, or definitions using semantic or keyword search. Returns ranked chunks with file paths and line ranges.',
    systemMessageDescription: {
      prefix: 'To find relevant code by describing what you are looking for, use search_codebase with a natural language query.',
      exampleArgs: [['query', 'how are tool permissions checked'], ['limit', '5']],
    },
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Natural language query describing the code, function, or concept to find',
      },
      limit: {
        type: 'number',
        required: false,
        description: 'Maximum number of results to return (default 10)',
      },
    },
  },
  {
    name: 'find_symbol',
    description:
      'Find symbols (functions, classes, interfaces, types, variables) in the codebase by name or substring. Returns symbol IDs, kinds, file paths, and line numbers.',
    systemMessageDescription: {
      prefix: 'To locate a named symbol, use find_symbol with a query string.',
      exampleArgs: [['query', 'useAuth'], ['top_k', '5']],
    },
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Symbol name or substring to search for',
      },
      top_k: {
        type: 'number',
        required: false,
        description: 'Maximum number of symbols to return (default 5)',
      },
    },
  },
  {
    name: 'get_callers',
    description:
      'Return the symbols that call the given symbol. Useful for impact analysis and finding usages.',
    systemMessageDescription: {
      prefix: 'To find who calls a function, use get_callers with the symbol ID or name returned by find_symbol.',
      exampleArgs: [['symbol_id', 'src/utils.ts#add@3:16'], ['name', 'add']],
    },
    parameters: {
      symbol_id: {
        type: 'string',
        required: false,
        description: 'Stable symbol ID from find_symbol (preferred)',
      },
      name: {
        type: 'string',
        required: false,
        description: 'Symbol name (falls back to first match)',
      },
    },
  },
  {
    name: 'get_callees',
    description:
      'Return the symbols called by the given symbol. Useful for understanding dependencies.',
    systemMessageDescription: {
      prefix: 'To see what a function calls, use get_callees with the symbol ID or name.',
      exampleArgs: [['symbol_id', 'src/main.ts#compute@4:8'], ['name', 'compute']],
    },
    parameters: {
      symbol_id: {
        type: 'string',
        required: false,
        description: 'Stable symbol ID from find_symbol (preferred)',
      },
      name: {
        type: 'string',
        required: false,
        description: 'Symbol name (falls back to first match)',
      },
    },
  },
  {
    name: 'get_implementations',
    description:
      'Return classes or interfaces that implement or extend the given symbol.',
    systemMessageDescription: {
      prefix: 'To find implementors of an interface or subclasses of a class, use get_implementations.',
      exampleArgs: [['symbol_id', 'src/base.ts#Animal@2:13'], ['name', 'Animal']],
    },
    parameters: {
      symbol_id: {
        type: 'string',
        required: false,
        description: 'Stable symbol ID from find_symbol (preferred)',
      },
      name: {
        type: 'string',
        required: false,
        description: 'Symbol name (falls back to first match)',
      },
    },
  },
  {
    name: 'blast_radius',
    description:
      'Compute the blast radius around one or more symbols: all symbols reachable via calls, imports, inheritance, and containment up to a depth limit.',
    systemMessageDescription: {
      prefix: 'To assess the impact of changing a symbol, use blast_radius with symbol IDs or names.',
      exampleArgs: [['symbol_ids', 'src/utils.ts#add@3:16'], ['depth', '2']],
    },
    parameters: {
      symbol_ids: {
        type: 'string',
        required: false,
        description: 'Comma-separated stable symbol IDs from find_symbol (preferred)',
      },
      names: {
        type: 'string',
        required: false,
        description: 'Comma-separated symbol names (falls back to first match per name)',
      },
      depth: {
        type: 'number',
        required: false,
        description: 'Maximum traversal depth (default 2)',
      },
    },
  },
  {
    name: 'run_command',
    description:
      'Run a shell command in the workspace directory and return the output. Use this for builds, tests, installing dependencies, running scripts, etc. ' +
      'Times out after max_time_secs (default 30s) using progressive polling: the command is checked at 5s, 10s, 20s, 30s… intervals. ' +
      'Partial output is returned so you can see progress (e.g. "Downloading packages (23%)"). ' +
      'For long-running processes (servers, watchers) use terminal_start_process instead.',
    systemMessageDescription: {
      prefix: 'To run a shell command (build, test, install, etc.), use run_command with the command string.',
      exampleArgs: [['command', 'npm test']],
    },
    parameters: {
      command: {
        type: 'string',
        required: true,
        description: 'The command to execute (e.g., "npm test", "python main.py", "ls -la")',
      },
      max_time_secs: {
        type: 'number',
        required: false,
        description: 'Maximum seconds to wait before timing out (default 30). Increase for installs/large builds.',
      },
    },
  },
  {
    name: 'create_directory',
    description:
      'Create a new directory (and any parent directories) in the workspace. Use this to set up project structure.',
    systemMessageDescription: {
      prefix: 'To create a new folder, use create_directory with the directory path.',
      exampleArgs: [['path', 'src/components/NewFeature']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path for the new directory (relative to workspace root, or absolute)',
      },
    },
  },
  {
    name: 'delete_path',
    description:
      'Delete a file or directory in the workspace. Directories are deleted recursively.',
    systemMessageDescription: {
      prefix: 'To delete a file or directory, use delete_path with the path.',
      exampleArgs: [['path', 'src/old-file.ts']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path to the file or directory to delete (relative to workspace root, or absolute)',
      },
    },
  },
  {
    name: 'rename_path',
    description:
      'Rename or move a file or directory within the workspace.',
    systemMessageDescription: {
      prefix: 'To rename or move a file, use rename_path with the old and new paths.',
      exampleArgs: [['old_path', 'src/old-name.ts'], ['new_path', 'src/new-name.ts']],
    },
    parameters: {
      old_path: {
        type: 'string',
        required: true,
        description: 'Current path of the file or directory (relative to workspace root, or absolute)',
      },
      new_path: {
        type: 'string',
        required: true,
        description: 'New path for the file or directory (relative to workspace root, or absolute)',
      },
    },
  },
  {
    name: 'glob',
    description:
      'Find files by glob pattern. Respects .gitignore and skips node_modules / target / build / hidden dirs. Returns up to 200 matches by default. Use this to discover files quickly without reading directory trees.',
    systemMessageDescription: {
      prefix: 'To find files by name pattern, use glob with a pattern like "src/**/*.ts" or "*.md".',
      exampleArgs: [['pattern', 'src/**/*.ts']],
    },
    parameters: {
      pattern: {
        type: 'string',
        required: true,
        description: 'Glob pattern, or comma-separated list (e.g. "src/**/*.ts,*.md").',
      },
      limit: {
        type: 'number',
        required: false,
        description: 'Max number of matches to return (default 200, max 2000).',
      },
    },
  },
  {
    name: 'grep',
    description:
      'Regex search across workspace files. Respects .gitignore. Use this for finding usages, definitions, TODOs, or any content pattern. Faster and more flexible than search_code.',
    systemMessageDescription: {
      prefix: 'To search file contents by regex, use grep with a pattern. Optional file_pattern narrows the search.',
      exampleArgs: [['pattern', 'function\\s+useAuth'], ['file_pattern', '*.ts,*.tsx']],
    },
    parameters: {
      pattern: {
        type: 'string',
        required: true,
        description: 'Regular expression to search for.',
      },
      file_pattern: {
        type: 'string',
        required: false,
        description: 'Optional glob to restrict files (e.g. "*.ts,*.tsx").',
      },
      case_insensitive: {
        type: 'boolean',
        required: false,
        description: 'If true, ignore case (default false).',
      },
    },
  },
  {
    name: 'run_tests',
    description:
      'Detect the project\'s test framework and run the test suite, returning a pass/fail summary. Auto-detects vitest, jest, mocha, playwright, cargo, and pytest.',
    systemMessageDescription: {
      prefix: 'To verify your changes, call run_tests after editing. It auto-detects the framework and returns a pass/fail summary.',
      exampleArgs: [['filter', 'src/lib/coding'], ['timeoutSecs', '120']],
    },
    parameters: {
      filter: {
        type: 'string',
        required: false,
        description: 'Optional test filter passed to the detected test runner (e.g. a file path or test name pattern).',
      },
      timeoutSecs: {
        type: 'number',
        required: false,
        description: 'Timeout in seconds (default 60).',
      },
    },
  },
  {
    name: 'attempt_completion',
    description:
      'Signal that the ENTIRE user task is complete. Call this ONLY after all required files are created/edited correctly. The agent loop ends after this call — no more tools will run.',
    systemMessageDescription: {
      prefix: 'When the entire task is finished, call attempt_completion with a one-sentence summary. Do NOT keep exploring or re-listing files after the work is done.',
      exampleArgs: [['summary', 'Fixed the bug in models/user.js by adding the missing await on db.query.']],
    },
    parameters: {
      summary: {
        type: 'string',
        required: true,
        description: 'One-sentence summary of what was accomplished.',
      },
    },
  },
  {
    name: 'lsp',
    description:
      'Query the LSP (Language Server Protocol) for code intelligence. Supports: goToDefinition (find where a symbol is defined), findReferences (find all usages), hover (get type info and docs), documentSymbol (list symbols in a file), workspaceSymbol (search symbols across the project). Requires an LSP server (typescript-language-server for TS/JS, pylsp for Python). Serves the same purpose as Ctrl+click in an IDE but callable from the agent.',
    systemMessageDescription: {
      prefix: 'To query code intelligence, use lsp with operation, file_path, and depending on the operation, line, character, or query.',
      exampleArgs: [['operation', 'hover'], ['file_path', 'src/index.ts'], ['line', '10'], ['character', '5']],
    },
    parameters: {
      operation: {
        type: 'string',
        required: true,
        description: 'One of: goToDefinition, findReferences, hover, documentSymbol, workspaceSymbol',
      },
      file_path: {
        type: 'string',
        required: true,
        description: 'Path to the file (relative to workspace root, or absolute)',
      },
      line: {
        type: 'number',
        required: false,
        description: 'Line number (0-indexed) for position-based operations',
      },
      character: {
        type: 'number',
        required: false,
        description: 'Character offset (0-indexed) for position-based operations',
      },
      query: {
        type: 'string',
        required: false,
        description: 'Search query for workspaceSymbol operation',
      },
    },
  },
  {
    name: 'webfetch',
    description:
      'Fetch a URL and return its content as markdown. Use this to read documentation, articles, or any web page. Script, style, and navigation elements are stripped automatically. Returns up to 8000 characters by default.',
    systemMessageDescription: {
      prefix: 'To fetch a web page and read its content, use webfetch with the URL.',
      exampleArgs: [['url', 'https://example.com/docs']],
    },
    parameters: {
      url: {
        type: 'string',
        required: true,
        description: 'The URL to fetch (must start with http:// or https://)',
      },
      max_chars: {
        type: 'number',
        required: false,
        description: 'Maximum characters to return (default 8000, max 32000)',
      },
    },
  },
  {
    name: 'websearch',
    description:
      'Search the web. Returns up to 5 results with title, URL, and snippet. Use this to find documentation, look up APIs, research solutions, or get current information. Requires a web search API key in Settings.',
    systemMessageDescription: {
      prefix: 'To search the web for information, use websearch with a search query.',
      exampleArgs: [['query', 'Next.js 14 app router middleware']],
    },
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'The search query',
      },
      count: {
        type: 'number',
        required: false,
        description: 'Number of results to return (default 5, max 10)',
      },
      provider: {
        type: 'string',
        required: false,
        description: "Search provider to use (defaults to the configured provider). One of: 'brave', 'tavily', 'tinyfish', 'firecrawl'.",
      },
    },
  },
  {
    name: 'search_mcp_tools',
    description:
      'Search available MCP tools by keyword. Returns a ranked list of tool names and descriptions. Use this when you need to find an external tool but the full catalog is large.',
    systemMessageDescription: {
      prefix: 'To find an MCP tool when the catalog is large, use search_mcp_tools with a keyword query.',
      exampleArgs: [['query', 'git commit'], ['limit', '5']],
    },
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'keywords to search for',
      },
      limit: {
        type: 'number',
        required: false,
        description: 'max results (default 10)',
      },
    },
  },
  {
    name: 'apply_patch',
    description:
      'Default for multi-hunk edits. Apply multiple search/replace hunks to a file in one call. Each hunk has a SEARCH block (the exact code to find) and a REPLACE block (the new code). Prefer apply_patch as the default for any multi-hunk change: use it when you have more than one distinct search/replace block to make in a file, or when the total changed lines exceed ~10 lines. The diff format is: `===search===\\n<exact code>\\n===replace===\\n<new code>` between hunks. You MUST read_file before calling apply_patch on any file you haven\'t read.',
    systemMessageDescription: {
      prefix: 'To apply multiple edits to the same file in one call, use apply_patch with the file path, a multi-hunk diff, and a description. Prefer apply_patch for multi-hunk edits; use edit_file only for single, surgical edits.',
      exampleArgs: [['path', 'src/App.tsx'], ['diff', '===search===\nconst x = 1\n===replace===\nconst x = 2\n===search===\nfunction old()\n===replace===\nfunction new()'], ['description', 'Update constants and rename function']],
    },
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path to the file to patch (relative to workspace root, or absolute)',
      },
      diff: {
        type: 'string',
        required: true,
        description: 'Multi-hunk diff. Each hunk: ===search=== followed by the exact code to find, then ===replace=== followed by the new code. Multiple hunks are concatenated.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Human-readable description of what this patch does',
      },
    },
  },
  {
    name: 'batch_patch',
    description:
      'Apply edits to MULTIPLE files in one call. Each entry specifies a file path and an array of search/replace hunks. Edits are applied atomically — if any hunk in any file fails, all changes are rolled back. Use this for coordinated multi-file changes (e.g., refactoring a function + updating all callers).',
    systemMessageDescription: {
      prefix: 'To edit multiple files at once, use batch_patch with an array of patches. Each patch has a path, description, and diff (using ===search===/===replace=== format).',
      exampleArgs: [['patches', '[{"path":"src/a.ts","diff":"===search===\\nconst x = 1\\n===replace===\\nconst x = 2","description":"Update x in a.ts"},{"path":"src/b.ts","diff":"===search===\\nconst x = 1\\n===replace===\\nconst x = 2","description":"Update x in b.ts"}]']],
    },
    parameters: {
      patches: {
        type: 'string',
        required: true,
        description: 'JSON array of patch objects. Each object: {path: string, diff: string (===search===/===replace=== hunks), description: string}. Example: [{"path":"src/a.ts","diff":"===search===\\nconst x = 1\\n===replace===\\nconst x = 2","description":"Update x"}]',
      },
    },
  },
  {
    name: 'git_status',
    description:
      'Return the repository status: current branch, modified files, staged changes, untracked files, and ahead/behind information. Use this to check the workspace state before committing or branching.',
    systemMessageDescription: {
      prefix: 'To check the repository status, use git_status with no arguments.',
      exampleArgs: [],
    },
    parameters: {},
  },
  {
    name: 'git_diff',
    description:
      'Return the diff for the whole repository or for a specific file. Use this to review changes before committing.',
    systemMessageDescription: {
      prefix: 'To see what changed, use git_diff with no arguments for the whole repo, or pass a file_path for a specific file.',
      exampleArgs: [['file_path', 'src/lib/coding/tools.ts']],
    },
    parameters: {
      file_path: {
        type: 'string',
        required: false,
        description: 'Optional path to a specific file to diff. If omitted, returns the diff for the entire repository.',
      },
    },
  },
  {
    name: 'git_commit',
    description:
      'Commit all staged changes with the given message. Make sure changes are staged (e.g., via git add) before calling this tool.',
    systemMessageDescription: {
      prefix: 'To commit staged changes, use git_commit with a concise, descriptive message.',
      exampleArgs: [['message', 'Add user authentication middleware']],
    },
    parameters: {
      message: {
        type: 'string',
        required: true,
        description: 'The commit message. Should be concise and describe the staged changes.',
      },
    },
  },
  {
    name: 'git_branch',
    description:
      'List all branches, or create a new branch with the given name. When creating, the new branch is created from the current HEAD but not checked out.',
    systemMessageDescription: {
      prefix: 'To list branches, use git_branch with no arguments. To create a new branch, pass a name.',
      exampleArgs: [['name', 'feature/new-tooling']],
    },
    parameters: {
      name: {
        type: 'string',
        required: false,
        description: 'Optional name of a new branch to create. If omitted, returns the list of existing branches.',
      },
    },
  },
  {
    name: 'create_checkpoint',
    description:
      'Create a snapshot of the current working tree without modifying it. Uses a git stash when the workspace is a git repository, otherwise copies files to .openllm/checkpoints. Returns a stashRef that can be used with undo_checkpoint to revert changes.',
    systemMessageDescription: {
      prefix: 'Before making risky edits, call create_checkpoint with no arguments to snapshot the working tree.',
      exampleArgs: [],
    },
    parameters: {},
  },
  {
    name: 'undo_checkpoint',
    description:
      'Restore the working tree to a previously created checkpoint. Pass the stashRef returned by create_checkpoint. Works for both git stashes and filesystem snapshots.',
    systemMessageDescription: {
      prefix: 'To revert the working tree to a checkpoint, use undo_checkpoint with the stashRef from create_checkpoint.',
      exampleArgs: [['stashRef', 'abc1234']],
    },
    parameters: {
      stashRef: {
        type: 'string',
        required: true,
        description: 'The stash ref returned by create_checkpoint',
      },
    },
  },
  {
    name: 'todowrite',
    description:
      'Set this chat\'s task todo list (session-local only — not shared across chats). Replaces ALL existing todos with the given items. Use this to plan steps, track progress, and mark sub-tasks as done. Items prefixed with [x] are considered complete.',
    systemMessageDescription: {
      prefix: 'To set or update THIS chat\'s task checklist, use todowrite with a comma-separated list of items. Prefix completed items with "[x]". Todos are not global project state.',
      exampleArgs: [['items', '[x] Fix login bug, [ ] Add validation, [ ] Write tests']],
    },
    parameters: {
      items: {
        type: 'string',
        required: true,
        description: 'Comma-separated list of todo items for this chat only. Prefix completed items with [x]. Example: "[x] Done task, [ ] Pending task"',
      },
    },
  },
  {
    name: 'skill',
    description:
      'Invoke a loaded skill by its ID. Skills are discovered from SKILL.md files in the workspace and provide reusable, project-specific procedures. The skill receives the provided parameters and executes its defined steps.',
    systemMessageDescription: {
      prefix: 'To invoke a loaded skill, use skill with the skill_id and optional parameters as a JSON object.',
      exampleArgs: [['skill_id', 'refactor/move-helper'], ['parameters', '{"old_path":"src/helpers.ts","new_path":"src/utils.ts"}']],
    },
    parameters: {
      skill_id: {
        type: 'string',
        required: true,
        description: 'The unique identifier of the skill to invoke.',
      },
      parameters: {
        type: 'string',
        required: false,
        description: 'Optional JSON object containing parameters to pass to the skill.',
      },
    },
  },
  {
    name: 'task',
    description:
      'Delegate a subtask to a specialized agent. The agent runs autonomously and returns its results. Use this for deep research or complex sub-problems. For PARALLEL work, use batch_task instead. Available agents: build (all tools), plan (read-only planning), general (file ops), explore (fast research). Agents with background:true run in the background — use check_subagent to get results.',
    systemMessageDescription: {
      prefix: 'To delegate a subtask, use task with the agent name and description of what to do.',
      exampleArgs: [['agent', 'explore'], ['description', 'Find all API route files and list their endpoints']],
    },
    parameters: {
      agent: {
        type: 'string',
        required: true,
        description: 'Agent to use: "explore" (read-only research), "plan" (create a todo plan), "general" (multi-step file ops), or a custom agent name.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'What the subtask agent should do. Be specific about the goal and expected output.',
      },
      model: {
        type: 'string',
        required: false,
        description: 'Optional model override for this subagent (e.g. "anthropic/claude-haiku-4"). Defaults to the parent model.',
      },
    },
  },
  {
    name: 'batch_task',
    description:
      'Dispatch multiple subagents in PARALLEL. Each runs independently and returns its own result. Use this when you have 2-3 independent tasks that can run concurrently (e.g. research file A while writing tests for file B). Results are returned in order. Max 3 concurrent subagents.',
    systemMessageDescription: {
      prefix: 'To run multiple subagents in parallel, use batch_task with a JSON array of task objects.',
      exampleArgs: [['tasks', '[{"agent":"explore","description":"Find all API routes"},{"agent":"explore","description":"Find all test files"}]']],
    },
    parameters: {
      tasks: {
        type: 'string',
        required: true,
        description: 'JSON array of task objects, each with: agent (string), description (string), model (optional string). Max 3 tasks. Example: [{"agent":"explore","description":"Find API routes"},{"agent":"general","description":"Add tests for auth.ts"}]',
      },
    },
  },
  {
    name: 'check_subagent',
    description:
      'Check the status of a background subagent. Returns the result if the subagent has completed, or a running status if still in progress.',
    systemMessageDescription: {
      prefix: 'To check on a background subagent, use check_subagent with the subagent ID.',
      exampleArgs: [['subagentId', 'sub-1234567890-abc123']],
    },
    parameters: {
      subagentId: {
        type: 'string',
        required: true,
        description: 'The subagent ID returned by a background task call.',
      },
    },
  },
  {
    name: 'list_subagents',
    description:
      'List all background subagents for this session, showing their status (running/completed/failed) and agent names. Use this to check on background work before deciding to wait or move on.',
    systemMessageDescription: {
      prefix: 'To see all background subagents, use list_subagents (no arguments).',
      exampleArgs: [],
    },
    parameters: {},
  },
  ...PROCESS_TOOLS,
  ...MEMORY_TOOLS,
];

export function getToolDefinitionsForPrompt(): string {
  return CODING_TOOLS.map((tool) => {
    const params = Object.entries(tool.parameters)
      .map(([name, param]) => {
        const required = param.required ? 'required' : 'optional';
        return `    - ${name} (${param.type}, ${required}): ${param.description}`;
      })
      .join('\n');

    return `- ${tool.name}: ${tool.description}\n  Parameters:\n${params}`;
  }).join('\n\n');
}

export function formatToolsForOllama(): string {
  const HIDDEN_TOOLS = new Set(['create_directory']);
  return JSON.stringify(
    CODING_TOOLS.filter((tool) => !HIDDEN_TOOLS.has(tool.name)).map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: 'object',
          properties: Object.fromEntries(
            Object.entries(tool.parameters).map(([name, param]) => [
              name,
              { type: param.type, description: param.description },
            ])
          ),
          required: Object.entries(tool.parameters)
            .filter(([, param]) => param.required)
            .map(([name]) => name),
        },
      },
    }))
  );
}

const READ_ONLY_TOOL_NAMES = new Set(['read_file', 'list_directory', 'search_code', 'search_codebase', 'find_symbol', 'get_callers', 'get_callees', 'get_implementations', 'blast_radius', 'glob', 'grep', 'lsp', 'webfetch', 'websearch', 'attempt_completion', 'todowrite', 'task', 'batch_task', 'check_subagent', 'list_subagents', 'read_process_output', 'list_processes', 'memory_recall']);

/** Tools exposed in plan mode: read/search + plan writes + todos + completion. */
const PLAN_MODE_TOOL_NAMES = new Set([
  'read_file',
  'list_directory',
  'search_code',
  'search_codebase',
  'find_symbol',
  'get_callers',
  'get_callees',
  'get_implementations',
  'blast_radius',
  'glob',
  'grep',
  'lsp',
  'memory_recall',
  'write_file',
  'todowrite',
  'attempt_completion',
]);

function toolToOpenAI(tool: ToolDefinition): unknown {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(tool.parameters).map(([name, param]) => [
            name,
            { type: param.type, description: param.description },
          ])
        ),
        required: Object.entries(tool.parameters)
          .filter(([, param]) => param.required)
          .map(([name]) => name),
      },
    },
  };
}

function mcpToolToOpenAI(tool: {
  namespaced_name: string;
  description?: string;
  input_schema?: unknown;
}): unknown {
  const schema = tool.input_schema;
  const params =
    schema && typeof schema === 'object' && Object.keys(schema as object).length > 0
      ? schema
      : { type: 'object', properties: {}, required: [] };
  return {
    type: 'function',
    function: {
      name: tool.namespaced_name,
      description: tool.description || '',
      parameters: params,
    },
  };
}

export async function getPlanModeTools(): Promise<unknown[]> {
  const HIDDEN_TOOLS = new Set(['create_directory']);
  const base = CODING_TOOLS
    .filter((tool) => (READ_ONLY_TOOL_NAMES.has(tool.name) || tool.name === 'write_file') && !HIDDEN_TOOLS.has(tool.name))
    .map(toolToOpenAI);
  return base;
}

export async function getToolsForModel(
  selectedModel: unknown,
  mode?: AgentMode
): Promise<unknown[]> {
  // Hide create_directory — write_file creates parent dirs automatically,
  // and small models waste steps calling it unnecessarily.
  const HIDDEN_TOOLS = new Set(['create_directory']);
  const base = CODING_TOOLS.filter(
    (tool) => !HIDDEN_TOOLS.has(tool.name)
  ).map(toolToOpenAI) as { function: { name: string } }[];

  let allTools: { function: { name: string } }[] = base;
  try {
    const mcpTools = await fetchMcpToolsList();
    const mcpFormatted = mcpTools
      .filter((t) => READ_ONLY_TOOL_NAMES.has(t.tool_name) || !isLikelyMutating(t))
      .map(mcpToolToOpenAI) as { function: { name: string } }[];
    allTools = [...base, ...mcpFormatted];
  } catch {
    // MCP unavailable — fall back to built-in tools only.
  }

  if (mode === 'plan') {
    return allTools.filter((tool) => PLAN_MODE_TOOL_NAMES.has(tool.function.name));
  }

  return filterToolsByModel(allTools, selectedModel);
}

function isLikelyMutating(t: { tool_name: string; description?: string }): boolean {
  const n = t.tool_name.toLowerCase();
  const d = (t.description || '').toLowerCase();
  return /create|delete|update|write|send|post|put|patch|remove|add|set_|modify|mutate|run_|exec|call|invoke/.test(n)
    || /create|delete|update|write|send|post|put|patch|remove|mutate/.test(d);
}

/**
 * Build a compact tools system message. Only write_file and edit_file get
 * full examples (the tools small models struggle with most). Others are
 * one-liners to save context tokens.
 */
export function buildToolsSystemMessage(workspaceRoot?: string): string {
  const lines: string[] = [
    '# Tools — call these, never paste code in chat',
    '',
  ];

  if (workspaceRoot) {
    const parts = workspaceRoot.replace(/\\/g, '/').split('/');
    const projectName = parts[parts.length - 1] || parts[parts.length - 2] || 'project';
    lines.push(`CWD: ${workspaceRoot.replace(/\\/g, '/')}`);
    lines.push(`Project: ${projectName}`);
    lines.push('');
  }

  const HIDDEN_TOOLS = new Set(['create_directory']);
  for (const tool of CODING_TOOLS) {
    if (HIDDEN_TOOLS.has(tool.name)) continue;
    const desc = tool.systemMessageDescription;
    if (!desc) continue;

    // One-liner for all tools except write_file and edit_file
    // write_file and edit_file get a second line with argument format
    lines.push('- ' + tool.name + ': ' + desc.prefix.split('.')[0] + '.');
    if (tool.name === 'write_file') {
      lines.push('  Args: path, content (full file), description');
    } else if (tool.name === 'edit_file') {
      lines.push('  Args: path, search (exact text to find), replace (new text), description');
    }
  }

  return lines.join('\n');
}

export async function buildMcpToolsSystemMessage(): Promise<string> {
  if (mcpMessageCache && Date.now() - mcpMessageCache.fetchedAt < MCP_MESSAGE_CACHE_TTL_MS) {
    return mcpMessageCache.message;
  }

  try {
    const mcpTools = await fetchMcpToolsList();
    const message = formatMcpToolsMessage(mcpTools);
    mcpMessageCache = { message, fetchedAt: Date.now() };
    return message;
  } catch (err) {
    console.warn('[MCP] tool listing failed or timed out; skipping MCP system message', err);
    return '';
  }
}

function formatMcpToolsMessage(mcpTools: { namespaced_name: string; server_name: string; description?: string }[]): string {
  if (mcpTools.length === 0) return '';
  if (mcpTools.length > MCP_PROGRESSIVE_DISCOVERY_THRESHOLD) {
    return [
      '',
      '# MCP Tools',
      '',
      `There are ${mcpTools.length} MCP tools available across configured servers. The full catalog is too large to list here. Use the \`search_mcp_tools\` tool with a keyword query to discover relevant external tools.`,
      '',
    ].join('\n');
  }
  const lines: string[] = [
    '',
    '# MCP Tools',
    '',
    'You have additional tools provided by MCP (Model Context Protocol) servers. Each MCP tool is namespaced as `mcp_<server>__<tool>`. Use them by emitting a tool call with the namespaced name and the tool\'s own parameters.',
    '',
  ];
  for (const t of mcpTools) {
    lines.push(`- \`${t.namespaced_name}\` (from server "${t.server_name}"): ${t.description || '(no description)'}`);
  }
  return lines.join('\n');
}
