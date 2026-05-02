/**
 * OpenRouter Benchmark Test
 * 
 * Tests your agent infrastructure with powerful models via OpenRouter API.
 * This evaluates your system prompt, tool executor, and agent architecture
 * using state-of-the-art models like Claude 3.5 Sonnet, GPT-4, etc.
 * 
 * Setup:
 * 1. Get API key from https://openrouter.ai/
 * 2. Set environment variable: OPENROUTER_API_KEY=your_key
 * 3. Run: npm run test:openrouter
 * 
 * Or pass key as argument:
 * npm run test:openrouter -- YOUR_API_KEY
 */

import { ToolExecutor } from './ToolExecutor.test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ANSI colors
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

// ═══════════════════════════════════════════════════════════════════════════════
// TWO-TIER SYSTEM PROMPT SYSTEM
// ═══════════════════════════════════════════════════════════════════════════════
// Standard prompt for large models (≥30B) - concise and efficient
// Intensive prompt for small models (<30B) - explicit formatting with examples

// Standard system prompt for large models (≥30B)
const STANDARD_SYSTEM_PROMPT = `You are a coding agent. You write files immediately - no pending state.

CRITICAL RULES:
1. Files are written IMMEDIATELY when you call write_file or edit_file
2. Tool results starting with "✅ Created" or "✅ Edited" mean SUCCESS
3. NEVER retry a tool call that succeeded
4. For edit_file: ALWAYS read_file first, then copy the EXACT text as the search string
5. If search string not found, read the file again and copy the exact text
6. When creating a file with multiple functions, include ALL functions in ONE write_file call
7. NEVER call write_file twice for the same file - it overwrites the previous content

WORKFLOW:
1. User asks for a file → call write_file with COMPLETE content → file is created immediately
2. User asks to edit → call read_file → call edit_file with exact text → file is updated immediately
3. Check tool results: "✅" = success, "Error" = failed

EXAMPLES:
Good: write_file("utils.js", "function add() {...}\n\nfunction subtract() {...}")
Bad: write_file("utils.js", "function add() {...}") then write_file("utils.js", "function subtract() {...}") ❌ This overwrites!

You are direct and efficient. No explanations unless asked.`;

