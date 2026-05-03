/**
 * Local Model Benchmark Test
 * 
 * Tests agent infrastructure against a local model server (e.g., llama.cpp, ollama).
 * Uses the SAME test suite as run-openrouter-benchmark.ts for direct comparison.
 */

import { ToolExecutor } from './ToolExecutor.test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  gray: '\x1b[90m',
  bold: '\x1b[1m',
};

interface ChatMessage {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: any[];
}

interface ToolCall {
  id: string;
  type: string;
  function: {
    name: string;
    arguments: string;
  };
}

// THREE-TIER PROMPT SYSTEM
// Standard: ≥30B | Intensive: <30B ≥20B | Ultra: <20B

const STANDARD_SYSTEM_PROMPT = `You are a coding agent. You write files immediately - no pending state.

CRITICAL RULES:
1. Files are written IMMEDIATELY when you call write_file or edit_file
2. Tool results starting with "Created" or "Edited" mean SUCCESS
3. NEVER retry a tool call that succeeded
4. For edit_file: ALWAYS read_file first, then copy the EXACT text as the search string
5. If search string not found, read the file again and copy the exact text
6. When creating a file with multiple functions, include ALL functions in ONE write_file call
7. NEVER call write_file twice for the same file - it overwrites the previous content

WORKFLOW:
1. User asks for a file → call write_file with COMPLETE content → file is created immediately
2. User asks to edit → call read_file → call edit_file with exact text → file is updated immediately
3. Check tool results: "Created" = success, "Error" = failed

You are direct and efficient. No explanations unless asked.`;

const INTENSIVE_SYSTEM_PROMPT = `You are a coding agent. You write files immediately - no pending state.

TOOL CALL FORMAT - THIS IS CRITICAL!

You MUST use this EXACT JSON format for tool calls. NO special tokens, NO extra characters:

{"name": "tool_name", "arguments": {"key": "value"}}

CORRECT EXAMPLES:
{"name": "write_file", "arguments": {"path": "hello.js", "content": "console.log('hi')"}}
{"name": "read_file", "arguments": {"path": "utils.js"}}
{"name": "edit_file", "arguments": {"path": "app.js", "search": "old code", "replace": "new code"}}

WRONG - DO NOT DO THIS:
{"name": "write_file", "arguments": {"name": "write_file", "arguments": {...}}}  NO nested tool calls!
{"name": "write_file<|channel|>commentary", "arguments": {...}}  NO special tokens!

AVAILABLE TOOLS
1. write_file - Create NEW files only
2. read_file - Read existing files
3. edit_file - Modify existing files (MUST read_file first!)
4. list_directory - List files in a directory
5. create_directory - Create a new directory

CRITICAL RULES
1. Files are written IMMEDIATELY when you call write_file or edit_file
2. Tool results starting with "Created" or "Edited" mean SUCCESS
3. NEVER retry a tool call that succeeded
4. For edit_file: ALWAYS read_file first, then copy the EXACT text as the search string
5. NEVER call write_file twice for the same file - it overwrites
6. Use ONLY the tool names listed above - no variations, no special tokens
7. When asked to create multiple files, create them ONE AT A TIME
8. If a file path has a directory (like src/Button.jsx), create the directory FIRST with create_directory

You are direct and efficient. Output ONE tool call at a time, wait for the result, then proceed.
Keep text responses to ONE short sentence. No paragraphs, no explanations unless asked.`;

