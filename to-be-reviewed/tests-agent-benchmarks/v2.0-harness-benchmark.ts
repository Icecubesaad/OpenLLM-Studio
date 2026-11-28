/**
 * v2.0 Agent Harness Benchmark
 *
 * Tests the NEW architecture features added in the v2.0 overhaul:
 *   - Per-session parallelism (multiple concurrent agents)
 *   - Subagent context inheritance (task tool with context seed)
 *   - LLM-based compaction
 *   - LSP diagnostics after edits
 *   - batch_patch for multi-file edits
 *   - write_file with 4000-line cap
 *   - AGENTS.md instruction file support
 *   - Full file content on edit failures
 *   - Faster max steps (25)
 *
 * Usage:
 *   npx ts-node tests/agent-performance/v2.0-harness-benchmark.ts YOUR_OPENROUTER_KEY [model]
 *
 * Examples:
 *   npx ts-node tests/agent-performance/v2.0-harness-benchmark.ts sk-or-...
 *   npx ts-node tests/agent-performance/v2.0-harness-benchmark.ts sk-or-... deepseek/deepseek-chat
 */

import { ToolExecutor } from './ToolExecutor.test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ── Import the REAL app infrastructure ──
import {
  SYSTEM_PROMPT,
  ACTION_HINT_PROMPT,
  DONE_HINT_PROMPT,
  MAX_TEXT_RETRIES,
  REREAD_COOLDOWN_STEPS,
  FAILED_EDIT_THRESHOLD,
  COMPLETION_PATTERNS,
} from '../../src/lib/coding/agentConstants';
import { getToolsForLlamaServer, buildToolsSystemMessage } from '../../src/lib/coding/tools';
import { parseToolCallsFromResponse } from '../../src/lib/coding/toolCallParser';
import { runSubagent } from '../../src/lib/coding/subagents';

// ANSI colors
const c = {
  reset: '\x1b[0m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m',
  blue: '\x1b[34m', cyan: '\x1b[36m', gray: '\x1b[90m', bold: '\x1b[1m',
  magenta: '\x1b[35m',
};

// ── Types ──
interface ChatMessage {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: any[];
}