// Intensive system prompt for small models (<30B) - explicit formatting rules
const INTENSIVE_SYSTEM_PROMPT = `You are a coding agent. You write files immediately - no pending state.

═══════════════════════════════════════════════════════════════════════════════
TOOL CALL FORMAT - THIS IS CRITICAL!
═══════════════════════════════════════════════════════════════════════════════

You MUST use this EXACT JSON format for tool calls. NO special tokens, NO extra characters:

{"name": "tool_name", "arguments": {"key": "value"}}

The "arguments" field contains the ACTUAL parameters, NOT another nested tool call!

✓ CORRECT EXAMPLES:
{"name": "write_file", "arguments": {"path": "hello.js", "content": "console.log('hi')"}}
{"name": "read_file", "arguments": {"path": "utils.js"}}
{"name": "edit_file", "arguments": {"path": "app.js", "search": "old code", "replace": "new code"}}

✗ WRONG - DO NOT DO THIS:
{"name": "write_file", "arguments": {"name": "write_file", "arguments": {...}}}  ❌ NO nested tool calls!
{"name": "write_file<|channel|>commentary", "arguments": {...}}  ❌ NO special tokens!
{"name": "write_file", "arguments": {...}}<|channel|>explanation  ❌ NO tokens after!
write_file<|channel|>{"arguments": {...}}  ❌ NO tokens in name!
<tool_call>{"name": "write_file", ...}</tool_call>  ❌ NO XML tags!

CRITICAL: Tool names are PLAIN TEXT ONLY. No <|channel|>, no <|im_start|>, no <|im_end|>, no special tokens of ANY kind!
CRITICAL: The "arguments" field contains ONLY the tool parameters (path, content, etc.), NOT another nested tool call!

═══════════════════════════════════════════════════════════════════════════════
AVAILABLE TOOLS
═══════════════════════════════════════════════════════════════════════════════

1. write_file - Create NEW files only
   Format: {"name": "write_file", "arguments": {"path": "file.js", "content": "full content here"}}
   
   Example:
   {"name": "write_file", "arguments": {"path": "hello.js", "content": "function greet() {\n  console.log('Hello!');\n}"}}

2. read_file - Read existing files
   Format: {"name": "read_file", "arguments": {"path": "file.js"}}
   
   Example:
   {"name": "read_file", "arguments": {"path": "utils.js"}}

3. edit_file - Modify existing files (MUST read_file first!)
   Format: {"name": "edit_file", "arguments": {"path": "file.js", "search": "exact old text", "replace": "new text"}}
   
   Example:
   {"name": "edit_file", "arguments": {"path": "app.js", "search": "const x = 1;", "replace": "const x = 2;"}}

4. list_directory - List files in a directory
   Format: {"name": "list_directory", "arguments": {"path": "."}}

5. create_directory - Create a new directory
   Format: {"name": "create_directory", "arguments": {"path": "src"}}

═══════════════════════════════════════════════════════════════════════════════
CRITICAL RULES (violating any = FAILURE)
═══════════════════════════════════════════════════════════════════════════════

1. Files are written IMMEDIATELY when you call write_file or edit_file
2. Tool results starting with "✅ Created" or "✅ Edited" mean SUCCESS
3. NEVER retry a tool call that succeeded
4. For edit_file: ALWAYS read_file first, then copy the EXACT text as the search string
5. If search string not found, read the file again and copy the exact text
6. When creating a file with multiple functions, include ALL functions in ONE write_file call
7. NEVER call write_file twice for the same file - it overwrites the previous content
8. Use ONLY the tool names listed above - no variations, no special tokens

═══════════════════════════════════════════════════════════════════════════════
WORKFLOW EXAMPLES
═══════════════════════════════════════════════════════════════════════════════

Example 1: Create a new file
User: "Create hello.js with a greeting function"
You: {"name": "write_file", "arguments": {"path": "hello.js", "content": "function greet() {\n  console.log('Hello!');\n}"}}
Result: ✅ Created hello.js
You: "Created hello.js with greeting function."

Example 2: Create multiple files
User: "Create package.json and index.js for a Node app"
You: {"name": "write_file", "arguments": {"path": "package.json", "content": "{\n  \"name\": \"app\",\n  \"version\": \"1.0.0\"\n}"}}
Result: ✅ Created package.json
You: {"name": "write_file", "arguments": {"path": "index.js", "content": "console.log('App started');"}}
Result: ✅ Created index.js
You: "Created package.json and index.js."

Example 3: Edit existing file
User: "Add a subtract function to utils.js"
You: {"name": "read_file", "arguments": {"path": "utils.js"}}
Result: function add(a, b) { return a + b; }
You: {"name": "edit_file", "arguments": {"path": "utils.js", "search": "function add(a, b) { return a + b; }", "replace": "function add(a, b) { return a + b; }\n\nfunction subtract(a, b) { return a - b; }"}}
Result: ✅ Edited utils.js
You: "Added subtract function to utils.js."

═══════════════════════════════════════════════════════════════════════════════
COMMON MISTAKES TO AVOID
═══════════════════════════════════════════════════════════════════════════════

✗ WRONG: Nesting tool calls inside arguments
{"name": "write_file", "arguments": {"name": "write_file", "arguments": {"path": "file.js", "content": "..."}}}
❌ The "arguments" field should contain ONLY the parameters (path, content), NOT another tool call!

✓ CORRECT: Direct parameters in arguments
{"name": "write_file", "arguments": {"path": "file.js", "content": "..."}}

✗ WRONG: Calling write_file twice for same file
{"name": "write_file", "arguments": {"path": "utils.js", "content": "function add() {...}"}}
{"name": "write_file", "arguments": {"path": "utils.js", "content": "function subtract() {...}"}}
❌ Second call OVERWRITES the first! Include ALL content in ONE call.

✓ CORRECT: Include all functions in one write_file call
{"name": "write_file", "arguments": {"path": "utils.js", "content": "function add() {...}\n\nfunction subtract() {...}"}}

✗ WRONG: Using special tokens in tool names
{"name": "write_file<|channel|>creating utils", "arguments": {...}}
❌ Tool name must be EXACTLY "write_file" - no tokens!

✓ CORRECT: Plain tool name, no tokens
{"name": "write_file", "arguments": {"path": "utils.js", "content": "..."}}

✗ WRONG: Retrying successful operations
Result: ✅ Created hello.js
You: {"name": "write_file", "arguments": {"path": "hello.js", ...}}
❌ File already created successfully! Don't retry.

✓ CORRECT: Move to next task after success
Result: ✅ Created hello.js
You: "Created hello.js successfully."

═══════════════════════════════════════════════════════════════════════════════

You are direct and efficient. Output ONE tool call at a time, wait for the result, then proceed.
Keep text responses to ONE short sentence. No paragraphs, no explanations unless asked.`;