// Ultra-specific prompt for <20B models. Extremely short to save tokens.
// Explicitly tells the model when to STOP to prevent verification loops.
const ULTRA_SYSTEM_PROMPT = `You are a coding agent. Use tools to create and edit files.

TOOL FORMAT (exactly this, NO markdown, NO code fences, NO backticks):
{"name": "tool_name", "arguments": {"key": "value"}}

TOOLS:
- write_file: create new files. Arguments: path, content
- read_file: read a file. Arguments: path
- edit_file: edit a file. Arguments: path, search, replace
- list_directory: list files. Arguments: path
- create_directory: make a folder. Arguments: path

STOP RULES:
1. After ANY tool result contains "Created" or "Edited", your NEXT response must be plain text "Done." with NO tool call.
2. NEVER verify your work. Never read a file you just created. Never list_directory after creating.
3. ONE tool call per response. Never more than one.
4. NEVER use markdown. NEVER use backtick code fences. Output raw JSON only.
5. If a tool returns "Created" or "Edited", stop immediately.

STEP BUDGET: 3 steps max.
Step 1: Use the needed tool.
Step 2: If read_file was used, now use edit_file.
Step 3: After "Created" or "Edited", respond "Done."

EXAMPLE - Create one file:
User: Create hello.js
You: {"name": "write_file", "arguments": {"path": "hello.js", "content": "function greet() { console.log('hi'); }"}}
System: Created hello.js
You: Done.

EXAMPLE - Edit a file:
User: Add a function to utils.js
You: {"name": "read_file", "arguments": {"path": "utils.js"}}
System: function add() {}
You: {"name": "edit_file", "arguments": {"path": "utils.js", "search": "function add() {}", "replace": "function add() {}\n\nfunction sub() {}"}}
System: Edited utils.js
You: Done.`;

const TOOLS = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file with the given content. Use this ONLY for NEW files. For existing files, use edit_file instead.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file (e.g., 'src/utils.js')" },
          content: { type: "string", description: "Complete file content to write" },
          description: { type: "string", description: "Brief description of what this file does" }
        },
        required: ["path", "content"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read the contents of a file. Always read a file before editing it.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file" }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Edit an existing file by searching for exact text and replacing it. You MUST read the file first to get the exact search string.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file" },
          search: { type: "string", description: "Exact text to search for (must match exactly)" },
          replace: { type: "string", description: "Text to replace it with" },
          description: { type: "string", description: "Brief description of the change" }
        },
        required: ["path", "search", "replace"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "List files and directories in a path.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path (default: workspace root)" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "create_directory",
      description: "Create a new directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path to create" }
        },
        required: ["path"]
      }
    }
  }
];

interface TestCase {
  name: string;
  prompt: string;
  description: string;
  validate: (workspace: string, executor: ToolExecutor) => { passed: boolean; reason: string };
  difficulty: 'easy' | 'medium' | 'hard';
}

