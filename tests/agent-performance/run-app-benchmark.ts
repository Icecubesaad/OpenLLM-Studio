/**
 * App-Faithful Agent Benchmark
 *
 * Uses the EXACT same infrastructure as the running app:
 *   - SYSTEM_PROMPT from agentConstants.ts (same file AgentChatPanel imports)
 *   - buildToolsSystemMessage() from tools.ts
 *   - getToolsForLlamaServer() for OpenRouter tool definitions
 *   - parseToolCallsFromResponse() from toolCallParser.ts
 *   - Same loop detection, re-read guard, dedup, truncation recovery
 *   - Same temperature (0.1) and max_tokens (16384) as coding_commands.rs
 *
 * Usage:
 *   npx ts-node tests/agent-performance/run-app-benchmark.ts YOUR_OPENROUTER_KEY [model]
 *
 * Examples:
 *   npx ts-node tests/agent-performance/run-app-benchmark.ts sk-or-...
 *   npx ts-node tests/agent-performance/run-app-benchmark.ts sk-or-... google/gemma-4-26b-a4b-it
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
  setup?: (workspace: string) => void;
  validate: (workspace: string) => { passed: boolean; reason: string };
}


// ═══════════════════════════════════════════════════════════════════════════════
// TEST CASES — creation + editing focused
// ═══════════════════════════════════════════════════════════════════════════════

const TEST_CASES: TestCase[] = [
  {
    name: 'Create-Then-Edit Iteration',
    description: 'Create a project skeleton, then iterate with targeted edits — tests write→edit flow',
    prompt: `The workspace is empty. Do this in two phases:

PHASE 1 — Create a minimal blog engine skeleton with write_file:
1. package.json — name "blog-engine", dependencies: express, cors. scripts: { "start": "node server.js" }
2. server.js — Express app with cors(), express.json(), mount /api/posts and /api/comments, 404 handler, listen on 3000
3. routes/posts.js — router with GET / (list all), POST / (create), GET /:id (get one). Import from ../store.
4. routes/comments.js — router with GET / (list by postId query), POST / (create). Import from ../store.
5. store.js — export: posts array (seed 2 entries with id, title, body, author, createdAt), comments array (seed 2 entries with id, postId, text, author). Use module.exports.

PHASE 2 — Now EDIT the files you just created (use edit_file, NOT write_file):
1. Edit routes/posts.js — add a DELETE /:id route that filters the post out of the posts array
2. Edit routes/comments.js — add a DELETE /:id route that filters the comment out
3. Edit store.js — add an "updatedAt" field to each seeded post, set to the same value as createdAt
4. Edit server.js — add a simple health-check route: GET /health returns { status: "ok", uptime: process.uptime() }

After all edits, list the directory to confirm.`,
    setup: () => {},
    validate: (workspace) => {
      let score = 0;
      const details: string[] = [];
      const tryRead = (p: string) => { try { return fs.readFileSync(p, 'utf-8'); } catch { return ''; } };

      // Phase 1: creation checks
      const pkg = tryRead(path.join(workspace, 'package.json'));
      if (pkg.includes('blog-engine') && pkg.includes('express')) { score++; details.push('package.json'); }

      const server = tryRead(path.join(workspace, 'server.js'));
      if (server.includes('/api/posts') && server.includes('/api/comments') && server.includes('express.json') && server.includes('listen')) { score++; details.push('server.js base'); }

      const posts = tryRead(path.join(workspace, 'routes', 'posts.js'));
      if (posts.includes('.get(') && posts.includes('.post(') && posts.includes('store')) { score++; details.push('posts.js base'); }

      const comments = tryRead(path.join(workspace, 'routes', 'comments.js'));
      if (comments.includes('.get(') && comments.includes('.post(') && comments.includes('store')) { score++; details.push('comments.js base'); }

      const store = tryRead(path.join(workspace, 'store.js'));
      if (store.includes('posts') && store.includes('comments') && store.includes('module.exports')) { score++; details.push('store.js base'); }

      // Phase 2: edit checks
      if (posts.includes('.delete(') && posts.includes('/:id')) { score++; details.push('DELETE /posts/:id'); }
      if (comments.includes('.delete(') && comments.includes('/:id')) { score++; details.push('DELETE /comments/:id'); }
      if (store.includes('updatedAt')) { score++; details.push('updatedAt in store'); }
      if (server.includes('/health') && server.includes('process.uptime')) { score++; details.push('health check'); }

      if (score >= 7) return { passed: true, reason: `${score}/9: ${details.join(', ')}` };
      return { passed: false, reason: `Only ${score}/9: ${details.join(', ') || 'none'}` };
    },
  },
  {
    name: 'Long File Creation & Sectional Edit',
    description: 'Create a 150+ line file, then surgically edit specific sections — tests large-file handling',
    prompt: `The workspace is empty. Create a single file called task-manager.js that is a complete task management CLI module. It must be at least 150 lines and include ALL of the following sections in order:

1. Constants & Config (lines ~1-15): STATUS enum (todo/in-progress/done/cancelled), PRIORITY enum (low/medium/high/critical), DEFAULT_PRIORITY, MAX_TASKS
2. Task class (lines ~16-50): constructor(id, title, description, priority, status, tags, createdAt, updatedAt), markDone(), markInProgress(), changePriority(newPriority), addTag(tag), removeTag(tag), toString()
3. TaskManager class (lines ~51-120): constructor(), addTask(title, description, priority), removeTask(id), findTask(id), listTasks(filter), getTasksByTag(tag), getStats(), exportJSON(), importJSON(jsonStr)
4. Helper functions (lines ~121-150): generateId() using Date.now()+random, formatTask(task) for pretty printing, validatePriority(p), validateStatus(s)
5. Module exports at the bottom

After creating the file, use search_code to find "generateId" and then use edit_file to:
1. Replace the generateId() implementation with a crypto-based one: use require('crypto').randomBytes(4).toString('hex') instead of Date.now
2. Add a new helper function after validateStatus: sanitizeTitle(title) that strips HTML tags using title.replace(/<[^>]*>/g, '') and trims whitespace
3. Add the new sanitizeTitle to the module.exports

Do NOT rewrite the whole file. Use edit_file for all three changes.`,
    setup: () => {},
    validate: (workspace) => {
      let score = 0;
      const details: string[] = [];
      const tryRead = (p: string) => { try { return fs.readFileSync(p, 'utf-8'); } catch { return ''; } };
      const content = tryRead(path.join(workspace, 'task-manager.js'));
      const lines = content.split('\n').length;

      // Creation checks
      if (lines >= 120) { score++; details.push(`file length (${lines} lines)`); }
      if (content.includes('STATUS') && content.includes('PRIORITY') && content.includes('MAX_TASKS')) { score++; details.push('constants'); }
      if (content.includes('class Task') && content.includes('markDone') && content.includes('addTag')) { score++; details.push('Task class'); }
      if (content.includes('class TaskManager') && content.includes('addTask') && content.includes('getStats') && content.includes('exportJSON')) { score++; details.push('TaskManager class'); }
      if (content.includes('generateId') && content.includes('formatTask') && content.includes('validatePriority') && content.includes('validateStatus')) { score++; details.push('helpers'); }
      if (content.includes('module.exports')) { score++; details.push('exports'); }

      // Edit checks
      if (content.includes('randomBytes') && content.includes('.toString(') && !content.includes('Date.now()')) { score++; details.push('crypto generateId'); }
      else if (content.includes('randomBytes')) { score++; details.push('crypto generateId (partial)'); }
      if (content.includes('sanitizeTitle') && content.includes('<[^>]*>') && content.includes('.trim')) { score++; details.push('sanitizeTitle'); }
      else if (content.includes('sanitizeTitle')) { score++; details.push('sanitizeTitle (partial)'); }
      if (content.includes('sanitizeTitle') && content.match(/exports.*sanitizeTitle|sanitizeTitle.*exports/s)) { score++; details.push('sanitizeTitle exported'); }

      if (score >= 7) return { passed: true, reason: `${score}/9: ${details.join(', ')}` };
      return { passed: false, reason: `Only ${score}/9: ${details.join(', ') || 'none'}` };
    },
  },
  {
    name: 'Search & Surgical Edit',
    description: 'Search for specific patterns across files, then make targeted edits — tests search→read→edit flow',
    prompt: `The workspace has a small Node.js project with some issues. Your job:
1. Use search_code to find all occurrences of "TODO" in the workspace
2. For each file that has a TODO, read_file to see the full context
3. Fix each TODO using edit_file (one edit per TODO)

The fixes should be:
- If TODO says "add validation", add a simple validation (check the value exists, return error if not)
- If TODO says "add error handling", wrap the risky code in try/catch and return a sensible error
- If TODO says "use constant", replace the magic value with a named constant defined at the top of the file
- If TODO says "add logging", add a console.log with relevant info

After fixing all TODOs, use search_code for "TODO" again to confirm none remain, then call attempt_completion.`,
    setup: (workspace) => {
      // Pre-seed files with TODO comments
      fs.writeFileSync(path.join(workspace, 'config.js'), `// App configuration
const PORT = 3000;
const HOST = 'localhost';

// TODO: use constant for database URL instead of inline string
const dbUrl = 'mongodb://localhost:27017/myapp';

function getConfig() {
  return { port: PORT, host: HOST, dbUrl };
}

module.exports = { getConfig };
`);

      fs.writeFileSync(path.join(workspace, 'auth.js'), `// Authentication helpers
function validateToken(token) {
  // TODO: add validation — token should be non-empty string
  const parts = token.split('.');
  return parts.length === 3;
}

function refreshToken(oldToken) {
  // TODO: add error handling — split can throw on invalid input
  const payload = JSON.parse(atob(oldToken.split('.')[1]));
  return { token: oldToken, refreshedAt: Date.now(), payload };
}

module.exports = { validateToken, refreshToken };
`);

      fs.writeFileSync(path.join(workspace, 'logger.js'), `// Simple logger
function log(level, message) {
  // TODO: add logging — write to console with timestamp and level
  message;
}

const LEVELS = { INFO: 'info', WARN: 'warn', ERROR: 'error' };

module.exports = { log, LEVELS };
`);

      fs.writeFileSync(path.join(workspace, 'utils.js'), `// Utility functions
function formatDate(date) {
  return date.toISOString().split('T')[0];
}

function parseInput(input) {
  // TODO: add validation — input must be non-empty string
  return JSON.parse(input);
}

module.exports = { formatDate, parseInput };
`);
    },
    validate: (workspace) => {
      let score = 0;
      const details: string[] = [];
      const tryRead = (p: string) => { try { return fs.readFileSync(p, 'utf-8'); } catch { return ''; } };

      // No TODOs should remain
      const allContent = ['config.js', 'auth.js', 'logger.js', 'utils.js']
        .map(f => tryRead(path.join(workspace, f)))
        .join('\n');
      const remainingTodos = (allContent.match(/TODO/g) || []).length;
      if (remainingTodos === 0) { score++; details.push('no TODOs remaining'); }
      else { details.push(`${remainingTodos} TODOs remain`); }

      // config.js: should have a DB_URL constant
      const config = tryRead(path.join(workspace, 'config.js'));
      if ((config.includes('DB_URL') || config.includes('DATABASE_URL')) && !config.includes("'mongodb://localhost:27017/myapp'")) { score++; details.push('config: constant for DB URL'); }

      // auth.js: validateToken should check token is non-empty string
      const auth = tryRead(path.join(workspace, 'auth.js'));
      if (auth.includes('validateToken') && (auth.includes('typeof') || auth.includes('!token') || auth.includes('length'))) { score++; details.push('auth: token validation'); }
      // auth.js: refreshToken should have try/catch
      if (auth.includes('try') && auth.includes('catch') && auth.includes('refreshToken')) { score++; details.push('auth: error handling'); }

      // logger.js: log should have console.log with timestamp/level
      const logger = tryRead(path.join(workspace, 'logger.js'));
      if (logger.includes('console.log') && (logger.includes('Date') || logger.includes('toISOString') || logger.includes('timestamp'))) { score++; details.push('logger: timestamp logging'); }

      // utils.js: parseInput should validate input
      const utils = tryRead(path.join(workspace, 'utils.js'));
      if (utils.includes('parseInput') && (utils.includes('typeof') || utils.includes('!input') || utils.includes('length'))) { score++; details.push('utils: input validation'); }

      if (score >= 5) return { passed: true, reason: `${score}/6: ${details.join(', ')}` };
      return { passed: false, reason: `Only ${score}/6: ${details.join(', ') || 'none'}` };
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════════
// BENCHMARK RUNNER — uses the real app's prompts, tools, and parser
// ═══════════════════════════════════════════════════════════════════════════════

class AppBenchmark {
  private apiKey?: string;
  private modelId: string;
  private workspace: string;
  private executor: ToolExecutor;
  private logLines: string[] = [];
  private isLocalMode: boolean;
  private baseUrl?: string;

  // Same tracking as AgentChatPanel.tsx
  private filesRead = new Set<string>();
  private recentReads = new Map<string, number>();
  private recentEdits = new Map<string, number>();
  private editSearchStrings = new Map<string, number>();
  private failedEditsPerFile = new Map<string, number>();
  private textOnlyRetries = 0;
  private successfulEdits = 0;
  private saturationOverrideUsed = false;

  // App constants (imported from agentConstants.ts)
  private readonly MAX_STEPS = 50;
  private readonly COMPACT_AT = 20;
  private readonly MAX_TOOL_RESULT_CHARS = 1500;

  // The actual tool definitions the app sends to OpenRouter
  private tools: any[];

  constructor(apiKey: string | undefined, modelId: string, isLocalMode = false, baseUrl?: string) {
    this.apiKey = apiKey;
    this.modelId = modelId;
    this.isLocalMode = isLocalMode;
    this.baseUrl = baseUrl;
    this.workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'app-bench-'));
    this.executor = new ToolExecutor(this.workspace);
    // Use the REAL getToolsForLlamaServer() — same as the app
    this.tools = getToolsForLlamaServer() as any[];

    console.log(`${c.bold}${c.blue}═══════════════════════════════════════════════════${c.reset}`);
    console.log(`${c.bold}${c.blue}  App-Faithful Agent Benchmark${c.reset}`);
    console.log(`${c.bold}${c.blue}═══════════════════════════════════════════════════${c.reset}\n`);
    console.log(`${c.cyan}Workspace: ${this.workspace}${c.reset}`);
    console.log(`${c.cyan}Model: ${modelId}${c.reset}`);
    console.log(`${c.cyan}Using: REAL SYSTEM_PROMPT, REAL tools, REAL parseToolCallsFromResponse${c.reset}\n`);
  }

  private log(msg: string) {
    this.logLines.push(msg.replace(/\x1b\[[0-9;]*m/g, ''));
    console.log(msg);
  }

  // ── Call Model — OpenRouter or Local llama-server ──
  private async callModel(messages: ChatMessage[], timeoutMs = 90000, retry = 0): Promise<{ content: string; tool_calls: ToolCall[]; finish_reason?: string; streamContent?: string }> {
    // Same body as Rust's stream_openai_compatible for OpenRouter:
    // temperature 0.1 (from coding_commands.rs), tools + tool_choice auto
    const body: any = {
      model: this.modelId,
      messages,
      stream: true,  // STREAMING ENABLED for visibility
      temperature: 0.1,  // same as coding_commands.rs
      max_tokens: 16384, // same as coding_commands.rs
      tools: this.tools,
      tool_choice: 'auto',
      // GPU offload settings for llama.cpp
      n_gpu_layers: 999,  // Offload all layers to GPU
      main_gpu: 0,  // Use primary GPU
      tensor_split: [1.0],  // All on GPU 0
      use_mmap: true,
      use_mlock: false,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const url = this.isLocalMode 
        ? `${this.baseUrl}/v1/chat/completions`
        : 'https://openrouter.ai/api/v1/chat/completions';
      
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      
      if (!this.isLocalMode && this.apiKey) {
        headers['Authorization'] = `Bearer ${this.apiKey}`;
        headers['HTTP-Referer'] = 'https://github.com/openllm-studio';
        headers['X-Title'] = 'OpenLLM Studio App Benchmark';
      }

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const text = await response.text();
        if (!this.isLocalMode && response.status === 429 && retry < 3) {
          const delay = Math.pow(2, retry) * 5000;
          this.log(`${c.yellow}  ⏳ Rate limited, retrying in ${delay / 1000}s...${c.reset}`);
          await new Promise(r => setTimeout(r, delay));
          return this.callModel(messages, timeoutMs, retry + 1);
        }
        throw new Error(`${this.isLocalMode ? 'Local' : 'OpenRouter'} API error: ${response.status} ${text}`);
      }

      // Handle streaming response
      if (body.stream && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullContent = '';
        let finishReason: string | undefined;
        let toolCalls: ToolCall[] = [];
        
        this.log(`${c.gray}  ⏳ Streaming...${c.reset}`);
        
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          
          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split('\n').filter(line => line.trim());
          
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const data = line.slice(6);
              if (data === '[DONE]') continue;
              
              try {
                const parsed = JSON.parse(data);
                const delta = parsed.choices?.[0]?.delta;
                if (delta?.content) {
                  fullContent += delta.content;
                  // Print progress every ~50 chars for visibility
                  if (fullContent.length % 50 === 0) {
                    process.stdout.write('.');
                  }
                }
                if (delta?.tool_calls) {
                  toolCalls = delta.tool_calls;
                }
                if (parsed.choices?.[0]?.finish_reason) {
                  finishReason = parsed.choices[0].finish_reason;
                }
              } catch (e) {
                // Skip invalid JSON
              }
            }
          }
        }
        
        process.stdout.write('\n');
        
        // ── Same fallback as AgentChatPanel.tsx: use parseToolCallsFromResponse ──
        if (toolCalls.length === 0 && fullContent) {
          const parsed = parseToolCallsFromResponse(fullContent);
          if (parsed.length > 0) {
            this.log(`${c.yellow}  🔧 Extracted ${parsed.length} tool call(s) from content via parseToolCallsFromResponse${c.reset}`);
            toolCalls = parsed.map((call, i) => ({
              id: `parsed-${Date.now()}-${i}`,
              type: 'function',
              function: { name: call.tool, arguments: JSON.stringify(call.args) },
            }));
          }
        }
        
        return { content: fullContent, tool_calls: toolCalls, finish_reason: finishReason, streamContent: fullContent };
      }

      // Non-streaming fallback
      const data: any = await response.json();
      if (!data.choices?.[0]?.message) {
        return { content: '', tool_calls: [], finish_reason: data.choices?.[0]?.finish_reason };
      }

      const message = data.choices[0].message;
      const finishReason = data.choices[0].finish_reason;
      let toolCalls: ToolCall[] = message.tool_calls || [];

      // ── Same fallback as AgentChatPanel.tsx: use parseToolCallsFromResponse ──
      if (toolCalls.length === 0 && message.content) {
        const parsed = parseToolCallsFromResponse(message.content);
        if (parsed.length > 0) {
          this.log(`${c.yellow}  🔧 Extracted ${parsed.length} tool call(s) from content via parseToolCallsFromResponse${c.reset}`);
          toolCalls = parsed.map((call, i) => ({
            id: `parsed-${Date.now()}-${i}`,
            type: 'function',
            function: { name: call.tool, arguments: JSON.stringify(call.args) },
          }));
        }
      }

      return { content: message.content || '', tool_calls: toolCalls, finish_reason: finishReason };
    } catch (error: any) {
      clearTimeout(timeout);
      if (error.name === 'AbortError') throw new Error(`Request timed out after ${timeoutMs / 1000}s`);
      throw error;
    }
  }

  // ── Build initial messages — same as AgentChatPanel.tsx ──
  private buildInitialMessages(userPrompt: string): ChatMessage[] {
    // Build file tree (same logic as AgentChatPanel.tsx)
    let fileTreeStr = '';
    try {
      const rootNodes = fs.readdirSync(this.workspace, { withFileTypes: true });
      const lines: string[] = [];
      for (const node of rootNodes) {
        if (node.name.startsWith('.') || node.name === 'node_modules' || node.name === 'target') continue;
        const prefix = node.isDirectory() ? '📁' : '📄';
        lines.push(`${prefix} ${node.name}`);
        if (node.isDirectory()) {
          try {
            const children = fs.readdirSync(path.join(this.workspace, node.name), { withFileTypes: true });
            for (const child of children.slice(0, 20)) {
              if (child.name.startsWith('.')) continue;
              lines.push(`  ${child.isDirectory() ? '📁' : '📄'} ${child.name}`);
            }
          } catch { /* skip */ }
        }
      }
      fileTreeStr = lines.length > 0
        ? '\n\nFile tree:\n' + lines.join('\n')
        : '\n\nThis workspace is EMPTY — no files found. Use write_file to create new files. Do NOT try to read_file or edit_file, as there are no existing files.';
    } catch { /* workspace doesn't exist yet */ }

    const workspaceInfo = `Current workspace: ${this.workspace}${fileTreeStr}`;

    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'system', content: buildToolsSystemMessage() },
      { role: 'system', content: workspaceInfo },
      { role: 'user', content: userPrompt },
    ];
  }

  // ── Agent loop — mirrors AgentChatPanel.tsx runAgentLoop ──
  async runTest(testCase: TestCase): Promise<{ passed: boolean; reason: string; steps: number; filesCreated: number; duration: number }> {
    const startTime = Date.now();
    this.resetState();

    // Display test info
    console.log(`\n${c.bold}${c.magenta}═══════════════════════════════════════════════════${c.reset}`);
    console.log(`${c.bold}${c.magenta}  TEST: ${testCase.name}${c.reset}`);
    console.log(`${c.bold}${c.magenta}═══════════════════════════════════════════════════${c.reset}`);
    console.log(`${c.gray}${testCase.description}${c.reset}\n`);

    if (testCase.setup) testCase.setup(this.workspace);

    const messages = this.buildInitialMessages(testCase.prompt);
    let step = 0;
    let filesCreated = 0;
    let completionSignaled = false;

    try {
      while (step < this.MAX_STEPS) {
        step++;

        // ── Step budget hint (same as app) ──
        const stepsLeft = this.MAX_STEPS - step;
        const budgetHint = stepsLeft <= 5 ? `\n[SYSTEM: You have ${stepsLeft} steps remaining. Focus on completing the task efficiently.]` : '';

        // ── Context compaction (same as app) ──
        if (messages.length > this.COMPACT_AT) {
          this.log(`${c.yellow}  📦 Compacting context (${messages.length} messages)${c.reset}`);
          const system = messages.slice(0, 3); // 3 system messages
          const recent = messages.slice(-10);
          const middle = messages.slice(3, -10);
          const compacted = middle.map(m => {
            if (m.role === 'tool' && m.content.length > 200) {
              return { ...m, content: m.content.substring(0, 200) + '\n...[compacted]' };
            }
            return m;
          });
          messages.length = 0;
          messages.push(...system, ...compacted, ...recent);
        }

        this.log(`${c.gray}[Step ${step}/${this.MAX_STEPS}] Calling model...${c.reset}`);
        const stepStart = Date.now();
        const { content, tool_calls, finish_reason, streamContent } = await this.callModel(messages);
        const stepDur = ((Date.now() - stepStart) / 1000).toFixed(1);
        this.log(`${c.gray}  (took ${stepDur}s)${c.reset}`);
        
        // Show streamed response preview
        if (streamContent) {
          const preview = streamContent.substring(0, 200).replace(/\n/g, ' ');
          this.log(`${c.cyan}  📝 Response: ${preview}${streamContent.length > 200 ? '...' : ''}${c.reset}`);
        }

        // ── Truncation detection (same as app) ──
        const hasUnclosedJson = content.trim().endsWith('{') || content.trim().endsWith('"');
        const isTruncated = finish_reason === 'length' || (hasUnclosedJson && tool_calls.length === 0);
        if (isTruncated && tool_calls.length === 0) {
          this.log(`${c.yellow}  ✂ Truncated — injecting nudge${c.reset}`);
          messages.push({ role: 'assistant', content });
          messages.push({ role: 'system', content: 'Your previous response was TRUNCATED. Do NOT put the entire file content in one write_file call. Instead: 1) Create a minimal skeleton with write_file. 2) Then use edit_file to add content section by section. Try again now.' });
          continue;
        }

        // ── Text-only response handling (same as app) ──
        if (tool_calls.length === 0) {
          if (content?.trim()) {
            // Check completion patterns (same as app)
            const looksComplete = COMPLETION_PATTERNS.some(re => re.test(content));
            if (looksComplete) {
              this.log(`${c.green}  ✓ Text signals completion${c.reset}`);
              break;
            }
            // Corrective re-prompt (same as app)
            if (this.textOnlyRetries < MAX_TEXT_RETRIES) {
              this.textOnlyRetries++;
              this.log(`${c.yellow}  ⚠ Text-only (retry ${this.textOnlyRetries}/${MAX_TEXT_RETRIES})${c.reset}`);
              messages.push({ role: 'assistant', content });
              messages.push({ role: 'system', content: ACTION_HINT_PROMPT + budgetHint });
              continue;
            }
            this.log(`${c.yellow}  ⚠ Max text retries — treating as done${c.reset}`);
            break;
          }
          // Empty response with prior edits — nudge continuation (same as app)
          if (this.successfulEdits > 0) {
            this.log(`${c.yellow}  Empty response with prior writes — nudging continuation${c.reset}`);
            messages.push({ role: 'system', content: 'Continue with the next step or call attempt_completion.' });
            continue;
          }
          break;
        }

        // Reset text retry counter on successful tool call
        this.textOnlyRetries = 0;

        // Push assistant message
        messages.push({
          role: 'assistant',
          content,
          tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        });

        if (content?.trim()) {
          this.log(`${c.gray}  💬 ${content.substring(0, 60).replace(/\n/g, ' ')}${c.reset}`);
        }

        // ── Execute tool calls (same logic as AgentChatPanel.tsx) ──
        const loopHistory: Array<{ toolName: string; primaryArg: string; wasError: boolean }> = [];

        for (const toolCall of tool_calls) {
          const toolName = toolCall.function.name;
          let args: Record<string, unknown>;
          try {
            args = JSON.parse(toolCall.function.arguments);
          } catch {
            this.log(`${c.red}  ✗ Failed to parse args${c.reset}`);
            messages.push({ role: 'tool', content: 'Error: Could not parse tool arguments.', tool_call_id: toolCall.id });
            loopHistory.push({ toolName, primaryArg: '', wasError: true });
            continue;
          }

          const filePath = (args.path as string) || '';

          // ── attempt_completion ──
          if (toolName === 'attempt_completion') {
            const summary = (args.summary as string) || (args.result as string) || 'Task complete';
            this.log(`${c.green}  🏁 attempt_completion: ${String(summary).substring(0, 80)}${c.reset}`);
            messages.push({ role: 'tool', content: 'Completion acknowledged.', tool_call_id: toolCall.id });
            completionSignaled = true;
            break;
          }

          // ── Read-before-edit enforcement (same as app) ──
          if (toolName === 'edit_file' && filePath && !this.filesRead.has(filePath)) {
            this.log(`${c.yellow}  🚫 edit_file blocked — must read_file first: ${filePath}${c.reset}`);
            messages.push({
              role: 'tool',
              content: `Error: You must read_file("${filePath}") before editing it. Read the file first, then retry edit_file.`,
              tool_call_id: toolCall.id,
            });
            loopHistory.push({ toolName, primaryArg: filePath, wasError: true });
            continue;
          }

          // ── Re-read guard (same as app) ──
          if (toolName === 'read_file' && filePath) {
            const lastReadStep = this.recentReads.get(filePath) || 0;
            const lastEditStep = this.recentEdits.get(filePath) || 0;
            const wasEditedSinceRead = lastEditStep > lastReadStep;
            if (lastReadStep && (step - lastReadStep) < REREAD_COOLDOWN_STEPS && !wasEditedSinceRead) {
              this.log(`${c.yellow}  🚫 Re-read blocked: ${filePath} read ${step - lastReadStep} step(s) ago${c.reset}`);
              messages.push({
                role: 'tool',
                content: `Skipped: You already read "${filePath}" ${step - lastReadStep} step(s) ago and it hasn't been edited since. Use the content you already know.`,
                tool_call_id: toolCall.id,
              });
              this.filesRead.add(filePath);
              loopHistory.push({ toolName, primaryArg: filePath, wasError: false });
              continue;
            }
            this.filesRead.add(filePath);
            this.recentReads.set(filePath, step);
          }

          // ── Write dedup (same as app) ──
          if (toolName === 'edit_file' && filePath && args.search) {
            const dedupKey = `${filePath}:${(args.search as string).substring(0, 60)}`;
            const lastAttemptStep = this.editSearchStrings.get(dedupKey) || 0;
            const lastEditStep = this.recentEdits.get(filePath) || 0;
            const fileChangedSinceAttempt = lastEditStep > lastAttemptStep;
            if (lastAttemptStep && !fileChangedSinceAttempt) {
              this.log(`${c.yellow}  🔄 Dedup: same edit_file search already attempted on ${filePath}${c.reset}`);
              messages.push({
                role: 'tool',
                content: `Skipped: This exact edit was already attempted on "${filePath}" and the file hasn't changed. Try a different search string or use write_file.`,
                tool_call_id: toolCall.id,
              });
              const failCount = (this.failedEditsPerFile.get(filePath) || 0) + 1;
              this.failedEditsPerFile.set(filePath, failCount);
              if (failCount >= FAILED_EDIT_THRESHOLD) {
                this.log(`${c.yellow}  ⚠ ${filePath}: ${failCount} failed/dedup edits — suggesting write_file${c.reset}`);
                messages.push({ role: 'user', content: `[SYSTEM: edit_file has failed/dedup-blocked ${failCount} times on "${filePath}". Stop retrying edit_file. Use write_file to overwrite the entire file.]` });
              }
              loopHistory.push({ toolName, primaryArg: filePath, wasError: false });
              continue;
            }
            this.editSearchStrings.set(dedupKey, step);
          }

          // ── write_file overwrite fallback (same as app) ──
          if (toolName === 'write_file' && filePath && (this.failedEditsPerFile.get(filePath) || 0) >= FAILED_EDIT_THRESHOLD) {
            args = { ...args, overwrite: true };
          }

          // ── Execute tool ──
          const argsPreview = JSON.stringify(args).substring(0, 60);
          this.log(`${c.yellow}  🔧 ${toolName}(${argsPreview}...)${c.reset}`);

          const { result: toolResult } = await this.executor.executeTool(toolName, args);

          // ── write_file overwrite fallback retry (same as app) ──
          if (toolName === 'write_file' && filePath && toolResult.includes('already exists') && (this.failedEditsPerFile.get(filePath) || 0) >= FAILED_EDIT_THRESHOLD) {
            try {
              const abs = path.isAbsolute(filePath) ? filePath : path.join(this.workspace, filePath);
              if (fs.existsSync(abs)) fs.unlinkSync(abs);
              this.log(`${c.yellow}  ↻ write_file overwrite fallback — deleted existing ${filePath}${c.reset}`);
              const retryResult = await this.executor.executeTool(toolName, args);
              if (retryResult.result.includes('✅')) {
                this.failedEditsPerFile.set(filePath, 0);
              }
              // Use retry result instead
              const resultContent = this.truncateResult(retryResult.result);
              this.logResult(retryResult.result);
              messages.push({ role: 'tool', content: resultContent, tool_call_id: toolCall.id });
              if (retryResult.result.includes('✅ Created')) filesCreated++;
              if (retryResult.result.includes('✅')) {
                this.recentEdits.set(filePath, step);
                this.successfulEdits++;
              }
              loopHistory.push({ toolName, primaryArg: filePath, wasError: false });
              continue;
            } catch (e) {
              this.log(`${c.red}  ✗ Overwrite fallback failed: ${e}${c.reset}`);
            }
          }

          // ── Track results (same as app) ──
          if (toolResult.includes('✅ Created')) filesCreated++;
          if (toolResult.trimStart().startsWith('Error')) {
            if (toolName === 'edit_file' && filePath) {
              this.filesRead.delete(filePath);
              this.recentReads.delete(filePath);
              const failCount = (this.failedEditsPerFile.get(filePath) || 0) + 1;
              this.failedEditsPerFile.set(filePath, failCount);
              if (failCount >= FAILED_EDIT_THRESHOLD) {
                this.log(`${c.yellow}  ⚠ ${filePath}: ${failCount} failed edits — suggesting write_file${c.reset}`);
                messages.push({ role: 'user', content: `[SYSTEM: You've failed to edit "${filePath}" ${failCount} times with edit_file. Use write_file to overwrite the entire file instead.]` });
              }
            }
            if (toolName === 'write_file' && filePath) {
              this.filesRead.add(filePath); // file exists, allow edit_file
            }
            loopHistory.push({ toolName, primaryArg: filePath, wasError: true });
          } else {
            if ((toolName === 'edit_file' || toolName === 'write_file') && filePath && toolResult.includes('✅')) {
              this.recentEdits.set(filePath, step);
              this.successfulEdits++;
              this.failedEditsPerFile.set(filePath, 0);
            }
            loopHistory.push({ toolName, primaryArg: filePath, wasError: false });
          }

          const resultContent = this.truncateResult(toolResult);
          this.logResult(toolResult);
          messages.push({ role: 'tool', content: resultContent, tool_call_id: toolCall.id });
        }

        if (completionSignaled) {
          this.log(`${c.green}  ✓ Agent completed (attempt_completion)${c.reset}`);
          break;
        }

        // ── Loop detection (same as AgentChatPanel.tsx + original benchmark) ──
        if (step >= 4 && loopHistory.length > 0) {
          // Exact repeat detection: same tool+arg 3+ times in last 6
          const recent = loopHistory.slice(-6);
          const keyCounts = new Map<string, number>();
          for (const entry of recent) {
            const key = `${entry.toolName}:${entry.primaryArg}`;
            keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
          }
          for (const [key, count] of keyCounts) {
            if (count >= 3) {
              this.log(`${c.yellow}  LOOP DETECTED: ${key} called ${count} times. Injecting nudge.${c.reset}`);
              messages.push({ role: 'system', content: `You have called ${key} multiple times in a row. STOP repeating. If edit_file keeps failing, use write_file to overwrite the entire file. If you are stuck, call attempt_completion with what you have accomplished so far.` });
              break;
            }
          }

          // Consecutive write-tool errors (same as app — only write tools count)
          const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'delete_path', 'rename_path', 'run_command']);
          let consecutiveErrors = 0;
          for (let i = loopHistory.length - 1; i >= 0; i--) {
            if (loopHistory[i].wasError && WRITE_TOOLS.has(loopHistory[i].toolName)) consecutiveErrors++;
            else break;
          }
          if (consecutiveErrors >= 3) {
            this.log(`${c.yellow}  LOOP DETECTED: ${consecutiveErrors} consecutive write-tool errors. Injecting nudge.${c.reset}`);
            messages.push({ role: 'system', content: 'You have had 3 consecutive errors on write tools. Stop retrying the same approach. Use write_file to overwrite the entire file, or call attempt_completion with what you have so far.' });
          }

          // ── Guard-saturation detection (from original benchmark) ──
          // If ≥4 of last 6 tool results are guard-blocked (re-read or read-before-edit),
          // the model is stuck in a guard loop. Force a pivot.
          const last6ToolResults = messages.filter(m => m.role === 'tool').slice(-6);
          if (last6ToolResults.length >= 6) {
            const blockedCount = last6ToolResults.filter(r =>
              r.content.startsWith('Skipped:') || r.content.startsWith('Error: You must call read_file')
            ).length;
            if (blockedCount >= 4) {
              if (!this.saturationOverrideUsed && this.successfulEdits === 0) {
                // First saturation with zero progress: force a pivot instead of breaking
                this.saturationOverrideUsed = true;
                this.recentReads.clear();
                this.log(`${c.yellow}  ⚡ Guard-saturation override: forcing pivot to edit_file (no edits yet)${c.reset}`);
                messages.push({
                  role: 'user',
                  content: `[SYSTEM: STOP calling read_file. The file content is already in your context above. Call edit_file NOW with one specific bug fix. Then continue with the next edit_file. Do not read_file or list_directory again.]`,
                });
              } else {
                this.log(`${c.yellow}  ⚠ Guard-saturation: ${blockedCount}/6 recent results blocked — breaking loop${c.reset}`);
                break;
              }
            }
          }
        }
      }

      if (step >= this.MAX_STEPS) {
        this.log(`${c.yellow}⚠ Reached max steps${c.reset}`);
      }

      const result = testCase.validate(this.workspace);
      const duration = Date.now() - startTime;
      this.log('');
      this.log(result.passed ? `${c.green}✓ PASSED: ${result.reason}${c.reset}` : `${c.red}✗ FAILED: ${result.reason}${c.reset}`);
      this.log(`${c.gray}Steps: ${step}, Files: ${filesCreated}, Time: ${(duration / 1000).toFixed(1)}s${c.reset}\n`);
      return { ...result, steps: step, filesCreated, duration };

    } catch (error) {
      const duration = Date.now() - startTime;
      this.log(`${c.red}✗ Error: ${error}${c.reset}\n`);
      return { passed: false, reason: `Error: ${error}`, steps: step, filesCreated, duration };
    }
  }

  private truncateResult(result: string): string {
    if (result.length > this.MAX_TOOL_RESULT_CHARS) {
      return result.substring(0, this.MAX_TOOL_RESULT_CHARS) + '\n...[truncated]';
    }
    return result;
  }

  private logResult(result: string) {
    const preview = result.substring(0, 80).replace(/\n/g, ' ');
    if (result.includes('✅')) {
      this.log(`${c.green}     ✓ ${preview}${c.reset}`);
    } else if (result.includes('Error')) {
      this.log(`${c.red}     ✗ ${preview}${c.reset}`);
    } else {
      this.log(`${c.gray}     → ${preview}${c.reset}`);
    }
  }

  private resetState() {
    this.filesRead.clear();
    this.recentReads.clear();
    this.recentEdits.clear();
    this.editSearchStrings.clear();
    this.failedEditsPerFile.clear();
    this.textOnlyRetries = 0;
    this.successfulEdits = 0;
    this.saturationOverrideUsed = false;
  }

  private clearWorkspace() {
    for (const file of fs.readdirSync(this.workspace)) {
      fs.rmSync(path.join(this.workspace, file), { recursive: true, force: true });
    }
  }

  async runAllTests() {
    const results: Array<{ test: TestCase; passed: boolean; reason: string; steps: number; filesCreated: number; duration: number }> = [];

    for (const testCase of TEST_CASES) {
      const result = await this.runTest(testCase);
      results.push({ test: testCase, ...result });
      this.executor.clearEdits();
      this.clearWorkspace();
      this.resetState();
      await new Promise(r => setTimeout(r, 1000));
    }

    this.printSummary(results);
    this.writeLogFile(results);
    this.cleanup();
  }

  private printSummary(results: Array<{ test: TestCase; passed: boolean; reason: string; steps: number; filesCreated: number; duration: number }>) {
    console.log(`${c.bold}${c.blue}═══════════════════════════════════════════════════${c.reset}`);
    console.log(`${c.bold}${c.blue}  RESULTS${c.reset}`);
    console.log(`${c.bold}${c.blue}═══════════════════════════════════════════════════${c.reset}\n`);

    for (const r of results) {
      const icon = r.passed ? `${c.green}✓${c.reset}` : `${c.red}✗${c.reset}`;
      console.log(`${icon} ${r.test.name}`);
      console.log(`   ${c.gray}${r.reason}${c.reset}`);
      console.log(`   ${c.gray}Steps: ${r.steps} | Files: ${r.filesCreated} | Time: ${(r.duration / 1000).toFixed(1)}s${c.reset}`);
    }

    const totalPassed = results.filter(r => r.passed).length;
    const totalTests = results.length;
    const avgSteps = Math.round(results.reduce((s, r) => s + r.steps, 0) / totalTests);
    const totalTime = results.reduce((s, r) => s + r.duration, 0);
    const totalFiles = results.reduce((s, r) => s + r.filesCreated, 0);
    const pct = Math.round((totalPassed / totalTests) * 100);
    const efficiency = avgSteps > 0 ? ((totalPassed / totalTests) / avgSteps * 50).toFixed(1) : '0';

    let grade = 'F';
    if (pct >= 85) grade = 'A+';
    else if (pct >= 70) grade = 'A';
    else if (pct >= 55) grade = 'B';
    else if (pct >= 40) grade = 'C';
    else if (pct >= 25) grade = 'D';

    console.log(`\n${c.cyan}Overall: ${totalPassed}/${totalTests} (${pct}%) | Grade: ${grade} | Avg Steps: ${avgSteps} | Time: ${(totalTime / 1000).toFixed(1)}s | Efficiency: ${efficiency}${c.reset}`);
    console.log(`\n${c.gray}Infrastructure: SYSTEM_PROMPT from agentConstants.ts, tools from getToolsForLlamaServer(), parser from parseToolCallsFromResponse()${c.reset}`);
    console.log(`${c.gray}Temperature: 0.1 (same as coding_commands.rs) | Max tokens: 16384 | Loop detection: write-tool errors only${c.reset}\n`);
  }

  private writeLogFile(results: Array<{ test: TestCase; passed: boolean; reason: string; steps: number; filesCreated: number; duration: number }>) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logDir = path.join(process.cwd(), 'tests', 'agent-performance', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, `app-benchmark-${this.modelId.replace(/[\/:]/g, '_')}-${timestamp}.txt`);

    const totalPassed = results.filter(r => r.passed).length;
    const totalTests = results.length;
    const pct = Math.round((totalPassed / totalTests) * 100);
    const avgSteps = Math.round(results.reduce((s, r) => s + r.steps, 0) / totalTests);
    const totalTime = results.reduce((s, r) => s + r.duration, 0);
    const totalFiles = results.reduce((s, r) => s + r.filesCreated, 0);
    const efficiency = avgSteps > 0 ? ((totalPassed / totalTests) / avgSteps * 50).toFixed(1) : '0';

    let grade = 'F';
    if (pct >= 85) grade = 'A+';
    else if (pct >= 70) grade = 'A';
    else if (pct >= 55) grade = 'B';
    else if (pct >= 40) grade = 'C';
    else if (pct >= 25) grade = 'D';

    const report = `
═══════════════════════════════════════════════════════════════
  APP-FAITHFUL AGENT BENCHMARK REPORT
═══════════════════════════════════════════════════════════════
Date: ${new Date().toISOString()}
Model: ${this.modelId}
Provider: openrouter

Infrastructure:
  SYSTEM_PROMPT: from agentConstants.ts (same as running app)
  Tools: getToolsForLlamaServer() (same as running app)
  Parser: parseToolCallsFromResponse() (same as running app)
  Temperature: 0.1 (same as coding_commands.rs)
  Max tokens: 16384 (same as coding_commands.rs)

─── RESULTS ────────────────────────────────────────────────────
${results.map(r => `${r.passed ? '✓' : '✗'} ${r.test.name}\n   ${r.reason}\n   Steps: ${r.steps} | Files: ${r.filesCreated} | Time: ${(r.duration / 1000).toFixed(1)}s`).join('\n\n')}

─── OVERALL ────────────────────────────────────────────────────
Pass Rate: ${totalPassed}/${totalTests} (${pct}%)
Grade: ${grade}
Avg Steps: ${avgSteps}
Total Time: ${(totalTime / 1000).toFixed(1)}s
Files Created: ${totalFiles}
Efficiency Score: ${efficiency}

═══════════════════════════════════════════════════════════════
`;

    fs.writeFileSync(logPath, this.logLines.join('\n') + '\n' + report, 'utf-8');
    console.log(`${c.cyan}📄 Log written to: ${logPath}${c.reset}\n`);
  }

  private cleanup() {
    try { fs.rmSync(this.workspace, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`${c.cyan}Cleaned up${c.reset}\n`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════════════════════

async function main() {
  const args = process.argv.slice(2);
  
  // Detect mode: OpenRouter (key starts with sk-) or Local (model name)
  const firstArg = args[0];
  const isLocalMode = !firstArg || firstArg.startsWith('http://') || firstArg.startsWith('https://') || 
                      (!firstArg.startsWith('sk-') && !process.env.OPENROUTER_API_KEY);
  
  if (isLocalMode) {
    // Local mode: [model] [baseUrl]
    const modelId = args[0] || 'Qwen2.5-Coder-3B-Instruct-Q8_0.gguf';
    const baseUrl = args[1] || 'http://localhost:12434';
    
    console.log(`${c.bold}${c.blue}═══════════════════════════════════════════════════${c.reset}`);
    console.log(`${c.bold}${c.blue}  App-Faithful Agent Benchmark (LOCAL MODE)${c.reset}`);
    console.log(`${c.bold}${c.blue}═══════════════════════════════════════════════════${c.reset}\n`);
    console.log(`${c.cyan}Model: ${modelId}${c.reset}`);
    console.log(`${c.cyan}API: ${baseUrl}${c.reset}\n`);
    
    const benchmark = new AppBenchmark(undefined, modelId, true, baseUrl);
    await benchmark.runAllTests();
  } else {
    // OpenRouter mode: YOUR_KEY [model]
    const apiKey = firstArg || process.env.OPENROUTER_API_KEY;
    const modelId = args[1] || 'google/gemma-4-26b-a4b-it';

    if (!apiKey) {
      console.error(`${c.red}Error: No API key provided${c.reset}\n`);
      console.log('Usage:');
      console.log('  Local:  npx tsx run-app-benchmark.ts [model] [base-url]');
      console.log('  OpenRouter: npx tsx run-app-benchmark.ts YOUR_KEY [model]');
      console.log('\nOr set env: OPENROUTER_API_KEY=your_key');
      process.exit(1);
    }

    const benchmark = new AppBenchmark(apiKey, modelId, false);
    await benchmark.runAllTests();
  }
}

main().catch(err => {
  console.error(`${c.red}Fatal:${c.reset}`, err);
  process.exit(1);
});