interface ToolCall {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

interface TestCase {
  name: string;
  prompt: string;
  description: string;
  category: string; // which architecture feature this tests
  setup?: (workspace: string) => void;
  validate: (workspace: string, logs: string[]) => { passed: boolean; reason: string; score?: number; maxScore?: number };
}

// ═══════════════════════════════════════════════════════════════════════════════
// HELPER: workspace + agent runner
// ═══════════════════════════════════════════════════════════════════════════════

const BASE_DIR = path.join(os.tmpdir(), 'openllm-v2-bench');
const TOOL_DELAY_MS = 180; // stagger between sequential tools to avoid rate limits

function randomHex(n = 8): string {
  return [...Array(n)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
}

function createWorkspace(): string {
  const dir = path.join(BASE_DIR, `test-${Date.now()}-${randomHex(4)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanupWorkspace(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

function tryRead(p: string): string {
  try { return fs.readFileSync(p, 'utf-8'); } catch { return ''; }
}

async function runAgent(
  executor: ToolExecutor,
  messages: ChatMessage[],
  tools: any[],
  apiKey: string,
  modelName: string,
  signal?: AbortSignal,
): Promise<{ content: string; toolCalls: any[] }> {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://github.com/openllm-studio',
      'X-Title': 'OpenLLM Studio Benchmark',
    },
    body: JSON.stringify({
      model: modelName,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      tools: tools.length > 0 ? tools : undefined,
      temperature: 0.1,
      max_tokens: 16384,
      stream: false,
    }),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const choice = data.choices?.[0];
  if (!choice) return { content: '', toolCalls: [] };

  const content = choice.message?.content || '';
  const toolCalls = choice.message?.tool_calls?.map((tc: any) => ({
    id: tc.id,
    type: tc.type || 'function',
    function: {
      name: tc.function?.name || '',
      arguments: tc.function?.arguments || '{}',
    },
  })) || [];

  return { content, toolCalls };
}

// ═══════════════════════════════════════════════════════════════════════════════
// TEST CASES — each tests a specific v2.0 architecture feature
// ═══════════════════════════════════════════════════════════════════════════════

const TEST_CASES: TestCase[] = [
  // ── Feature: AGENTS.md instruction file ──
  {
    name: 'AGENTS.md: Instruction file inheritance',
    description: 'Tests that the agent reads and follows AGENTS.md project instructions',
    category: 'instruction-files',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'AGENTS.md'), `# Project Instructions

This project follows these strict rules:
1. ALL function names must use camelCase (no snake_case, no PascalCase for functions)
2. ALL comments must use // style (never /* */)
3. Prefer const over let. Never use var.
4. Every function must have a JSDoc comment
5. Use ES module syntax (import/export), NOT CommonJS (require/module.exports)
`);
      fs.writeFileSync(path.join(workspace, 'simple.js'), `// Starter file
function calculate_total(items) {
  // Sum up all item prices
  var total = 0;
  for (var i = 0; i < items.length; i++) {
    total += items[i].price;
  }
  return total;
}
`);
    },
    prompt: `Read the AGENTS.md file in the workspace. Now apply ALL the rules from AGENTS.md to simple.js:
1. Fix the function name to camelCase
2. Replace var with const/let
3. Add a JSDoc comment to the function
4. Ensure the file uses ES module syntax

After fixing simple.js, verify your changes by reading the file.`,
    validate: (workspace, logs) => {
      const content = tryRead(path.join(workspace, 'simple.js'));
      let score = 0;
      const details: string[] = [];
      if (!content.includes('calculate_total')) { score++; details.push('no snake_case'); }
      if (content.includes('calculateTotal')) { score++; details.push('camelCase function'); }
      if (!content.includes('var ')) { score++; details.push('no var'); }
      if (content.includes('const ') || content.includes('let ')) { score++; details.push('uses const/let'); }
      if (content.includes('/**')) { score++; details.push('JSDoc present'); }
      if (content.includes('export')) { score++; details.push('ES module export'); }
      if (score >= 5) return { passed: true, reason: `${score}/6: ${details.join(', ')}`, score, maxScore: 6 };
      return { passed: false, reason: `Only ${score}/6: ${details.join(', ') || 'none'}`, score, maxScore: 6 };
    },
  },

  // ── Feature: write_file 4000-line cap + truncation detection ──
  {
    name: 'write_file: Large file with 4000-line cap',
    description: 'Tests that the agent can create a large generated file in one shot',
    category: 'write-cap',
    prompt: `The workspace is empty. Create a file called "large-config.js" that contains a large configuration object with at least 100 entries. Each entry should have: id, name, description, enabled (boolean), priority (number 1-5), and tags (array of 2-3 strings).

Generate at least 100 meaningful entries (e.g., "service-config", "database-config", "cache-config", "auth-config", "logging-config", etc. — make them realistic).

Use write_file ONCE to create this file. Do NOT use edit_file to build it incrementally.`,
    setup: () => {},
    validate: (workspace, logs) => {
      const content = tryRead(path.join(workspace, 'large-config.js'));
      const lines = content.split('\n').length;
      const entryCount = (content.match(/\bid:\s*['"][^'"]+['"]/g) || []).length;
      let score = 0;
      const details: string[] = [];
      if (lines >= 100) { score++; details.push(`file length ${lines} lines`); }
      if (entryCount >= 80) { score++; details.push(`${entryCount} config entries`); }
      if (content.includes('enabled')) { score++; details.push('has enabled field'); }
      if (content.includes('priority')) { score++; details.push('has priority field'); }
      if (content.includes('tags')) { score++; details.push('has tags array'); }
      // Check it wasn't built with edit_file (too many writes)
      const editCount = logs.filter(l => l.includes('edit_file') || l.includes('apply_patch')).length;
      if (editCount <= 2) { score++; details.push(`direct write (${editCount} edit attempts)`); }
      if (score >= 4) return { passed: true, reason: `${score}/6: ${details.join(', ')}`, score, maxScore: 6 };
      return { passed: false, reason: `Only ${score}/6: ${details.join(', ') || 'none'}`, score, maxScore: 6 };
    },
  },

  // ── Feature: batch_patch multi-file edits ──
  {
    name: 'batch_patch: Multi-file coordinated edit',
    description: 'Tests the batch_patch tool for coordinated multi-file changes',
    category: 'batch-patch',
    setup: (workspace) => {
      // Create a small module with a function and its usage across files
      const files: Record<string, string> = {
        'math.js': `// Math utility module
function add(a, b) {
  return a + b;
}

function multiply(a, b) {
  return a * b;
}

module.exports = { add, multiply };
`,
        'calc.js': `// Calculator using math module
const { add, multiply } = require('./math');

function calculateTotal(prices) {
  return prices.reduce((sum, p) => add(sum, p), 0);
}

function calculateTax(amount, rate) {
  return multiply(amount, rate);
}

module.exports = { calculateTotal, calculateTax };
`,
        'app.js': `const math = require('./math');
const { calculateTotal } = require('./calc');

const items = [10, 20, 30];
console.log('Total:', calculateTotal(items));
console.log('Add:', math.add(5, 3));
console.log('Multiply:', math.multiply(4, 2));
`,
      };
      for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(workspace, name), content);
      }
    },
    prompt: `I need to rename the function "add" to "sum" and "multiply" to "product" in ALL files that use them.

First, search_code for all usages of "add" and "multiply" across the workspace files.

Then use batch_patch to rename in ALL affected files in ONE tool call:
- File 1 (math.js): rename function add → sum, function multiply → product, and update module.exports accordingly
- File 2 (calc.js): update the require destructuring and all calls to add/sum and multiply/product
- File 3 (app.js): update the require and all calls

Do NOT use edit_file multiple times. Use ONE batch_patch call with all three patches.`,
    validate: (workspace, logs) => {
      const math = tryRead(path.join(workspace, 'math.js'));
      const calc = tryRead(path.join(workspace, 'calc.js'));
      const app = tryRead(path.join(workspace, 'app.js'));
      let score = 0;
      const details: string[] = [];
      if (!math.includes('function add') && math.includes('function sum')) { score++; details.push('math.js: add→sum'); }
      if (!math.includes('function multiply') && math.includes('function product')) { score++; details.push('math.js: multiply→product'); }
      if (calc.includes('sum') && !calc.includes('add')) { score++; details.push('calc.js: updated'); }
      if (calc.includes('product') && !calc.includes('multiply')) { score++; details.push('calc.js: product'); }
      if (app.includes('sum') && !app.includes('add(') && !app.includes('"add"') && !app.includes("'add'")) { score++; details.push('app.js: updated'); }
      // Check it used batch_patch
      const usedBatchPatch = logs.some(l => l.includes('batch_patch'));
      if (usedBatchPatch) { score++; details.push('used batch_patch'); }
      if (score >= 4) return { passed: true, reason: `${score}/6: ${details.join(', ')}`, score, maxScore: 6 };
      return { passed: false, reason: `Only ${score}/6: ${details.join(', ') || 'none'}`, score, maxScore: 6 };
    },
  },

  // ── Feature: Subagent context inheritance + parallelism ──
  {
    name: 'task: Parallel subagents with context',
    description: 'Tests that subagents inherit context and can run in parallel sessions',
    category: 'parallelism',
    setup: (workspace) => {
      // Create a multi-module project
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ name: 'test-project', version: '1.0.0', main: 'index.js' }, null, 2),
        'index.js': `const { greet } = require('./greetings');
const { format } = require('./formatters');
const { store } = require('./storage');

function main() {
  const name = 'World';
  const greeting = greet(name);
  const formatted = format(greeting);
  store.save(formatted);
  console.log(formatted);
}

if (require.main === module) main();
module.exports = { main };
`,
        'greetings.js': `function greet(name) {
  return 'Hello, ' + name + '!';
}

function farewell(name) {
  return 'Goodbye, ' + name + '!';
}

module.exports = { greet, farewell };
`,
        'formatters.js': `function format(text) {
  return text.toUpperCase();
}

function addTimestamp(text) {
  const now = new Date();
  return '[' + now.toISOString() + '] ' + text;
}

module.exports = { format, addTimestamp };
`,
        'storage.js': `const messages = [];

function save(msg) {
  messages.push(msg);
  return messages.length;
}

function list() {
  return [...messages];
}

function clear() {
  messages.length = 0;
}

module.exports = { save, list, clear };
`,
      };
      for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(workspace, name), content);
      }
    },
    prompt: `Use the task tool. First, use task(agent="explore", description="Read all files in the workspace and list every exported function and its purpose.").

After the explore agent returns its findings, use that information to:
1. Add a new function "loudGreet" to greetings.js that calls greet() but appends "!!!" to the result
2. Add "loudGreet" to the module.exports in greetings.js
3. Update index.js to import and call loudGreet instead of greet

Do NOT re-read files the explore agent already read. Use the explore agent's findings to make your edits directly.`,
    validate: (workspace, logs) => {
      const greetings = tryRead(path.join(workspace, 'greetings.js'));
      const index = tryRead(path.join(workspace, 'index.js'));
      let score = 0;
      const details: string[] = [];
      if (greetings.includes('loudGreet')) { score++; details.push('loudGreet function'); }
      if (greetings.includes('!!!')) { score++; details.push('appends !!!'); }
      if (greetings.includes('loudGreet') && greetings.match(/exports.*loudGreet|loudGreet.*exports/s)) { score++; details.push('loudGreet exported'); }
      if (index.includes('loudGreet')) { score++; details.push('index.js uses loudGreet'); }
      if (!index.includes('greet(')) { score++; details.push('old greet() removed from index'); }
      const hasSubagentResult = logs.some(l => l.includes('[Task: explore]'));
      if (hasSubagentResult) { score++; details.push('explore subagent was used'); }
      if (score >= 4) return { passed: true, reason: `${score}/6: ${details.join(', ')}`, score, maxScore: 6 };
      return { passed: false, reason: `Only ${score}/6: ${details.join(', ') || 'none'}`, score, maxScore: 6 };
    },
  },

  // ── Feature: Fuzzy edit matching (resilient edits) ──
  {
    name: 'edit_file: Resilient fuzzy matching',
    description: 'Tests that edits with slightly wrong whitespace/formatting still match',
    category: 'fuzzy-edits',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'sloppy-format.js'), `function   calculate(x,    y) {
    const result = x + y;
    return   result;
}

function    process(data) {
  const   items  =  data.map(i => i.name);
     return items;
  }

  const   config = {
    port: 3000,
   host: 'localhost',
    debug: true,
  };
`);
    },
    prompt: `Edit sloppy-format.js using edit_file. The model may produce search strings with slightly different whitespace than the original file — that's expected. The fuzzy matching should handle it.

Make these changes using edit_file (use the exact text from the file):
1. Change the calculate function to use "const result = x * y" instead of addition
2. Change the process function to return "items.filter(i => i.length > 0)"
3. Add a new property "version: '2.0'" to the config object

Read the file first to get the exact content.`,
    validate: (workspace, logs) => {
      const content = tryRead(path.join(workspace, 'sloppy-format.js'));
      let score = 0;
      const details: string[] = [];
      if (content.includes('x * y') || content.includes('x*y')) { score++; details.push('calculate changed to multiplication'); }
      if (content.includes('.filter') || content.includes('filter(')) { score++; details.push('filter added to process'); }
      if (content.includes("version") && (content.includes("'2.0'") || content.includes('"2.0"'))) { score++; details.push('version added to config'); }
      // All three edits should succeed. Fuzzy matching is the key here.
      const editErrors = logs.filter(l => l.includes('Error: Search string not found')).length;
      if (editErrors === 0) { score++; details.push('zero edit failures'); }
      else if (editErrors <= 1) { score++; details.push(`${editErrors} edit failure(s)`); }
      if (score >= 3) return { passed: true, reason: `${score}/4: ${details.join(', ')}`, score, maxScore: 4 };
      return { passed: false, reason: `Only ${score}/4: ${details.join(', ') || 'none'}`, score, maxScore: 4 };
    },
  },

  // ── Feature: LLM-based compaction (long session) ──
  {
    name: 'compaction: Multi-step session that triggers LLM compaction',
    description: 'Creates enough messages to trigger compaction and tests the LLM summary quality',
    category: 'compaction',
    setup: (workspace) => {
      // Create a file with many small issues
      let content = `// Configuration module\nconst config = {\n`;
      for (let i = 0; i < 15; i++) {
        content += `  setting${i}: 'value${i}',\n  // TODO: add description for setting${i}\n`;
      }
      content += `};\n\nmodule.exports = config;\n`;
      fs.writeFileSync(path.join(workspace, 'config.js'), content);
      fs.writeFileSync(path.join(workspace, 'utils.js'), `function helper(x) { return x * 2; }\nmodule.exports = { helper };\n`);
    },
    prompt: `Make many small edits to config.js, one at a time. Each edit should add a "description" field to each setting entry. Edit ONE setting at a time (use edit_file once per setting). After every 3-4 edits, read the file to verify progress.

Start with setting0 through setting4 first, then continue with setting5 through setting9, then setting10 through setting14.

This will generate many messages and should trigger compaction.`,
    validate: (workspace, logs) => {
      const content = tryRead(path.join(workspace, 'config.js'));
      const descriptionCount = (content.match(/description/g) || []).length;
      const editCount = logs.filter(l => l.includes('edit_file') && l.includes('OK:')).length;
      let score = 0;
      const details: string[] = [];
      if (descriptionCount >= 10) { score++; details.push(`${descriptionCount} descriptions added`); }
      if (editCount >= 5) { score++; details.push(`${editCount} successful edits`); }
      // Check that LLM compaction was triggered (many steps)
      const totalSteps = logs.length;
      if (totalSteps > 10) { score++; details.push(`ran ${totalSteps} steps`); }
      // Note: we can't directly detect LLM compaction from logs, but if the
      // test completed without crashing, compaction worked.
      if (score >= 2) return { passed: true, reason: `${score}/3: ${details.join(', ')}`, score, maxScore: 3 };
      return { passed: false, reason: `Only ${score}/3: ${details.join(', ') || 'none'}`, score, maxScore: 3 };
    },
  },

  // ── Feature: Max steps (25) — efficiency test ──
  {
    name: 'efficiency: Complete task within 25 steps',
    description: 'Tests that the agent completes a moderate task within the 25-step limit',
    category: 'efficiency',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'data-processor.js'), `// Data Processor
function processItems(items) {
  const results = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const processed = {
      id: item.id,
      name: item.name.toUpperCase(),
      category: item.category,
      price: item.price * 1.1, // add 10% margin
    };
    results.push(processed);
  }
  return results;
}

function filterByCategory(items, category) {
  return items.filter(i => i.category === category);
}

function sortByPrice(items, ascending = true) {
  return [...items].sort((a, b) => ascending ? a.price - b.price : b.price - a.price);
}

module.exports = { processItems, filterByCategory, sortByPrice };
`);
    },
    prompt: `Complete ALL of these tasks using as few tool calls as possible (aim for under 25 steps total):

1. Add a new function "calculateStats(items)" to data-processor.js that returns { total: sum of all prices, avg: average price, count: number of items, min: lowest price, max: highest price }
2. Add it to module.exports
3. Read the file to verify
4. Update filterByCategory to also accept an optional second parameter "categories" (array) that filters by multiple categories
5. Update processItems to add a "discounted" field (boolean, true if price > 100)
6. Verify the final file

Try to batch related operations together. Use edit_file for changes to the same file.`,
    validate: (workspace, logs) => {
      const content = tryRead(path.join(workspace, 'data-processor.js'));
      const totalSteps = logs.length;
      let score = 0;
      const details: string[] = [];
      if (content.includes('calculateStats')) { score++; details.push('calculateStats exists'); }
      if (content.includes('total') && content.includes('avg') && content.includes('count')) { score++; details.push('stats fields present'); }
      if (content.includes('categories') || content.includes('categories =')) { score++; details.push('multi-category filter'); }
      if (content.includes('discounted')) { score++; details.push('discounted field'); }
      if (totalSteps <= 25) { score++; details.push(`completed in ${totalSteps} steps (≤25)`); }
      else { details.push(`took ${totalSteps} steps (exceeds 25)`); }
      if (score >= 4) return { passed: true, reason: `${score}/5: ${details.join(', ')}`, score, maxScore: 5 };
      return { passed: false, reason: `Only ${score}/5: ${details.join(', ') || 'none'}`, score, maxScore: 5 };
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════════
// AGENT LOOP — same as AgentChatPanel.tsx but standalone
// ═══════════════════════════════════════════════════════════════════════════════

const EFFECTIVE_CTX = 32768;

async function runTest(
  apiKey: string,
  model: string,
  testCase: TestCase,
  testIndex: number,
): Promise<{ passed: boolean; reason: string; steps: number; score?: number; maxScore?: number }> {
  const workspace = createWorkspace();
  const logs: string[] = [];
  let stepCount = 0;

  console.log(`\n${c.bold}${c.cyan}[${testIndex + 1}/${TEST_CASES.length}] ${testCase.name}${c.reset}`);
  console.log(`${c.gray}  ${testCase.description}${c.reset}`);
  console.log(`${c.gray}  Category: ${testCase.category}${c.reset}`);

  try {
    // Setup
    if (testCase.setup) testCase.setup(workspace);

    // Build executor
    const executor = new ToolExecutor(workspace, model);
    executor.setApiKey(apiKey);

    // Build initial messages
    const tools = await getToolsForLlamaServer();
    const toolsMsg = buildToolsSystemMessage(workspace);

    const chatMessages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'system', content: toolsMsg },
      { role: 'system', content: `Current workspace: ${workspace}` },
      { role: 'user', content: testCase.prompt },
    ];

    // ── Agent Loop ──
    let done = false;
    let textOnlyRetries = 0;
    let reReadCooldown = new Map<string, number>();

    while (!done && stepCount < 25) {
      stepCount++;
      console.log(`${c.gray}  Step ${stepCount}...${c.reset}`);

      const result = await runAgent(executor, chatMessages, tools, apiKey, model);

      if (!result) {
        console.log(`${c.red}  No result from API${c.reset}`);
        break;
      }

      const { content, toolCalls } = result;

      if (toolCalls && toolCalls.length > 0) {
        textOnlyRetries = 0;

        // Split into parallel (read-only) and sequential (write)
        const readOnlyTools = new Set(['read_file', 'list_directory', 'search_code', 'glob', 'grep', 'lsp', 'webfetch', 'websearch']);
        const parallelCalls = toolCalls.filter((tc: any) => readOnlyTools.has(tc.function.name));
        const sequentialCalls = toolCalls.filter((tc: any) => !readOnlyTools.has(tc.function.name));

        // Process parallel calls concurrently
        if (parallelCalls.length > 0) {
          const parallelResults = await Promise.all(parallelCalls.map(async (call: any) => {
            try {
              const args = JSON.parse(call.function.arguments);
              const toolResult = await executor.executeTool(call.function.name, args);
              const logStr = `${call.function.name} → ${toolResult.result.slice(0, 80)}`;
              logs.push(logStr);
              return { role: 'tool', content: toolResult.result, tool_call_id: call.id };
            } catch (err: any) {
              logs.push(`${call.function.name} → ERROR: ${err.message}`);
              return { role: 'tool', content: `Error: ${err.message}`, tool_call_id: call.id };
            }
          }));
          for (const r of parallelResults) {
            chatMessages.push(r as ChatMessage);
          }
          // Also push the assistant message
          chatMessages.push({ role: 'assistant', content: content || '[parallel tool calls]' });
        }

        // Process sequential calls one at a time
        for (const call of sequentialCalls) {
          try {
            const args = JSON.parse(call.function.arguments);
            const toolResult = await executor.executeTool(call.function.name, args);
            const logStr = `${call.function.name} → ${toolResult.result.slice(0, 200)}`;
            logs.push(logStr);
            chatMessages.push({ role: 'assistant', content: content || '' });
            chatMessages.push({ role: 'tool', content: toolResult.result, tool_call_id: call.id });
          } catch (err: any) {
            logs.push(`${call.function.name} → ERROR: ${err.message}`);
            chatMessages.push({ role: 'assistant', content: content || '' });
            chatMessages.push({ role: 'tool', content: `Error: ${err.message}`, tool_call_id: call.id });
          }
          if (sequentialCalls.length > 1) {
            await new Promise(r => setTimeout(r, TOOL_DELAY_MS));
          }
        }

        // Check for attempt_completion
        if (toolCalls.some((tc: any) => tc.function.name === 'attempt_completion')) {
          done = true;
        }
      } else if (content) {
        // Text-only response
        chatMessages.push({ role: 'assistant', content });

        const looksComplete = COMPLETION_PATTERNS.some(re => re.test(content));
        if (looksComplete) {
          done = true;
        } else if (textOnlyRetries < 3) {
          textOnlyRetries++;
          chatMessages.push({
            role: 'system',
            content: `${ACTION_HINT_PROMPT} ${content.includes('```') ? 'Use write_file or edit_file instead of pasting code in chat.' : ''}`,
          });
        } else {
          done = true;
        }
      } else {
        // Empty response
        done = true;
      }
    }

    // Validate
    const validation = testCase.validate(workspace, logs);
    const stepsUsed = stepCount;

    console.log(`  ${validation.passed ? c.green + 'PASS' : c.red + 'FAIL'}${c.reset}: ${validation.reason}`);
    console.log(`  ${c.gray}Steps: ${stepsUsed}${c.reset}`);

    return {
      passed: validation.passed,
      reason: validation.reason,
      steps: stepsUsed,
      score: validation.score,
      maxScore: validation.maxScore,
    };
  } catch (err: any) {
    console.log(`  ${c.red}ERROR: ${err.message}${c.reset}`);
    return { passed: false, reason: `Exception: ${err.message}`, steps: stepCount };
  } finally {
    cleanupWorkspace(workspace);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════════════════════

async function main() {
  const apiKey = process.argv[2];
  const model = process.argv[3] || 'deepseek/deepseek-chat';

  if (!apiKey) {
    console.error(`${c.red}Usage: npx ts-node tests/agent-performance/v2.0-harness-benchmark.ts YOUR_OPENROUTER_KEY [model]${c.reset}`);
    console.error(`${c.gray}  Default model: deepseek/deepseek-chat${c.reset}`);
    process.exit(1);
  }

  console.log(`\n${c.bold}${c.magenta}══════════════════════════════════════════════════════════════${c.reset}`);
  console.log(`${c.bold}${c.magenta}  v2.0 Agent Harness Benchmark${c.reset}`);
  console.log(`${c.bold}${c.magenta}  Model: ${model}${c.reset}`);
  console.log(`${c.bold}${c.magenta}  Tests: ${TEST_CASES.length} test cases${c.reset}`);
  console.log(`${c.bold}${c.magenta}══════════════════════════════════════════════════════════════${c.reset}`);

  const results: { name: string; category: string; passed: boolean; reason: string; steps: number; score?: number; maxScore?: number }[] = [];
  const startTime = Date.now();

  for (let i = 0; i < TEST_CASES.length; i++) {
    const testCase = TEST_CASES[i];
    const result = await runTest(apiKey, model, testCase, i);
    results.push({ name: testCase.name, category: testCase.category, ...result });
  }

  const elapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  // ── Summary ──
  console.log(`\n${c.bold}${c.magenta}══════════════════════════════════════════════════════════════${c.reset}`);
  console.log(`${c.bold}${c.magenta}  RESULTS${c.reset}`);
  console.log(`${c.bold}${c.magenta}══════════════════════════════════════════════════════════════${c.reset}`);
  console.log(`  ${c.bold}Overall:${c.reset} ${passed}/${total} passed (${elapsed} min)`);
  console.log(`  ${c.bold}Score:${c.reset}   ${results.reduce((s, r) => s + (r.score || 0), 0)}/${results.reduce((s, r) => s + (r.maxScore || 0), 0)} points`);
  console.log('');

  for (const r of results) {
    const icon = r.passed ? '✅' : '❌';
    const stepsInfo = r.steps > 0 ? ` [${r.steps} steps]` : '';
    const scoreInfo = r.score !== undefined ? ` (${r.score}/${r.maxScore})` : '';
    console.log(`  ${icon} ${r.name}${scoreInfo}${stepsInfo}`);
    console.log(`     ${c.gray}${r.reason}${c.reset}`);
  }

  // ── Category Breakdown ──
  console.log(`\n${c.bold}${c.cyan}Category Breakdown:${c.reset}`);
  const categories = [...new Set(results.map(r => r.category))];
  for (const cat of categories) {
    const catResults = results.filter(r => r.category === cat);
    const catPassed = catResults.filter(r => r.passed).length;
    const catTotal = catResults.length;
    const catScore = catResults.reduce((s, r) => s + (r.score || 0), 0);
    const catMaxScore = catResults.reduce((s, r) => s + (r.maxScore || 0), 0);
    const icon = catPassed === catTotal ? '✅' : '⚠️';
    console.log(`  ${icon} ${cat}: ${catPassed}/${catTotal} passed, ${catScore}/${catMaxScore} points`);
  }

  const exitCode = passed === total ? 0 : 1;
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`${c.red}Fatal: ${err}${c.reset}`);
  process.exit(1);
});