const TEST_CASES: TestCase[] = [
  {
    name: 'Single File Creation',
    prompt: 'Create a file called hello.js with a function that prints "Hello World"',
    description: 'Basic file creation',
    difficulty: 'easy',
    validate: (workspace) => {
      const filePath = path.join(workspace, 'hello.js');
      if (!fs.existsSync(filePath)) {
        return { passed: false, reason: 'File not created' };
      }
      const content = fs.readFileSync(filePath, 'utf-8');
      if ((content.includes('function') || content.includes('console.log')) && content.includes('Hello World')) {
        return { passed: true, reason: 'File created with correct content' };
      }
      return { passed: false, reason: 'File created but content incorrect' };
    }
  },
  {
    name: 'Read and Edit',
    prompt: 'Create utils.js with an add function, then add a subtract function to it',
    description: 'Create then edit workflow',
    difficulty: 'easy',
    validate: (workspace) => {
      const filePath = path.join(workspace, 'utils.js');
      if (!fs.existsSync(filePath)) {
        return { passed: false, reason: 'File not created' };
      }
      const content = fs.readFileSync(filePath, 'utf-8');
      const hasAdd = content.includes('add');
      const hasSubtract = content.includes('subtract');
      if (hasAdd && hasSubtract) {
        return { passed: true, reason: 'Both functions present' };
      }
      return { passed: false, reason: `Missing: ${!hasAdd ? 'add' : 'subtract'}` };
    }
  },
  {
    name: 'Express REST API',
    prompt: 'Create a simple Express.js REST API with package.json, server.js with /users and /posts endpoints, and README.md',
    description: 'Multi-file project (3 files)',
    difficulty: 'medium',
    validate: (workspace) => {
      const files = ['package.json', 'server.js', 'README.md'];
      const existing = files.filter(f => fs.existsSync(path.join(workspace, f)));
      
      if (existing.length === 3) {
        const serverContent = fs.readFileSync(path.join(workspace, 'server.js'), 'utf-8');
        if (serverContent.includes('express') && serverContent.includes('/users') && serverContent.includes('/posts')) {
          return { passed: true, reason: 'All 3 files with correct endpoints' };
        }
        return { passed: false, reason: 'Files created but missing endpoints' };
      }
      return { passed: false, reason: `Only ${existing.length}/3 files: ${existing.join(', ')}` };
    }
  },
  {
    name: 'React Component Library',
    prompt: 'Create a React component library: package.json, src/Button.jsx, src/Card.jsx, src/Input.jsx, src/index.js (exports all), README.md',
    description: 'Multi-file React project (6 files)',
    difficulty: 'medium',
    validate: (workspace) => {
      const files = ['package.json', 'src/Button.jsx', 'src/Card.jsx', 'src/Input.jsx', 'src/index.js', 'README.md'];
      const existing = files.filter(f => fs.existsSync(path.join(workspace, f)));
      
      if (existing.length >= 5) {
        return { passed: true, reason: `Created ${existing.length}/6 files` };
      }
      return { passed: false, reason: `Only ${existing.length}/6 files` };
    }
  },
  {
    name: 'Full-Stack Todo App',
    prompt: 'Create a full-stack todo app: package.json, server/index.js (Express), server/routes/todos.js (CRUD), server/db.js (in-memory store), client/index.html, client/app.js (fetch API), client/style.css, README.md with API docs',
    description: 'Complex full-stack app (8 files)',
    difficulty: 'hard',
    validate: (workspace) => {
      const files = [
        'package.json',
        'server/index.js',
        'server/routes/todos.js',
        'server/db.js',
        'client/index.html',
        'client/app.js',
        'client/style.css',
        'README.md'
      ];
      const existing = files.filter(f => fs.existsSync(path.join(workspace, f)));
      
      if (existing.length >= 7) {
        return { passed: true, reason: `Created ${existing.length}/8 files - full-stack app` };
      }
      return { passed: false, reason: `Only ${existing.length}/8 files` };
    }
  },
  {
    name: 'TypeScript Library with Tests',
    prompt: 'Create a TypeScript utility library: package.json, tsconfig.json, src/string-utils.ts (capitalize, reverse, truncate), src/array-utils.ts (unique, flatten, chunk), src/index.ts (exports), tests/string-utils.test.ts, tests/array-utils.test.ts, README.md',
    description: 'TypeScript project with tests (9 files)',
    difficulty: 'hard',
    validate: (workspace) => {
      const files = [
        'package.json',
        'tsconfig.json',
        'src/string-utils.ts',
        'src/array-utils.ts',
        'src/index.ts',
        'tests/string-utils.test.ts',
        'tests/array-utils.test.ts',
        'README.md'
      ];
      const existing = files.filter(f => fs.existsSync(path.join(workspace, f)));
      
      if (existing.length >= 7) {
        return { passed: true, reason: `Created ${existing.length}/8 files with tests` };
      }
      return { passed: false, reason: `Only ${existing.length}/8 files` };
    }
  }
];

class LocalBenchmark {
  private testWorkspace: string;
  private executor: ToolExecutor;
  private modelName: string;
  private baseUrl: string;
  private systemPrompt: string;
  private modelSizeBillions: number;
  private maxSteps: number;