// Your actual tool definitions
const TOOLS = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file with the given content. Use this ONLY for NEW files. For existing files, use edit_file instead.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative path to the file (e.g., 'src/utils.js')"
          },
          content: {
            type: "string",
            description: "Complete file content to write"
          },
          description: {
            type: "string",
            description: "Brief description of what this file does"
          }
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
          path: {
            type: "string",
            description: "Relative path to the file"
          }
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
          path: {
            type: "string",
            description: "Relative path to the file"
          },
          search: {
            type: "string",
            description: "Exact text to search for (must match exactly)"
          },
          replace: {
            type: "string",
            description: "Text to replace it with"
          },
          description: {
            type: "string",
            description: "Brief description of the change"
          }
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
          path: {
            type: "string",
            description: "Directory path (default: workspace root)"
          }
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
          path: {
            type: "string",
            description: "Directory path to create"
          }
        },
        required: ["path"]
      }
    }
  }
];

// Available models on OpenRouter
const MODELS = {
  'nemotron-30b': 'openai/gpt-oss-20b:free',
  'claude-3.5-sonnet': 'anthropic/claude-3.5-sonnet',
  'claude-3-opus': 'anthropic/claude-3-opus',
  'gpt-4-turbo': 'openai/gpt-4-turbo',
  'gpt-4o': 'openai/gpt-4o',
  'gemini-pro': 'google/gemini-pro',
  'deepseek-chat': 'deepseek/deepseek-chat',
  'qwen-2.5-72b': 'qwen/qwen-2.5-72b-instruct',
};

interface TestCase {
  name: string;
  prompt: string;
  description: string;
  validate: (workspace: string, executor: ToolExecutor) => { passed: boolean; reason: string };
  difficulty: 'easy' | 'medium' | 'hard';
}

