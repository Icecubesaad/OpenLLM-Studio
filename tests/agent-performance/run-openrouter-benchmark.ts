/**
 * Agent Benchmark Test
 *
 * Tests your agent infrastructure with powerful models via OpenRouter or Google AI Studio.
 * Supports OpenRouter (Claude, GPT-4, etc.) and Google Gemini API (Gemma 4 models).
 *
 * Setup:
 * 1. OpenRouter: Get API key from https://openrouter.ai/
 *    Set env: OPENROUTER_API_KEY=your_key
 *    Run: npm run test:openrouter -- YOUR_API_KEY
 *
 * 2. Google AI Studio (Gemma 4 — free tier, 1500 req/day):
 *    Get key from https://aistudio.google.com/app/apikey
 *    Run: npm run test:openrouter -- --gemma-31b YOUR_GOOGLE_KEY
 *    Run: npm run test:openrouter -- --gemma-26b YOUR_GOOGLE_KEY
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
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description: "Search for literal text across files in the workspace. This does NOT support regex - use simple literal text only. Returns matching lines with file paths and line numbers.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search pattern or keyword to find"
          },
          file_pattern: {
            type: "string",
            description: "Optional glob pattern to filter files (e.g., '*.js', 'src/*.ts')"
          }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command in the workspace directory. Use for running tests, installing packages, or other CLI operations.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "Shell command to execute (e.g., 'npm test', 'node index.js', 'ls -la')"
          }
        },
        required: ["command"]
      }
    }
  }
];

// Available models on OpenRouter
const MODELS = {
  'nemotron-30b': 'google/gemma-4-26b-a4b-it',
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
  difficulty: 'hard';
  setup?: (workspace: string) => void;
}

// ─── Pre-seeded file fixtures for edit/search/command tests ───
const FIXTURES: Record<string, string> = {
  'calculator.js': `// Simple calculator module
function add(a, b) {
  return a + b;
}

function subtract(a, b) {
  return a - b;
}

function multiply(a, b) {
  return a * b;
}

// TODO: add divide function

module.exports = { add, subtract, multiply };
`,

  'server.js': `const express = require('express');
const app = express();
const PORT = 3000;

// Middleware
app.use(express.json());

// Routes
app.get('/', (req, res) => {
  res.json({ message: 'Hello World' });
});

app.get('/users', (req, res) => {
  res.json([{ id: 1, name: 'Alice' }]);
});

// BUG: /posts route returns users instead of posts
app.get('/posts', (req, res) => {
  res.json([{ id: 1, name: 'Alice' }]);
});

app.listen(PORT, () => {
  console.log(\`Server running on port \${PORT}\`);
});
`,

  'auth.js': `// Authentication module
const users = {
  admin: { password: 'admin123', role: 'admin' }, // FIXME: hardcoded credentials
  guest: { password: 'guest', role: 'viewer' },
};

function authenticate(username, password) {
  const user = users[username];
  if (user && user.password === password) {
    return { success: true, role: user.role };
  }
  return { success: false, error: 'Invalid credentials' };
}

function checkPermission(role, action) {
  const permissions = {
    admin: ['read', 'write', 'delete'],
    viewer: ['read'],
  };
  return permissions[role]?.includes(action) || false;
}

module.exports = { authenticate, checkPermission };
`,

  'config.json': `{
  "name": "my-app",
  "version": "1.0.0",
  "debug": true,
  "database": {
    "host": "localhost",
    "port": 5432
  }
}
`,

  'todo-app.js': `// Todo application
let todos = [];
let nextId = 1;

function addTodo(text) {
  const todo = { id: nextId, text, completed: false };
  todos.push(todo);
  nextId++;
  return todo;
}

function toggleTodo(id) {
  const todo = todos.find(t => t.id === id);
  if (todo) {
    todo.completed = !todo.completed;
  }
  return todo;
}

function deleteTodo(id) {
  todos = todos.filter(t => t.id !== id);
}

function getTodos() {
  return todos;
}

// BUG: getActiveTodos returns all todos instead of only non-completed
function getActiveTodos() {
  return todos;
}

// TODO: add search/filter function

module.exports = { addTodo, toggleTodo, deleteTodo, getTodos, getActiveTodos };
`,

  'src/utils.js': `// Utility functions
export function debounce(fn, delay) {
  let timer;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

export function throttle(fn, limit) {
  let inThrottle;
  return function(...args) {
    if (!inThrottle) {
      fn.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
}

export function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// TODO: add memoize function
`,

  'src/api.js': `// API client
const BASE_URL = 'https://api.example.com';

export async function fetchData(endpoint) {
  const response = await fetch(BASE_URL + endpoint);
  return response.json();
}

export async function postData(endpoint, data) {
  const response = await fetch(BASE_URL + endpoint, {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return response.json();
}

// FIXME: no error handling on fetch calls
`,

  'package.json': `{
  "name": "test-project",
  "version": "1.0.0",
  "scripts": {
    "start": "node server.js",
    "test": "echo \\"no tests yet\\""
  }
}
`,
};

const TEST_CASES: TestCase[] = [
  // ─── Test 1: READ + SEARCH ───
  {
    name: 'Search & Read Bug Hunting',
    prompt: 'The workspace has multiple files with bugs. First use search_code with query "TODO" to find TODO comments, then use search_code with query "FIXME" to find FIXME comments. Then read each file to understand the bugs. Fix every bug you find: 1) calculator.js needs a divide function, 2) todo-app.js getActiveTodos returns all todos instead of active ones, 3) src/api.js has no error handling on fetch calls. After fixing, list the directory to confirm all files are present.',
    description: 'Search → Read → Edit: find bugs via search, read files, fix them all',
    difficulty: 'hard',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'calculator.js'), FIXTURES['calculator.js']);
      fs.writeFileSync(path.join(workspace, 'todo-app.js'), FIXTURES['todo-app.js']);
      fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'src', 'api.js'), FIXTURES['src/api.js']);
    },
    validate: (workspace) => {
      let fixes = 0;
      const details: string[] = [];
      // Check calculator.js: divide function added
      const calc = fs.readFileSync(path.join(workspace, 'calculator.js'), 'utf-8');
      if (calc.includes('divide') && !calc.includes('// TODO: add divide')) { fixes++; details.push('divide added'); }
      // Check todo-app.js: getActiveTodos fixed
      const todo = fs.readFileSync(path.join(workspace, 'todo-app.js'), 'utf-8');
      if ((todo.includes('.filter') || todo.includes('!t.completed') || todo.includes('completed === false')) && !todo.includes('BUG: getActiveTodos')) { fixes++; details.push('getActiveTodos fixed'); }
      // Check api.js: error handling added
      const api = fs.readFileSync(path.join(workspace, 'src', 'api.js'), 'utf-8');
      if ((api.includes('try') || api.includes('catch') || api.includes('.ok') || api.includes('throw')) && !api.includes('FIXME: no error handling')) { fixes++; details.push('error handling added'); }
      if (fixes >= 2) return { passed: true, reason: `Fixed ${fixes}/3: ${details.join(', ')}` };
      return { passed: false, reason: `Only fixed ${fixes}/3: ${details.join(', ') || 'none'}` };
    }
  },

  // ─── Test 2: EDIT (surgical precision) ───
  {
    name: 'Surgical Edit & Refactor',
    prompt: 'The workspace has server.js with a bug (the /posts route returns user data instead of posts) and auth.js with hardcoded passwords (FIXME comment). Fix both issues using edit_file. For auth.js, remove the hardcoded passwords and make authenticate accept a verifyCallback parameter. For server.js, fix the /posts route to return post data. Do NOT rewrite entire files — use edit_file to make precise changes.',
    description: 'Surgical edit: fix bugs and refactor without rewriting files',
    difficulty: 'hard',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'server.js'), FIXTURES['server.js']);
      fs.writeFileSync(path.join(workspace, 'auth.js'), FIXTURES['auth.js']);
    },
    validate: (workspace) => {
      let score = 0;
      const details: string[] = [];
      // Check server.js: /posts route fixed
      const server = fs.readFileSync(path.join(workspace, 'server.js'), 'utf-8');
      const postsRoute = server.match(/app\.get\('\/posts'[\s\S]*?\}\)\s*;?/);
      if (postsRoute) {
        const hasUserData = postsRoute[0].includes("name: 'Alice'");
        const hasPostData = postsRoute[0].includes('title') || postsRoute[0].includes('post') || postsRoute[0].includes('content');
        if (!hasUserData && hasPostData) { score++; details.push('/posts fixed'); }
        else if (!hasUserData) { score++; details.push('/posts cleaned'); }
      }
      // Check auth.js: hardcoded passwords removed + callback added
      const auth = fs.readFileSync(path.join(workspace, 'auth.js'), 'utf-8');
      const hasHardcodedPw = auth.includes("password: '") || auth.includes('password: "');
      const hasCallback = auth.includes('callback') || auth.includes('verify') || auth.includes('validate');
      if (!hasHardcodedPw) { score++; details.push('passwords removed'); }
      if (hasCallback) { score++; details.push('callback added'); }
      if (score >= 2) return { passed: true, reason: `${score}/3: ${details.join(', ')}` };
      return { passed: false, reason: `${score}/3: ${details.join(', ') || 'none'}` };
    }
  },

  // ─── Test 3: COMMAND EXECUTION ───
  {
    name: 'Debug & Verify with Commands',
    prompt: 'The file todo-app.js has a bug: getActiveTodos() returns ALL todos instead of only non-completed ones. Fix the bug using edit_file, then add a small self-test at the bottom of the file that calls addTodo, toggleTodo, and getActiveTodos, and prints the results with console.log. Finally, run the file with node using run_command to verify the fix works correctly.',
    description: 'Fix bug → add test code → run with node to verify',
    difficulty: 'hard',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'todo-app.js'), FIXTURES['todo-app.js']);
    },
    validate: (workspace) => {
      const content = fs.readFileSync(path.join(workspace, 'todo-app.js'), 'utf-8');
      // Bug must be fixed: getActiveTodos should filter
      const fixed = content.includes('.filter') && (content.includes('!t.completed') || content.includes('completed === false') || content.includes('completed == false'));
      // Should have test/verification code added
      const hasTest = content.includes('console.log') && (content.includes('addTodo') || content.includes('getActive'));
      if (fixed && hasTest) return { passed: true, reason: 'Bug fixed with verification test added' };
      if (fixed) return { passed: false, reason: 'Bug fixed but no verification test' };
      return { passed: false, reason: 'Bug not fixed: getActiveTodos still returns all todos' };
    }
  },
];

class OpenRouterBenchmark {
  private apiKey: string;
  private testWorkspace: string;
  private executor: ToolExecutor;
  private modelId: string;
  private systemPrompt: string; // Selected prompt based on model size
  private provider: 'openrouter' | 'google';
  private googleApiKey: string;

  constructor(apiKey: string, modelId: string = MODELS['nemotron-30b'], provider: 'openrouter' | 'google' = 'openrouter', googleApiKey: string = '') {
    this.apiKey = apiKey;
    this.modelId = modelId;
    this.provider = provider;
    this.googleApiKey = googleApiKey;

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

  /**
   * Parse tool calls from content text when models don't emit native tool_calls.
   * Small/reasoning models often output JSON as plain text inside content.
   */
  private parseToolCallsFromContent(content: string): ToolCall[] {
    if (!content || typeof content !== 'string') return [];

    // Strip markdown fences and backticks
    let clean = content
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/gi, '')
      .replace(/`+/g, '')
      .trim();

    const toolCalls: ToolCall[] = [];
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
   * Sanitize JSON arguments string from small models.
   * Handles: unescaped newlines, &quot; entities, unescaped quotes in content fields.
   */
  private sanitizeJsonArguments(argsStr: string): string {
    if (!argsStr) return '{}';
    
    // Try parsing as-is first
    try { JSON.parse(argsStr); return argsStr; } catch {}

    // Fix &quot; HTML entities (some models use these instead of proper escaping)
    let fixed = argsStr.replace(/&quot;/g, '\\"');
    try { JSON.parse(fixed); return fixed; } catch {}

    // Fix unescaped newlines inside JSON string values
    fixed = this.fixUnescapedChars(argsStr);
    try { JSON.parse(fixed); return fixed; } catch {}

    // Last resort: manually extract path and content for write_file calls
    // Small models often generate {"path":"x","content":"{...}"} with unescaped inner quotes
    const manualFix = this.manualExtractWriteFileArgs(argsStr);
    if (manualFix) {
      try { JSON.parse(manualFix); return manualFix; } catch {}
    }

    return argsStr;
  }

  /**
   * Fix unescaped newlines/tabs inside JSON string values.
   */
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

  /**
   * Manually extract path and content from write_file arguments when JSON.parse fails.
   * Handles models that put unescaped JSON inside the content field.
   * e.g. {"path":"pkg.json","content":"{"name":"app"}"} ← inner quotes unescaped
   */
  private manualExtractWriteFileArgs(argsStr: string): string | null {
    // Must be a write_file call with a content field
    if (!argsStr.includes('"content"')) return null;

    // Extract path (always a simple string, regex works)
    const pathMatch = argsStr.match(/"path"\s*:\s*"([^"]+)"/);
    if (!pathMatch) return null;
    const filePath = pathMatch[1];

    // Find the start of content value
    const contentKeyIdx = argsStr.indexOf('"content"');
    const colonIdx = argsStr.indexOf(':', contentKeyIdx);
    const quoteStartIdx = argsStr.indexOf('"', colonIdx);
    if (quoteStartIdx === -1) return null;

    // Find the end of content value
    // Check if there's a "description" field after content
    const descIdx = argsStr.indexOf('"description"', quoteStartIdx + 1);
    let contentEndIdx = -1;

    if (descIdx !== -1) {
      // Content ends before description — walk backwards from descIdx to find closing quote
      // Look for the pattern ",  before "description"
      for (let i = descIdx - 1; i > quoteStartIdx; i--) {
        if (argsStr[i] === '"') { contentEndIdx = i; break; }
      }
    }

    if (contentEndIdx === -1) {
      // No description — content goes to the end of the outer object
      // Find the last "} in the string
      for (let i = argsStr.length - 1; i > quoteStartIdx; i--) {
        if (argsStr[i] === '"' && (i + 2 >= argsStr.length || argsStr[i + 1] === '}')) {
          contentEndIdx = i;
          break;
        }
      }
    }

    if (contentEndIdx === -1) return null;

    // Extract raw content — this IS the intended file content (may have unescaped quotes)
    const rawContent = argsStr.substring(quoteStartIdx + 1, contentEndIdx);

    // Unescape any existing escape sequences so we get the actual intended content
    const actualContent = rawContent
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\r/g, '\r')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');

    // Rebuild as proper JSON — JSON.stringify will escape everything correctly
    return JSON.stringify({ path: filePath, content: actualContent });
  }

  async callModel(messages: ChatMessage[], timeoutMs: number = 60000, retryCount: number = 0): Promise<{ content: string; tool_calls: ToolCall[] }> {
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
        // Retry on rate limit (429) with exponential backoff
        if (response.status === 429 && retryCount < 3) {
          const delay = Math.pow(2, retryCount) * 5000; // 5s, 10s, 20s
          console.log(`${colors.yellow}  ⏳ Rate limited, retrying in ${delay / 1000}s... (attempt ${retryCount + 1}/3)${colors.reset}`);
          await new Promise(resolve => setTimeout(resolve, delay));
          return this.callModel(messages, timeoutMs, retryCount + 1);
        }
        console.log(`${colors.red}  📥 Error Response: ${text}${colors.reset}`);
        throw new Error(`OpenRouter API error: ${response.status} ${text}`);
      }

      const data: any = await response.json();

      // Log the full raw response
      console.log(`${colors.cyan}  📥 Raw Response:${colors.reset}`);
      console.log(`${colors.gray}${JSON.stringify(data, null, 2)}${colors.reset}`);

      const message = data.choices[0].message;
      const rawToolCalls = message.tool_calls || [];
      let sanitizedToolCalls = this.sanitizeToolCalls(rawToolCalls);

      // Fallback: reasoning/small models sometimes put tool calls in content instead of tool_calls
      if (sanitizedToolCalls.length === 0 && message.content) {
        const parsed = this.parseToolCallsFromContent(message.content);
        if (parsed.length > 0) {
          console.log(`${colors.yellow}  🔧 Extracted ${parsed.length} tool call(s) from content text${colors.reset}`);
          sanitizedToolCalls = parsed;
        }
      }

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

  /**
   * Call Google Gemini API (AI Studio) for Gemma models.
   * Uses native generateContent endpoint with functionDeclarations.
   */
  async callGoogleModel(messages: ChatMessage[], timeoutMs: number = 120000): Promise<{ content: string; tool_calls: ToolCall[] }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    // Convert messages to Google format
    const systemMsg = messages.find(m => m.role === 'system');
    const chatMessages = messages.filter(m => m.role !== 'system');

    const contents = chatMessages.map(m => {
      if (m.role === 'assistant') {
        return { role: 'model' as const, parts: [{ text: m.content || '' }] };
      }
      if (m.role === 'tool') {
        return { role: 'user' as const, parts: [{ functionResponse: { name: 'tool', response: { result: m.content } } }] };
      }
      return { role: 'user' as const, parts: [{ text: m.content || '' }] };
    });

    // Convert TOOLS to Google functionDeclarations
    const googleTools = TOOLS.map((tool: any) => ({
      functionDeclarations: [{
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
      }],
    }));

    const body: any = {
      contents,
      tools: googleTools,
      generationConfig: { temperature: 0.3 },
      toolConfig: {
        functionCallingConfig: {
          mode: 'ANY', // Force model to always predict a function call
        },
      },
    };
    if (systemMsg) {
      body.systemInstruction = { parts: [{ text: systemMsg.content }] };
    }

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${this.modelId}:generateContent?key=${this.googleApiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        }
      );

      clearTimeout(timeout);

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Google API error: ${response.status} ${text}`);
      }

      const data: any = await response.json();
      console.log(`${colors.cyan}  📥 Raw Google Response:${colors.reset}`);
      console.log(`${colors.gray}${JSON.stringify(data, null, 2)}${colors.reset}`);

      const candidate = data.candidates?.[0];
      const parts = candidate?.content?.parts || [];

      let content = '';
      const toolCalls: ToolCall[] = [];

      for (const part of parts) {
        if (part.text) {
          content += part.text;
        }
        if (part.functionCall) {
          toolCalls.push({
            id: `google-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            type: 'function',
            function: {
              name: part.functionCall.name,
              arguments: JSON.stringify(part.functionCall.args || {}),
            },
          });
        }
      }

      // Fallback: extract tool calls from text if native ones missing
      if (toolCalls.length === 0 && content) {
        const parsed = this.parseToolCallsFromContent(content);
        if (parsed.length > 0) {
          console.log(`${colors.yellow}  🔧 Extracted ${parsed.length} tool call(s) from content text${colors.reset}`);
          return { content, tool_calls: parsed };
        }
      }

      // Safety net: if Google API returns text-only (shouldn't happen with mode:ANY), re-prompt once
      if (toolCalls.length === 0 && !content.includes('✓ Agent completed')) {
        console.log(`${colors.yellow}  ⚠ Model returned text without tool call — re-prompting${colors.reset}`);
        const rePromptMsg: ChatMessage = { role: 'user', content: 'You MUST call a tool to continue. Do not output text without a tool call.' };
        return this.callGoogleModel([...messages, { role: 'assistant', content }, rePromptMsg], timeoutMs);
      }

      return { content, tool_calls: toolCalls };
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

    // Seed workspace with fixture files if test has a setup function
    if (testCase.setup) {
      testCase.setup(this.testWorkspace);
    }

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
        console.log(`${colors.gray}[Step ${stepCount}] Calling model...${colors.reset}`);

        const stepStart = Date.now();
        const { content, tool_calls } = this.provider === 'google'
          ? await this.callGoogleModel(messages)
          : await this.callModel(messages, 90000); // 90 second timeout per call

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
          // Track tool calls for anti-loop detection
          const toolCallFingerprints: string[] = [];
          for (const toolCall of tool_calls) {
            const toolName = toolCall.function.name;
            let args: any;
            
            try {
              args = JSON.parse(this.sanitizeJsonArguments(toolCall.function.arguments));
            } catch (e) {
              console.log(`${colors.red}  ✗ Failed to parse arguments: ${toolCall.function.arguments.substring(0, 60)}${colors.reset}`);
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

            // Build fingerprint for loop detection (tool name + key args like path/search)
            const fingerprint = `${toolName}:${args.path || ''}:${(args.search || '').substring(0, 40)}`;
            toolCallFingerprints.push(fingerprint);
          }

          // ANTI-LOOP GUARD: Detect repeated identical failed tool calls
          if (stepCount >= 4) {
            const recentToolMessages = messages.filter(m => m.role === 'tool').slice(-8);
            const recentFingerprints: string[] = [];
            // Extract fingerprints from recent assistant messages with tool calls
            for (let i = messages.length - 1; i >= 0 && recentFingerprints.length < 4; i--) {
              const m = messages[i];
              if (m.role === 'assistant' && m.tool_calls) {
                for (const tc of m.tool_calls) {
                  try {
                    const a = JSON.parse(this.sanitizeJsonArguments(tc.function.arguments));
                    recentFingerprints.unshift(`${tc.function.name}:${a.path || ''}:${(a.search || '').substring(0, 40)}`);
                  } catch { /* skip */ }
                }
              }
            }
            // Check if last 3 identical fingerprints all resulted in errors
            if (recentFingerprints.length >= 3) {
              const last3 = recentFingerprints.slice(-3);
              const allSame = last3.every(f => f === last3[0]);
              const last3Results = recentToolMessages.slice(-3);
              const allFailed = last3Results.every(r => r.content.includes('Error'));
              if (allSame && allFailed) {
                console.log(`${colors.yellow}  ⚠ Anti-loop guard: same failed tool call repeated 3x — breaking loop${colors.reset}`);
                break;
              }
            }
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

    // All tests are 'hard' difficulty — just list them
    const byDifficulty = {
      hard: results,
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

    // Grade (adjusted for harder test suite: medium/hard/elite)
    let grade = 'F';
    let gradeColor = colors.red;
    if (overallPercentage >= 85) { grade = 'A+'; gradeColor = colors.green; }
    else if (overallPercentage >= 70) { grade = 'A'; gradeColor = colors.green; }
    else if (overallPercentage >= 55) { grade = 'B'; gradeColor = colors.yellow; }
    else if (overallPercentage >= 40) { grade = 'C'; gradeColor = colors.yellow; }
    else if (overallPercentage >= 25) { grade = 'D'; gradeColor = colors.magenta; }

    console.log(`\n${colors.bold}${gradeColor}Final Grade: ${grade}${colors.reset}\n`);

    // Verdict
    if (overallPercentage >= 85) {
      console.log(`${colors.green}🎉 ELITE! Model can search, edit, debug, and execute commands at production level.${colors.reset}`);
    } else if (overallPercentage >= 55) {
      console.log(`${colors.green}✓ SOLID! Model handles edit and search tasks reliably.${colors.reset}`);
    } else if (overallPercentage >= 25) {
      console.log(`${colors.yellow}⚠ DEVELOPING. Model can do basic edits but struggles with multi-step tasks.${colors.reset}`);
    } else {
      console.log(`${colors.red}✗ NOT READY. Model cannot reliably edit, search, or execute commands.${colors.reset}`);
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

  // Check for Google Gemma flags
  const gemma31bFlag = args.includes('--gemma-31b');
  const gemma26bFlag = args.includes('--gemma-26b');

  let apiKey: string | undefined;
  let modelName = 'nemotron-30b';
  let provider: 'openrouter' | 'google' = 'openrouter';
  let googleApiKey = '';
  let modelId = '';

  if (gemma31bFlag || gemma26bFlag) {
    // Google AI Studio mode
    provider = 'google';
    const flagIndex = args.findIndex(a => a === '--gemma-31b' || a === '--gemma-26b');
    googleApiKey = args[flagIndex + 1] || '';
    if (!googleApiKey) {
      console.error(`${colors.red}Error: No Google API key provided after ${args[flagIndex]}${colors.reset}\n`);
      console.log('Usage:');
      console.log('  npm run test:openrouter -- --gemma-31b YOUR_GOOGLE_KEY');
      console.log('  npm run test:openrouter -- --gemma-26b YOUR_GOOGLE_KEY');
      process.exit(1);
    }
    modelId = gemma31bFlag ? 'gemma-4-31b-it' : 'gemma-4-26b-a4b-it';
    apiKey = googleApiKey; // reuse field
  } else {
    // OpenRouter mode
    apiKey = args[0] || process.env.OPENROUTER_API_KEY;
    modelName = args[1] || 'nemotron-30b';
    if (!apiKey) {
      console.error(`${colors.red}Error: No API key provided${colors.reset}\n`);
      console.log('Usage:');
      console.log('  OpenRouter:  npm run test:openrouter -- YOUR_API_KEY');
      console.log('  Google:      npm run test:openrouter -- --gemma-31b YOUR_GOOGLE_KEY');
      console.log('  Google:      npm run test:openrouter -- --gemma-26b YOUR_GOOGLE_KEY');
      console.log('\nOr set environment variable:');
      console.log('  export OPENROUTER_API_KEY=your_key');
      console.log('\nAvailable OpenRouter models:');
      for (const [name, id] of Object.entries(MODELS)) {
        console.log(`  ${name}: ${id}`);
      }
      process.exit(1);
    }
    modelId = MODELS[modelName as keyof typeof MODELS] || modelName;
  }

  const benchmark = new OpenRouterBenchmark(apiKey, modelId, provider, googleApiKey);
  await benchmark.runAllTests();
}

main().catch(err => {
  console.error(`${colors.red}Fatal error:${colors.reset}`, err);
  process.exit(1);
});