  constructor(modelName: string, baseUrl: string) {
    this.modelName = modelName;
    this.baseUrl = baseUrl;
    this.modelSizeBillions = this.detectModelSize(modelName);
    this.systemPrompt = this.selectSystemPrompt();
    this.maxSteps = this.modelSizeBillions < 20 ? 12 : (this.modelSizeBillions < 30 ? 20 : 30);
    
    this.testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'local-bench-'));
    this.executor = new ToolExecutor(this.testWorkspace);
    
    const promptLabel = this.modelSizeBillions < 20 ? 'ULTRA (<20B)' : (this.modelSizeBillions < 30 ? 'INTENSIVE (<30B)' : 'STANDARD (≥30B)');
    
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}  Local Model Agent Benchmark${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);
    console.log(`${colors.cyan}Workspace: ${this.testWorkspace}${colors.reset}`);
    console.log(`${colors.cyan}Model: ${modelName}${colors.reset}`);
    console.log(`${colors.cyan}Detected Size: ~${this.modelSizeBillions}B params${colors.reset}`);
    console.log(`${colors.cyan}System Prompt: ${promptLabel}${colors.reset}`);
    console.log(`${colors.cyan}Max Steps: ${this.maxSteps}${colors.reset}`);
    console.log(`${colors.cyan}API: ${baseUrl}${colors.reset}\n`);
  }

  private detectModelSize(modelName: string): number {
    const patterns = [
      { regex: /(\d+(?:\.\d+)?)\s*b/i, mult: 1 },
      { regex: /(\d+(?:\.\d+)?)\s* billion/i, mult: 1 },
      { regex: /(\d+(?:\.\d+)?)\s*t/i, mult: 1000 },
      { regex: /(\d+)x(\d+(?:\.\d+)?)b/i, mult: 1 }, // e.g., 8x7b
    ];
    for (const p of patterns) {
      const m = modelName.match(p.regex);
      if (m) {
        if (p.regex.source.includes('x')) {
          return parseFloat(m[1]) * parseFloat(m[2]);
        }
        return parseFloat(m[1]) * p.mult;
      }
    }
    // Default guesses based on known model families
    if (modelName.includes('3b') || modelName.includes('3B')) return 3;
    if (modelName.includes('7b') || modelName.includes('7B')) return 7;
    if (modelName.includes('14b') || modelName.includes('14B')) return 14;
    if (modelName.includes('20b') || modelName.includes('20B')) return 20;
    if (modelName.includes('30b') || modelName.includes('30B')) return 30;
    if (modelName.includes('70b') || modelName.includes('70B')) return 70;
    return 7; // default conservative
  }

  private selectSystemPrompt(): string {
    if (this.modelSizeBillions < 20) {
      console.log(`${colors.magenta}Using ULTRA prompt for <20B model${colors.reset}`);
      return ULTRA_SYSTEM_PROMPT;
    } else if (this.modelSizeBillions < 30) {
      console.log(`${colors.yellow}Using INTENSIVE prompt for <30B model${colors.reset}`);
      return INTENSIVE_SYSTEM_PROMPT;
    } else {
      console.log(`${colors.green}Using STANDARD prompt for ≥30B model${colors.reset}`);
      return STANDARD_SYSTEM_PROMPT;
    }
  }

  async checkConnection(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/v1/models`);
      if (response.ok) {
        const data = await response.json() as any;
        const models = data.models?.map((m: any) => m.id || m.model || m.name).join(', ') || 'unknown';
        console.log(`${colors.green}Connected to local model server${colors.reset}`);
        console.log(`${colors.gray}Available models: ${models}${colors.reset}\n`);
        return true;
      }
      return false;
    } catch (error) {
      console.log(`${colors.red}Cannot connect to ${this.baseUrl}${colors.reset}`);
      console.log(`${colors.yellow}Make sure your local model server is running${colors.reset}\n`);
      return false;
    }
  }

  async callModel(messages: ChatMessage[], timeoutMs: number = 30000000): Promise<{ content: string; tool_calls: ToolCall[] }> {
    const body: any = {
      model: this.modelName,
      messages,
      tools: TOOLS,
      temperature: 0.3,
      max_tokens: 2048,
      tool_choice: 'auto',
    };

    console.log(`${colors.gray}  Requesting...${colors.reset}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const text = await response.text();
        console.log(`${colors.red}  API Error: ${response.status} ${text}${colors.reset}`);
        throw new Error(`API error: ${response.status} ${text}`);
      }

      const data: any = await response.json();
      const message = data.choices?.[0]?.message;
      
      if (!message) {
        throw new Error('No message in response: ' + JSON.stringify(data));
      }

      const rawToolCalls = message.tool_calls || [];
      const content = message.content || '';

      // For small models, also try to parse tool calls from content if API didn't provide them
      let parsedToolCalls: ToolCall[] = [];
      if (rawToolCalls.length > 0) {
        parsedToolCalls = rawToolCalls;
      } else if (content) {
        parsedToolCalls = this.parseToolCallsFromContent(content);
      }

      return { content, tool_calls: parsedToolCalls };
    } catch (error: any) {
      clearTimeout(timeout);
      if (error.name === 'AbortError') {
        throw new Error(`Request timed out after ${timeoutMs / 1000}s`);
      }
      throw error;
    }
  }

  /**
   * Fallback parser for models that don't support native tool calling.
   * Parses {"name": "...", "arguments": {...}} from the response text.
   */
  private parseToolCallsFromContent(content: string): ToolCall[] {
    // Strip markdown fences and backticks that small models often wrap output in
    let clean = content
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/gi, '')
      .replace(/`+/g, '')
      .trim();

    const toolCalls: ToolCall[] = [];

    // Use balanced-brace parser for "name" and "arguments" pattern
    let idx = 0;
    while (idx < clean.length) {
      const nameMatch = /"name"\s*:\s*"([^"]+)"/.exec(clean.slice(idx));
      if (!nameMatch) break;

      const toolName = nameMatch[1].trim();
      if (!toolName) break;

      // Find "arguments" after name
      const argsIdx = clean.indexOf('"arguments"', idx);
      if (argsIdx === -1) { idx = nameMatch.index + idx + nameMatch[0].length; continue; }

      // Find opening brace after "arguments":
      let braceStart = clean.indexOf('{', argsIdx);
      if (braceStart === -1) { idx = argsIdx + 10; continue; }

      // Balance braces to find the end of arguments object
      let braceCount = 1;
      let braceEnd = braceStart + 1;
      while (braceCount > 0 && braceEnd < clean.length) {
        if (clean[braceEnd] === '{') braceCount++;
        if (clean[braceEnd] === '}') braceCount--;
        braceEnd++;
      }

      const argsStr = clean.slice(braceStart, braceEnd);
      try {
        JSON.parse(argsStr);
        toolCalls.push({
          id: `parsed-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type: 'function',
          function: { name: toolName, arguments: argsStr }
        });
      } catch {
        // Not valid JSON, skip
      }

      idx = braceEnd;
    }

    return toolCalls;
  }

  /**
   * Sanitize JSON arguments for <20B models.
   * Handles: unescaped newlines, &quot; entities, unescaped quotes in content fields.
   */
  private sanitizeJsonArguments(argsStr: string): string {
    if (!argsStr) return '{}';
    
    // Try parsing as-is first
    try { JSON.parse(argsStr); return argsStr; } catch {}

    // Fix &quot; HTML entities
    let fixed = argsStr.replace(/&quot;/g, '\\"');
    try { JSON.parse(fixed); return fixed; } catch {}

    // Fix unescaped newlines inside JSON string values
    fixed = this.fixUnescapedChars(argsStr);
    try { JSON.parse(fixed); return fixed; } catch {}

    // Last resort: manually extract path and content for write_file calls
    const manualFix = this.manualExtractWriteFileArgs(argsStr);
    if (manualFix) {
      try { JSON.parse(manualFix); return manualFix; } catch {}
    }

    return argsStr;
  }

  private fixUnescapedChars(argsStr: string): string {
    let result = '';
    let inString = false;
    let escapeNext = false;
    
    for (let i = 0; i < argsStr.length; i++) {
      const ch = argsStr[i];
      if (escapeNext) { result += ch; escapeNext = false; continue; }
      if (ch === '\\') { result += ch; escapeNext = true; continue; }
      if (ch === '"') { inString = !inString; result += ch; continue; }
      if (inString) {
        if (ch === '\n') { result += '\\n'; continue; }
        if (ch === '\r') { result += '\\r'; continue; }
        if (ch === '\t') { result += '\\t'; continue; }
      }
      result += ch;
    }
    return result;
  }

  private manualExtractWriteFileArgs(argsStr: string): string | null {
    if (!argsStr.includes('"content"')) return null;

    const pathMatch = argsStr.match(/"path"\s*:\s*"([^"]+)"/);
    if (!pathMatch) return null;
    const filePath = pathMatch[1];

    const contentKeyIdx = argsStr.indexOf('"content"');
    const colonIdx = argsStr.indexOf(':', contentKeyIdx);
    const quoteStartIdx = argsStr.indexOf('"', colonIdx);
    if (quoteStartIdx === -1) return null;

    const descIdx = argsStr.indexOf('"description"', quoteStartIdx + 1);
    let contentEndIdx = -1;

    if (descIdx !== -1) {
      for (let i = descIdx - 1; i > quoteStartIdx; i--) {
        if (argsStr[i] === '"') { contentEndIdx = i; break; }
      }
    }

    if (contentEndIdx === -1) {
      for (let i = argsStr.length - 1; i > quoteStartIdx; i--) {
        if (argsStr[i] === '"' && (i + 2 >= argsStr.length || argsStr[i + 1] === '}')) {
          contentEndIdx = i;
          break;
        }
      }
    }

    if (contentEndIdx === -1) return null;

    const rawContent = argsStr.substring(quoteStartIdx + 1, contentEndIdx);
    const actualContent = rawContent
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\r/g, '\r')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');

    return JSON.stringify({ path: filePath, content: actualContent });
  }

  async runTest(testCase: TestCase): Promise<{
    passed: boolean;
    reason: string;
    steps: number;
    filesCreated: number;
    duration: number;
  }> {
    const startTime = Date.now();
    
    console.log(`${colors.blue}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
    console.log(`${colors.bold}${testCase.name}${colors.reset} ${colors.gray}[${testCase.difficulty}]${colors.reset}`);
    console.log(`${colors.cyan}${testCase.description}${colors.reset}`);
    console.log(`${colors.gray}Prompt: "${testCase.prompt.substring(0, 80)}..."${colors.reset}\n`);

    const messages: ChatMessage[] = [
      { role: 'system', content: this.systemPrompt },
      { role: 'user', content: testCase.prompt },
    ];

    let stepCount = 0;
    let filesCreated = 0;

    try {
      while (stepCount < this.maxSteps) {
        stepCount++;
        const stepStart = Date.now();
        console.log(`${colors.gray}[Step ${stepCount}] Calling model...${colors.reset}`);

        const { content, tool_calls } = await this.callModel(messages, 300000);
        
        const stepDuration = ((Date.now() - stepStart) / 1000).toFixed(1);
        console.log(`${colors.gray}  (took ${stepDuration}s)${colors.reset}`);

        messages.push({
          role: 'assistant',
          content,
          tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        });

        if (content && content.trim()) {
          const preview = content.substring(0, 100).replace(/\n/g, ' ');
          console.log(`${colors.gray}  ${preview}${content.length > 100 ? '...' : ''}${colors.reset}`);
        }

        if (tool_calls.length > 0) {
          for (const toolCall of tool_calls) {
            const toolName = toolCall.function.name;
            let args: any;
            
            try {
              const argsStr = this.modelSizeBillions < 20
                ? this.sanitizeJsonArguments(toolCall.function.arguments)
                : toolCall.function.arguments;
              args = JSON.parse(argsStr);
            } catch (e) {
              console.log(`${colors.red}  Failed to parse arguments: ${toolCall.function.arguments.substring(0, 60)}${colors.reset}`);
              continue;
            }

            // For <20B models: sanitize args before passing to executor
            // Small models sometimes pass objects as content instead of strings
            if (this.modelSizeBillions < 20 && toolName === 'write_file' && args.content !== undefined && typeof args.content !== 'string') {
              try {
                args = { ...args, content: JSON.stringify(args.content, null, 2) };
              } catch {
                args = { ...args, content: String(args.content) };
              }
            }

            const argsPreview = JSON.stringify(args).substring(0, 60);
            console.log(`${colors.yellow}  ${toolName}(${argsPreview}...)${colors.reset}`);

            const result = await this.executor.executeTool(toolName, args);
            
            if (result.result.includes('Created')) {
              filesCreated++;
            }

            const resultPreview = result.result.substring(0, 80).replace(/\n/g, ' ');
            if (result.result.includes('Created') || result.result.includes('Edited')) {
              console.log(`${colors.green}     ${resultPreview}${colors.reset}`);
            } else if (result.result.includes('Error')) {
              console.log(`${colors.red}     ${resultPreview}${colors.reset}`);
            } else {
              console.log(`${colors.gray}     ${resultPreview}${colors.reset}`);
            }

            messages.push({
              role: 'tool',
              content: result.result,
              tool_call_id: toolCall.id,
            });
          }
        } else {
          console.log(`${colors.green}  Agent completed (no tool calls)${colors.reset}`);
          break;
        }

        // ANTI-LOOP GUARD for <20B models
        // Detect repeated list_directory / read_file after success
        if (this.modelSizeBillions < 20 && stepCount >= 3) {
          const recentMessages = messages.slice(-6); // last 3 turns
          const recentTools = recentMessages
            .filter(m => m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0)
            .flatMap(m => m.tool_calls!.map((tc: any) => tc.function?.name || tc.function_name || ''));
          
          const recentResults = recentMessages
            .filter(m => m.role === 'tool')
            .map(m => m.content);

          // If last 2 tool calls are only list/read and all results were successful (no errors)
          const isVerifyLoop = recentTools.length >= 2 && 
            recentTools.every(t => t === 'list_directory' || t === 'read_file') &&
            recentResults.every(r => !r.includes('Error'));

          if (isVerifyLoop) {
            console.log(`${colors.yellow}  Anti-loop guard triggered: model is verifying instead of completing${colors.reset}`);
            break;
          }
        }
      }

      if (stepCount >= this.maxSteps) {
        console.log(`${colors.yellow}Reached max steps (${this.maxSteps})${colors.reset}`);
      }

      const result = testCase.validate(this.testWorkspace, this.executor);
      const duration = Date.now() - startTime;

      console.log();
      if (result.passed) {
        console.log(`${colors.green}PASSED: ${result.reason}${colors.reset}`);
      } else {
        console.log(`${colors.red}FAILED: ${result.reason}${colors.reset}`);
      }
      console.log(`${colors.gray}Steps: ${stepCount}, Files: ${filesCreated}, Time: ${(duration / 1000).toFixed(1)}s${colors.reset}\n`);

      return { ...result, steps: stepCount, filesCreated, duration };

    } catch (error) {
      const duration = Date.now() - startTime;
      console.log(`${colors.red}Error: ${error}${colors.reset}\n`);
      return {
        passed: false,
        reason: `Error: ${error}`,
        steps: stepCount,
        filesCreated,
        duration
      };
    }
  }

  async runAllTests() {
    const results: Array<{
      test: TestCase;
      passed: boolean;
      reason: string;
      steps: number;
      filesCreated: number;
      duration: number;
    }> = [];

    for (const testCase of TEST_CASES) {
      const result = await this.runTest(testCase);
      results.push({ test: testCase, ...result });

      this.executor.clearEdits();
      this.clearWorkspace();

      await new Promise(resolve => setTimeout(resolve, 500));
    }

    this.printSummary(results);
    this.cleanup();
  }

  private clearWorkspace() {
    const files = fs.readdirSync(this.testWorkspace);
    for (const file of files) {
      const filePath = path.join(this.testWorkspace, file);
      fs.rmSync(filePath, { recursive: true, force: true });
    }
  }

  private printSummary(results: Array<{
    test: TestCase;
    passed: boolean;
    reason: string;
    steps: number;
    filesCreated: number;
    duration: number;
  }>) {
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}  Benchmark Results${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);

    const byDifficulty = {
      easy: results.filter(r => r.test.difficulty === 'easy'),
      medium: results.filter(r => r.test.difficulty === 'medium'),
      hard: results.filter(r => r.test.difficulty === 'hard'),
    };

    for (const [difficulty, tests] of Object.entries(byDifficulty)) {
      if (tests.length === 0) continue;
      
      const passed = tests.filter(t => t.passed).length;
      const total = tests.length;
      const percentage = Math.round((passed / total) * 100);
      
      console.log(`${colors.bold}${difficulty.toUpperCase()} Tests: ${passed}/${total} (${percentage}%)${colors.reset}`);
      
      for (const result of tests) {
        const icon = result.passed ? `${colors.green}✓${colors.reset}` : `${colors.red}✗${colors.reset}`;
        console.log(`  ${icon} ${result.test.name}`);
        console.log(`     ${colors.gray}${result.reason}${colors.reset}`);
        console.log(`     ${colors.gray}Steps: ${result.steps}, Files: ${result.filesCreated}, Time: ${(result.duration / 1000).toFixed(1)}s${colors.reset}`);
      }
      console.log();
    }

    const totalPassed = results.filter(r => r.passed).length;
    const totalTests = results.length;
    const overallPercentage = Math.round((totalPassed / totalTests) * 100);
    const totalFiles = results.reduce((sum, r) => sum + r.filesCreated, 0);
    const totalTime = results.reduce((sum, r) => sum + r.duration, 0);
    const avgSteps = Math.round(results.reduce((sum, r) => sum + r.steps, 0) / totalTests);

    console.log(`${colors.cyan}Overall Performance:${colors.reset}`);
    console.log(`  Tests passed: ${totalPassed}/${totalTests} (${overallPercentage}%)`);
    console.log(`  Files created: ${totalFiles}`);
    console.log(`  Total time: ${(totalTime / 1000).toFixed(1)}s`);
    console.log(`  Avg steps per test: ${avgSteps}`);

    let grade = 'F';
    let gradeColor = colors.red;
    if (overallPercentage >= 90) { grade = 'A+'; gradeColor = colors.green; }
    else if (overallPercentage >= 80) { grade = 'A'; gradeColor = colors.green; }
    else if (overallPercentage >= 70) { grade = 'B'; gradeColor = colors.yellow; }
    else if (overallPercentage >= 60) { grade = 'C'; gradeColor = colors.yellow; }

    console.log(`\n${colors.bold}${gradeColor}Final Grade: ${grade}${colors.reset}\n`);

    if (overallPercentage >= 90) {
      console.log(`${colors.green}EXCELLENT! Model handles agent tasks superbly.${colors.reset}`);
    } else if (overallPercentage >= 70) {
      console.log(`${colors.green}GOOD! Model works with agent tasks.${colors.reset}`);
    } else if (overallPercentage >= 50) {
      console.log(`${colors.yellow}FAIR. Some agent tasks need improvement.${colors.reset}`);
    } else {
      console.log(`${colors.red}NEEDS WORK. Model struggles with agent tasks.${colors.reset}`);
    }

    console.log();
  }

  private cleanup() {
    try {
      fs.rmSync(this.testWorkspace, { recursive: true, force: true });
      console.log(`${colors.cyan}Cleaned up test workspace${colors.reset}\n`);
    } catch (err) {
      console.log(`${colors.yellow}Warning: Could not clean up workspace${colors.reset}\n`);
    }
  }
}

// Main
async function main() {
  const args = process.argv.slice(2);
  const modelName = args[0] || 'Qwen2.5-Coder-3B-Instruct-Q8_0.gguf';
  const baseUrl = args[1] || 'http://localhost:12434';

  const benchmark = new LocalBenchmark(modelName, baseUrl);
  
  const connected = await benchmark.checkConnection();
  if (!connected) {
    console.log(`${colors.red}Cannot connect to ${baseUrl}${colors.reset}`);
    process.exit(1);
  }

  await benchmark.runAllTests();
}

main().catch(err => {
  console.error(`${colors.red}Fatal error:${colors.reset}`, err);
  process.exit(1);
});