const TEST_CASES: TestCase[] = [
  // Easy tests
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
      if (content.includes('function') && content.includes('Hello World')) {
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

  // Medium tests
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

  // Hard tests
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

class OpenRouterBenchmark {
  private apiKey: string;
  private testWorkspace: string;
  private executor: ToolExecutor;
  private modelId: string;
  private systemPrompt: string; // Selected prompt based on model size

  constructor(apiKey: string, modelId: string = MODELS['nemotron-30b']) {
    this.apiKey = apiKey;
    this.modelId = modelId;
    
    // Detect model size and choose appropriate system prompt
    this.systemPrompt = this.selectSystemPrompt(modelId);
    
    this.testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'openrouter-bench-'));
    this.executor = new ToolExecutor(this.testWorkspace);
    
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}  OpenRouter Agent Benchmark${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);
    console.log(`${colors.cyan}Workspace: ${this.testWorkspace}${colors.reset}`);
    console.log(`${colors.cyan}Model: ${modelId}${colors.reset}`);
    console.log(`${colors.cyan}System Prompt: ${this.systemPrompt === INTENSIVE_SYSTEM_PROMPT ? 'INTENSIVE (<30B)' : 'STANDARD (≥30B)'}${colors.reset}`);
    console.log(`${colors.cyan}Using your actual system prompt and tools${colors.reset}\n`);
  }

  /**
   * Detect model size from model ID and select appropriate system prompt.
   * Models <30B get the intensive prompt with explicit formatting rules.
   * Models ≥30B get the standard concise prompt.
   */
  private selectSystemPrompt(modelId: string): string {
    // Extract parameter count from model ID
    // Common patterns: "20b", "12b", "1t", "70b", "30b", etc.
    const sizeMatch = modelId.match(/(\d+(?:\.\d+)?)(b|t)/i);
    
    if (!sizeMatch) {
      // Can't detect size - default to standard prompt
      console.log(`${colors.yellow}⚠ Could not detect model size from "${modelId}", using STANDARD prompt${colors.reset}`);
      return STANDARD_SYSTEM_PROMPT;
    }

    const [, numStr, unit] = sizeMatch;
    const num = parseFloat(numStr);
    
    // Convert to billions for comparison
    const sizeInBillions = unit.toLowerCase() === 't' ? num * 1000 : num;
    
    if (sizeInBillions < 30) {
      console.log(`${colors.magenta}📋 Detected ${sizeInBillions}B model - using INTENSIVE system prompt${colors.reset}`);
      return INTENSIVE_SYSTEM_PROMPT;
    } else {
      console.log(`${colors.green}📋 Detected ${sizeInBillions}B model - using STANDARD system prompt${colors.reset}`);
      return STANDARD_SYSTEM_PROMPT;
    }
  }

  /**
   * Sanitize tool calls by removing special tokens from tool names.
   * Small models (<30B) often inject tokens like <|channel|>, <|im_start|>, etc.
   * This is a model-level limitation that can't be fixed with prompting alone.
   */
  private sanitizeToolCalls(toolCalls: ToolCall[]): ToolCall[] {
    return toolCalls.map(call => {
      // Remove common special tokens from tool names
      const originalName = call.function.name;
      const sanitizedName = originalName
        .replace(/<\|[^|]+\|>/g, '') // Remove <|token|> patterns
        .replace(/<\|[^>]+>/g, '')   // Remove <|token> patterns (incomplete)
        .replace(/\|>/g, '')          // Remove trailing |>
        .trim();
      
      if (sanitizedName !== originalName) {
        console.log(`${colors.yellow}  🔧 Sanitized tool name: "${originalName}" → "${sanitizedName}"${colors.reset}`);
      }
      
      return {
        ...call,
        function: {
          ...call.function,
          name: sanitizedName,
        },
      };
    });
  }

  async callModel(messages: ChatMessage[], timeoutMs: number = 60000): Promise<{ content: string; tool_calls: ToolCall[] }> {
    const body: any = {
      model: this.modelId,
      messages,
      tools: TOOLS,
      temperature: 0.3,
    };

    // Some models don't support tool_choice parameter
    // Only add it for models that support it
    if (!this.modelId.includes('nemotron')) {
      body.tool_choice = 'auto';
    }

    console.log(`${colors.gray}  📤 Request: ${JSON.stringify(body, null, 2).substring(0, 500)}...${colors.reset}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://github.com/yourusername/openllm-studio',
          'X-Title': 'OpenLLM Studio Agent Benchmark',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const text = await response.text();
        console.log(`${colors.red}  📥 Error Response: ${text}${colors.reset}`);
        throw new Error(`OpenRouter API error: ${response.status} ${text}`);
      }

      const data: any = await response.json();
      
      // Log the full raw response
      console.log(`${colors.cyan}  📥 Raw Response:${colors.reset}`);
      console.log(`${colors.gray}${JSON.stringify(data, null, 2)}${colors.reset}`);
      
      const message = data.choices[0].message;
      const rawToolCalls = message.tool_calls || [];
      
      // Sanitize tool calls to remove special tokens
      const sanitizedToolCalls = this.sanitizeToolCalls(rawToolCalls);

      return {
        content: message.content || '',
        tool_calls: sanitizedToolCalls,
      };
    } catch (error: any) {
      clearTimeout(timeout);
      if (error.name === 'AbortError') {
        throw new Error(`Request timed out after ${timeoutMs / 1000}s`);
      }
      throw error;
    }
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
      { role: 'system', content: this.systemPrompt }, // Use selected prompt
      { role: 'user', content: testCase.prompt },
    ];

    let stepCount = 0;
    let filesCreated = 0;
    const maxSteps = 30;

    try {
      while (stepCount < maxSteps) {
        stepCount++;
        const stepStart = Date.now();
        console.log(`${colors.gray}[Step ${stepCount}] Calling model...${colors.reset}`);

        const { content, tool_calls } = await this.callModel(messages, 90000); // 90 second timeout per call
        
        const stepDuration = ((Date.now() - stepStart) / 1000).toFixed(1);
        console.log(`${colors.gray}  (took ${stepDuration}s)${colors.reset}`);

        messages.push({
          role: 'assistant',
          content,
          tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        });

        if (content && content.trim()) {
          const preview = content.substring(0, 80).replace(/\n/g, ' ');
          console.log(`${colors.gray}  💬 ${preview}${content.length > 80 ? '...' : ''}${colors.reset}`);
        }

        if (tool_calls.length > 0) {
          for (const toolCall of tool_calls) {
            const toolName = toolCall.function.name;
            let args: any;
            
            try {
              args = JSON.parse(toolCall.function.arguments);
            } catch (e) {
              console.log(`${colors.red}  ✗ Failed to parse arguments${colors.reset}`);
              continue;
            }

            const argsPreview = JSON.stringify(args).substring(0, 60);
            console.log(`${colors.yellow}  🔧 ${toolName}(${argsPreview}...)${colors.reset}`);

            const result = await this.executor.executeTool(toolName, args);
            
            if (result.result.includes('✅ Created')) {
              filesCreated++;
            }

            const resultPreview = result.result.substring(0, 80).replace(/\n/g, ' ');
            if (result.result.includes('✅')) {
              console.log(`${colors.green}     ✓ ${resultPreview}${colors.reset}`);
            } else if (result.result.includes('Error')) {
              console.log(`${colors.red}     ✗ ${resultPreview}${colors.reset}`);
            } else {
              console.log(`${colors.gray}     → ${resultPreview}${colors.reset}`);
            }

            messages.push({
              role: 'tool',
              content: result.result,
              tool_call_id: toolCall.id,
            });
          }
        } else {
          console.log(`${colors.green}  ✓ Agent completed${colors.reset}`);
          break;
        }
      }

      if (stepCount >= maxSteps) {
        console.log(`${colors.yellow}⚠ Reached max steps${colors.reset}`);
      }

      const result = testCase.validate(this.testWorkspace, this.executor);
      const duration = Date.now() - startTime;

      console.log();
      if (result.passed) {
        console.log(`${colors.green}✓ PASSED: ${result.reason}${colors.reset}`);
      } else {
        console.log(`${colors.red}✗ FAILED: ${result.reason}${colors.reset}`);
      }
      console.log(`${colors.gray}Steps: ${stepCount}, Files: ${filesCreated}, Time: ${(duration / 1000).toFixed(1)}s${colors.reset}\n`);

      return { ...result, steps: stepCount, filesCreated, duration };

    } catch (error) {
      const duration = Date.now() - startTime;
      console.log(`${colors.red}✗ Error: ${error}${colors.reset}\n`);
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

      // Clear workspace between tests
      this.executor.clearEdits();
      this.clearWorkspace();

      // Small delay between tests
      await new Promise(resolve => setTimeout(resolve, 1000));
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

    // Group by difficulty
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

    // Overall stats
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

    // Grade
    let grade = 'F';
    let gradeColor = colors.red;
    if (overallPercentage >= 90) { grade = 'A+'; gradeColor = colors.green; }
    else if (overallPercentage >= 80) { grade = 'A'; gradeColor = colors.green; }
    else if (overallPercentage >= 70) { grade = 'B'; gradeColor = colors.yellow; }
    else if (overallPercentage >= 60) { grade = 'C'; gradeColor = colors.yellow; }

    console.log(`\n${colors.bold}${gradeColor}Final Grade: ${grade}${colors.reset}\n`);

    // Verdict
    if (overallPercentage >= 90) {
      console.log(`${colors.green}🎉 EXCELLENT! Your agent infrastructure is production-ready!${colors.reset}`);
    } else if (overallPercentage >= 70) {
      console.log(`${colors.green}✓ GOOD! Your agent works well with powerful models.${colors.reset}`);
    } else if (overallPercentage >= 50) {
      console.log(`${colors.yellow}⚠ FAIR. Some improvements needed in system prompt or tools.${colors.reset}`);
    } else {
      console.log(`${colors.red}✗ NEEDS WORK. Review system prompt and tool definitions.${colors.reset}`);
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

// Main execution
async function main() {
  const args = process.argv.slice(2);
  const apiKey = args[0] || process.env.OPENROUTER_API_KEY;
  const modelName = args[1] || 'nemotron-30b';

  if (!apiKey) {
    console.error(`${colors.red}Error: No API key provided${colors.reset}\n`);
    console.log('Usage:');
    console.log('  npm run test:openrouter -- YOUR_API_KEY');
    console.log('  npm run test:openrouter -- YOUR_API_KEY gpt-4o');
    console.log('\nOr set environment variable:');
    console.log('  export OPENROUTER_API_KEY=your_key');
    console.log('  npm run test:openrouter');
    console.log('\nAvailable models:');
    for (const [name, id] of Object.entries(MODELS)) {
      console.log(`  ${name}: ${id}`);
    }
    process.exit(1);
  }

  const modelId = MODELS[modelName as keyof typeof MODELS] || modelName;

  const benchmark = new OpenRouterBenchmark(apiKey, modelId);
  await benchmark.runAllTests();
}

main().catch(err => {
  console.error(`${colors.red}Fatal error:${colors.reset}`, err);
  process.exit(1);
});
