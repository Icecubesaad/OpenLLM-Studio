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
      'Edit an existing file using search/replace. The search block must match existing code in the file. The replace block will replace the matched code. You MUST read_file before calling edit_file on any file you haven\'t read in this conversation, or the edit will fail.',
    systemMessageDescription: {
      prefix: 'To modify an existing file, use edit_file with the filepath, the exact code to find (search), and the replacement code (replace). Always read_file first!',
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
      'Create a NEW file only. Do NOT use this for existing files — use edit_file instead to make surgical changes. Using write_file on an existing file will FAIL.',
    systemMessageDescription: {
      prefix: 'To create a NEW file, use write_file with the filepath and the complete file contents.',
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
    name: 'run_command',
    description:
      'Run a shell command in the workspace directory and return the output. Use this for builds, tests, installing dependencies, running scripts, etc. Commands time out after 30 seconds.',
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
      'Run the project test suite or type-checker (auto-detects npm test / cargo test / pytest / go test / tsc). Hard 60s timeout. Returns exit code, stdout, stderr. Call this after edits to verify nothing broke.',
    systemMessageDescription: {
      prefix: 'To verify your changes, call run_tests after editing. It auto-detects the framework.',
      exampleArgs: [],
    },
    parameters: {
      timeout_secs: {
        type: 'number',
        required: false,
        description: 'Timeout in seconds (default 60, max 300).',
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

export function getToolsForLlamaServer(): unknown[] {
  // Hide create_directory — write_file creates parent dirs automatically,
  // and small models waste steps calling it unnecessarily.
  const HIDDEN_TOOLS = new Set(['create_directory']);
  return CODING_TOOLS
    .filter((tool) => !HIDDEN_TOOLS.has(tool.name))
    .map((tool) => ({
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
  }));
}

/**
 * Build a compact tools system message. Only write_file and edit_file get
 * full examples (the tools small models struggle with most). Others are
 * one-liners to save context tokens.
 */
export function buildToolsSystemMessage(): string {
  const lines: string[] = [
    '# Tools - use tool calls, NOT code blocks in chat',
    '',
  ];

  const HIDDEN_TOOLS = new Set(['create_directory']);
  for (const tool of CODING_TOOLS) {
    if (HIDDEN_TOOLS.has(tool.name)) continue;
    const desc = tool.systemMessageDescription;
    if (!desc) continue;

    if (tool.name === 'write_file' || tool.name === 'edit_file') {
      lines.push('## ' + tool.name);
      lines.push(desc.prefix);
      const argsJson = desc.exampleArgs.map(([k, v]) => "\"" + k + "\": \"" + v + "\"").join(", ");
      lines.push('Example: {"name": "' + tool.name + '", "arguments": {' + argsJson + '}}');
      lines.push('');
    } else {
      lines.push('- ' + tool.name + ': ' + desc.prefix);
    }
  }

  lines.push('');
  lines.push('Rules: Always use tool calls. Never paste code in chat. read_file before edit_file. write_file for new files only. One edit per step.');

  return lines.join('\n');
}
