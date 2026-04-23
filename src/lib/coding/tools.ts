export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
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
      'Propose an edit to a file using search/replace. The search block must match existing code in the file. The replace block will replace the matched code. REQUIRES USER APPROVAL before applying.',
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
      'Create a new file or completely overwrite an existing file. REQUIRES USER APPROVAL before applying.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path for the new file (relative to workspace root, or absolute)',
      },
      content: {
        type: 'string',
        required: true,
        description: 'The complete content to write to the file',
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
      'Run a shell command in the workspace directory and return the output. Use this for builds, tests, installing dependencies, running scripts, etc.',
    parameters: {
      command: {
        type: 'string',
        required: true,
        description: 'The command to execute (e.g., "npm test", "python main.py", "ls -la")',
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
  return JSON.stringify(
    CODING_TOOLS.map((tool) => ({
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
  return CODING_TOOLS.map((tool) => ({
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
