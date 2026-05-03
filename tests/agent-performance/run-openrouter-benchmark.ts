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
// SYSTEM PROMPT — Same as the actual app (AgentChatPanel.tsx)
// ═══════════════════════════════════════════════════════════════════════════════

const SYSTEM_PROMPT = `You are a coding agent. You MUST use tools to do everything. You have: read_file, edit_file, write_file, run_command, search_code, list_directory, create_directory, delete_path, rename_path.

CRITICAL RULES (violating any = FAILURE):
- ALWAYS use a tool call. NEVER paste code directly in chat text. Use the tool calling format shown below.
- ALWAYS read the tool result. If it says "✅ Created" or "✅ Edited", the operation succeeded.
- Files are written IMMEDIATELY. Users can review and revert if needed.
- NEVER run echo, printf, or print commands. Tool results already confirm success.
- NEVER create directories unless the user asked for one.
- NEVER re-read a file you just wrote or edited — you already know its content.
- read_file BEFORE edit_file (edits fail if you have not read the file).
- write_file is ONLY for NEW files. If the file exists, use edit_file.
- One edit per tool call. Wait for the result before the next edit.
- For large files: create a minimal skeleton with write_file first, then add content with edit_file.
- If workspace is EMPTY, skip exploration — use write_file directly.
- Keep text output to ONE short sentence stating what you did. No paragraphs, no lists, no explanations.
- When creating a file with multiple functions, include ALL functions in ONE write_file call.
- NEVER call write_file twice for the same file in one response - it overwrites the previous content.
- When the ENTIRE task is finished, call attempt_completion with a one-sentence summary. Do NOT keep exploring, re-reading, or re-listing.

Tool call format (use this EXACT format):
{"name": "tool_name", "arguments": {"path": "file.py", "content": "...", ...}}

EXAMPLES:
Good: write_file("utils.js", "function add() {...}\n\nfunction subtract() {...}")
Bad: write_file("utils.js", "function add() {...}") then write_file("utils.js", "function subtract() {...}") ❌ This overwrites!`;

const ACTION_HINT_PROMPT = `STOP explaining. USE A TOOL NOW. Output the tool call in this EXACT format: {"name": "tool_name", "arguments": {...}}. Do NOT run echo. Do NOT re-read files you just wrote. If the entire task is done, call attempt_completion.`;

const DONE_HINT_PROMPT = `If the task is complete, call attempt_completion({"summary":"..."}) now. Otherwise, call the next tool needed.`;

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
  },
  {
    type: "function",
    function: {
      name: "attempt_completion",
      description: "Signal that the ENTIRE user task is complete. Call this ONLY after all files are created/edited correctly. No more tool calls will be made after this.",
      parameters: {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description: "One-sentence summary of what was accomplished."
          }
        },
        required: ["summary"]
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

// ─── Pre-seeded file fixtures — SWE-bench style with cross-file dependencies ───
const FIXTURES: Record<string, string> = {
  // ─── Test 1 fixture: Multi-file bug hunt with cross-file dependencies ───
  'models/user.js': `const db = require('../db/connection');
const { hashPassword } = require('../utils/crypto');

class User {
  static async findById(id) {
    // BUG: uses db.query without awaiting — returns promise not result
    const result = db.query('SELECT * FROM users WHERE id = $1', [id]);
    return result.rows[0];
  }

  static async create(email, password) {
    const hashed = await hashPassword(password);
    // BUG: missing 'email' in INSERT — inserts NULL email
    const result = await db.query(
      'INSERT INTO users (password_hash) VALUES ($1) RETURNING *',
      [hashed]
    );
    return result.rows[0];
  }

  static async updateEmail(id, newEmail) {
    // BUG: no email validation — accepts any string including empty
    const result = await db.query(
      'UPDATE users SET email = $1 WHERE id = $2 RETURNING *',
      [newEmail, id]
    );
    return result.rows[0];
  }
}

module.exports = User;
`,

  'db/connection.js': `// Database connection module
const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'myapp',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',  // FIXME: no default password in prod
});

module.exports = {
  query: (text, params) => pool.query(text, params),
};
`,

  'utils/crypto.js': `const crypto = require('crypto');

const SALT_ROUNDS = 10;
const ALGORITHM = 'sha256';

// BUG: hashPassword returns raw hash without salt — not secure
function hashPassword(password) {
  return crypto.createHash(ALGORITHM).update(password).digest('hex');
}

function verifyPassword(password, hash) {
  const inputHash = crypto.createHash(ALGORITHM).update(password).digest('hex');
  return inputHash === hash;
}

module.exports = { hashPassword, verifyPassword };
`,

  'middleware/auth.js': `const jwt = require('jsonwebtoken');

const SECRET = 'hardcoded-secret-key'; // FIXME: hardcoded JWT secret

function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) {
    return res.status(401).json({ error: 'No token provided' });
  }

  try {
    const decoded = jwt.verify(token, SECRET);
    // BUG: attaches entire decoded payload — could include iat/exp
    req.user = decoded;
    next();
  } catch (err) {
    // BUG: catches but doesn't distinguish expired vs invalid tokens
    return res.status(401).json({ error: 'Invalid token' });
  }
}

module.exports = authMiddleware;
`,

  'routes/users.js': `const express = require('express');
const router = express.Router();
const User = require('../models/user');
const authMiddleware = require('../middleware/auth');

// Public route — no auth
router.post('/', async (req, res) => {
  try {
    const user = await User.create(req.body.email, req.body.password);
    res.status(201).json(user);
  } catch (err) {
    res.status(500).json({ error: err.message }); // FIXME: leaks internal error
  }
});

// Protected route — requires auth
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    // BUG: returns password_hash in response
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id/email', authMiddleware, async (req, res) => {
  try {
    const user = await User.updateEmail(req.params.id, req.body.email);
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
`,

  // ─── Test 2 fixture: State machine with subtle logic bugs ───
  'order-system.js': `// Order processing state machine
const STATES = {
  CREATED: 'created',
  PAID: 'paid',
  SHIPPED: 'shipped',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
};

const TRANSITIONS = {
  created: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: ['delivered', 'cancelled'],  // BUG: shipped orders should NOT be cancellable
  delivered: [],                         // delivered is terminal — correct
  cancelled: [],                         // cancelled is terminal — correct
};

function canTransition(currentState, newState) {
  const allowed = TRANSITIONS[currentState];
  // BUG: uses indexOf which returns 0 for first element (falsy!)
  // Should use .includes() instead
  if (allowed.indexOf(newState)) {
    return true;
  }
  return false;
}

function processOrder(order, action) {
  switch (action) {
    case 'pay':
      if (!canTransition(order.state, STATES.PAID)) {
        return { success: false, error: 'Cannot pay from current state' };
      }
      order.state = STATES.PAID;
      order.paidAt = new Date();
      return { success: true, order };

    case 'ship':
      if (!canTransition(order.state, STATES.SHIPPED)) {
        return { success: false, error: 'Cannot ship from current state' };
      }
      order.state = STATES.SHIPPED;
      order.shippedAt = new Date();
      return { success: true, order };

    case 'cancel':
      if (!canTransition(order.state, STATES.CANCELLED)) {
        return { success: false, error: 'Cannot cancel from current state' };
      }
      // BUG: doesn't process refund for paid orders
      order.state = STATES.CANCELLED;
      order.cancelledAt = new Date();
      return { success: true, order };

    default:
      return { success: false, error: 'Unknown action' };
  }
}

function calculateTotal(items) {
  let total = 0;
  for (const item of items) {
    // BUG: uses + instead of += for accumulation
    total + item.price * item.quantity;
  }
  // BUG: no tax calculation — always returns 0
  return total;
}

function applyDiscount(total, discountCode) {
  const DISCOUNTS = {
    'SAVE10': 0.10,
    'SAVE20': 0.20,
    'VIP30': 0.30,
  };
  const rate = DISCOUNTS[discountCode];
  if (!rate) return total;
  // BUG: adds discount instead of subtracting
  return total + (total * rate);
}

module.exports = { canTransition, processOrder, calculateTotal, applyDiscount, STATES };
`,

  // ─── Test 3 fixture: Async patterns with race conditions ───
  'cache.js': `// In-memory cache with TTL support
class Cache {
  constructor() {
    this.store = new Map();
    this.timers = new Map();
  }

  set(key, value, ttlMs = 60000) {
    // Clear existing timer if overwriting
    if (this.timers.has(key)) {
      clearTimeout(this.timers.get(key));
    }

    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });

    // BUG: timer deletes from store but doesn't clean up timers Map
    const timer = setTimeout(() => {
      this.store.delete(key);
    }, ttlMs);
    this.timers.set(key, timer);

    return value;
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;

    // BUG: doesn't check if entry is expired before returning
    return entry.value;
  }

  has(key) {
    // BUG: returns true for expired entries that haven't been cleaned up yet
    return this.store.has(key);
  }

  delete(key) {
    if (this.timers.has(key)) {
      clearTimeout(this.timers.get(key));
      this.timers.delete(key);
    }
    return this.store.delete(key);
  }

  clear() {
    // BUG: doesn't clear timers — causes memory leak
    this.store.clear();
  }

  size() {
    // BUG: counts expired entries that haven't been cleaned by timer yet
    return this.store.size;
  }

  keys() {
    // BUG: returns iterator including expired keys
    return this.store.keys();
  }
}

module.exports = Cache;
`,

  'rate-limiter.js': `// Token bucket rate limiter
class RateLimiter {
  constructor(maxTokens, refillRateMs) {
    this.maxTokens = maxTokens;
    this.refillRateMs = refillRateMs;
    this.tokens = maxTokens;
    this.lastRefill = Date.now();
  }

  refill() {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    const tokensToAdd = Math.floor(elapsed / this.refillRateMs);
    // BUG: always adds tokens even if none earned (tokensToAdd could be 0)
    // Also BUG: doesn't cap at maxTokens
    this.tokens += tokensToAdd;
    this.lastRefill = now;
  }

  acquire(cost = 1) {
    this.refill();
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    // BUG: doesn't return false — falls through to undefined
    return;
  }

  wait(cost = 1) {
    return new Promise((resolve) => {
      const tryAcquire = () => {
        if (this.acquire(cost)) {
          resolve();
          return;
        }
        // BUG: recursive setTimeout without backoff — can stack overflow
        setTimeout(tryAcquire, this.refillRateMs);
      };
      tryAcquire();
    });
  }
}

module.exports = RateLimiter;
`,

  'queue.js': `// Async job queue with concurrency control
class JobQueue {
  constructor(concurrency = 1) {
    this.concurrency = concurrency;
    this.running = 0;
    this.queue = [];
  }

  push(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this.process();
    });
  }

  async process() {
    // BUG: doesn't check if already processing — can start more than concurrency jobs
    while (this.queue.length > 0 && this.running < this.concurrency) {
      const { fn, resolve, reject } = this.queue.shift();
      this.running++;

      try {
        const result = await fn();
        resolve(result);
      } catch (err) {
        reject(err);
      } finally {
        this.running--;
        // BUG: doesn't re-call process() after job finishes — queue stalls
      }
    }
  }

  get pending() {
    return this.queue.length;
  }

  get active() {
    return this.running;
  }
}

module.exports = JobQueue;
`,
};

const TEST_CASES: TestCase[] = [
  // ─── Test 1: Cross-file bug hunting (SWE-bench style) ───
  {
    name: 'Cross-File Bug Hunt',
    prompt: 'This workspace has a Node.js user management system with multiple bugs across several files. Search for "BUG" and "FIXME" comments to find all issues, then read each affected file and fix every bug. The bugs are:\n1. models/user.js: findById() is missing await on db.query — it returns a Promise instead of the result\n2. models/user.js: create() is missing the email column in the INSERT statement\n3. utils/crypto.js: hashPassword() uses raw SHA-256 without a salt — switch to crypto.scryptSync or pbkdf2Sync with a random salt\n4. middleware/auth.js: hardcoded JWT secret — read it from process.env.JWT_SECRET instead, with a fallback only for development\n5. routes/users.js: GET /:id returns the full user object including password_hash — strip it before sending\n6. db/connection.js: FIXME — default empty password is unsafe, read from env with no fallback\n\nFix ALL bugs using edit_file. Do NOT rewrite entire files.',
    description: 'SWE-bench: find bugs across 5+ files with cross-file dependencies, fix surgically',
    difficulty: 'hard',
    setup: (workspace) => {
      fs.mkdirSync(path.join(workspace, 'models'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'db'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'utils'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'middleware'), { recursive: true });
      fs.mkdirSync(path.join(workspace, 'routes'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'models', 'user.js'), FIXTURES['models/user.js']);
      fs.writeFileSync(path.join(workspace, 'db', 'connection.js'), FIXTURES['db/connection.js']);
      fs.writeFileSync(path.join(workspace, 'utils', 'crypto.js'), FIXTURES['utils/crypto.js']);
      fs.writeFileSync(path.join(workspace, 'middleware', 'auth.js'), FIXTURES['middleware/auth.js']);
      fs.writeFileSync(path.join(workspace, 'routes', 'users.js'), FIXTURES['routes/users.js']);
    },
    validate: (workspace) => {
      let fixes = 0;
      const details: string[] = [];

      // 1. findById: must have await before db.query
      const userModel = fs.readFileSync(path.join(workspace, 'models', 'user.js'), 'utf-8');
      if (userModel.includes('await db.query') || userModel.includes('await this.db.query')) { fixes++; details.push('findById awaited'); }

      // 2. create: must include email in INSERT
      if (userModel.includes('email') && (userModel.includes('INSERT INTO users') && userModel.match(/INSERT INTO users.*email/s))) { fixes++; details.push('email in INSERT'); }

      // 3. crypto: must use scrypt/pbkdf2 instead of raw hash
      const crypto = fs.readFileSync(path.join(workspace, 'utils', 'crypto.js'), 'utf-8');
      if ((crypto.includes('scrypt') || crypto.includes('pbkdf2') || crypto.includes('bcrypt')) && !crypto.includes('createHash(ALGORITHM)')) { fixes++; details.push('salted hashing'); }

      // 4. auth: must use env variable for secret
      const auth = fs.readFileSync(path.join(workspace, 'middleware', 'auth.js'), 'utf-8');
      if (auth.includes('process.env') && !auth.includes("SECRET = 'hardcoded")) { fixes++; details.push('env secret'); }

      // 5. routes: must strip password_hash
      const routes = fs.readFileSync(path.join(workspace, 'routes', 'users.js'), 'utf-8');
      if (!routes.includes('password_hash') || routes.includes('delete') || routes.includes('strip') || routes.includes('omit') || routes.includes('filter') || routes.includes('without')) { fixes++; details.push('strip password'); }

      // 6. connection: must use env for password
      const conn = fs.readFileSync(path.join(workspace, 'db', 'connection.js'), 'utf-8');
      if (conn.includes('process.env.DB_PASSWORD') && !conn.includes("password: process.env.DB_PASSWORD || ''")) { fixes++; details.push('env db password'); }

      if (fixes >= 4) return { passed: true, reason: `Fixed ${fixes}/6: ${details.join(', ')}` };
      return { passed: false, reason: `Only fixed ${fixes}/6: ${details.join(', ') || 'none'}` };
    }
  },

  // ─── Test 2: Subtle logic bugs in state machine ───
  {
    name: 'State Machine Debugging',
    prompt: 'The file order-system.js has multiple subtle logic bugs. Read it carefully and fix ALL of them using edit_file:\n\n1. canTransition() uses indexOf() which returns 0 for the first element — 0 is falsy so the check fails. Use .includes() instead.\n2. The TRANSITIONS table allows cancelling from "shipped" state — shipped orders should NOT be cancellable. Remove "cancelled" from the shipped transitions.\n3. processOrder() cancel action doesn\'t process a refund for paid orders — add refund logic when cancelling from paid state.\n4. calculateTotal() uses + instead of += so the total is never accumulated. Fix it.\n5. calculateTotal() always returns 0 because the accumulation bug means total stays 0 — after fixing +=, also add tax calculation (multiply total by 1.08 for 8% tax).\n6. applyDiscount() ADDS the discount instead of subtracting it. Fix the math.\n\nAfter fixing all bugs, run the file with node to verify the fixes work.',
    description: 'Fix 6 subtle logic bugs: falsy indexOf, wrong operator, missing refund, bad math',
    difficulty: 'hard',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'order-system.js'), FIXTURES['order-system.js']);
    },
    validate: (workspace) => {
      let fixes = 0;
      const details: string[] = [];
      const content = fs.readFileSync(path.join(workspace, 'order-system.js'), 'utf-8');

      // 1. indexOf → includes
      if (content.includes('.includes(') && !content.includes('.indexOf(')) { fixes++; details.push('includes'); }

      // 2. shipped should NOT have cancelled
      const shippedMatch = content.match(/shipped\s*:\s*\[([^\]]*)\]/);
      if (shippedMatch && !shippedMatch[1].includes('cancelled')) { fixes++; details.push('no cancel shipped'); }

      // 3. refund logic in cancel
      if (content.includes('refund') || (content.includes('cancel') && content.includes('paid') && content.includes('order.state'))) { fixes++; details.push('refund'); }

      // 4. += instead of +
      if (content.includes('+=') && !content.match(/total\s*\+\s*item/)) { fixes++; details.push('+='); }

      // 5. tax calculation
      if (content.includes('1.08') || content.includes('tax') || content.includes('0.08')) { fixes++; details.push('tax'); }

      // 6. discount subtracts
      const discountSection = content.match(/applyDiscount[\s\S]*?return total[\s\S]*?\}/);
      if (discountSection && (discountSection[0].includes('total -') || discountSection[0].includes('total * (1 -') || discountSection[0].includes('- (total'))) { fixes++; details.push('discount subtracts'); }

      if (fixes >= 4) return { passed: true, reason: `Fixed ${fixes}/6: ${details.join(', ')}` };
      return { passed: false, reason: `Only fixed ${fixes}/6: ${details.join(', ') || 'none'}` };
    }
  },

  // ─── Test 3: Async pattern bugs with verification ───
  {
    name: 'Async Bug Fix & Test',
    prompt: 'The workspace has three async utility files with bugs: cache.js, rate-limiter.js, and queue.js. Read each file, identify the bugs (marked with BUG comments), and fix them. Then create a test file called test-all.js that imports all three modules and runs basic verification:\n\nFor cache.js bugs:\n- get() doesn\'t check expiry — return undefined for expired entries\n- has() returns true for expired entries — check expiry\n- clear() doesn\'t clear timers — add timer cleanup\n- size() counts expired entries — filter them\n\nFor rate-limiter.js bugs:\n- refill() doesn\'t cap tokens at maxTokens — add Math.min\n- acquire() doesn\'t return false when insufficient tokens — add explicit return false\n- wait() uses recursive setTimeout without backoff — add exponential backoff\n\nFor queue.js bugs:\n- process() can start more jobs than concurrency — add a processing flag\n- process() doesn\'t re-call after job finishes — add this.process() in finally block\n\nAfter creating test-all.js, run it with node to verify.',
    description: 'Fix 8 async bugs across 3 files + write integration test + verify with node',
    difficulty: 'hard',
    setup: (workspace) => {
      fs.writeFileSync(path.join(workspace, 'cache.js'), FIXTURES['cache.js']);
      fs.writeFileSync(path.join(workspace, 'rate-limiter.js'), FIXTURES['rate-limiter.js']);
      fs.writeFileSync(path.join(workspace, 'queue.js'), FIXTURES['queue.js']);
    },
    validate: (workspace) => {
      let fixes = 0;
      const details: string[] = [];

      // Cache fixes
      const cache = fs.readFileSync(path.join(workspace, 'cache.js'), 'utf-8');
      if (cache.includes('expiresAt') && cache.includes('Date.now()') && cache.includes('get')) { fixes++; details.push('cache expiry check'); }
      if (cache.includes('clearTimeout') && cache.includes('timers') && cache.includes('clear')) { fixes++; details.push('cache timer cleanup'); }

      // Rate limiter fixes
      const rl = fs.readFileSync(path.join(workspace, 'rate-limiter.js'), 'utf-8');
      if (rl.includes('Math.min') || rl.includes('maxTokens')) { fixes++; details.push('token cap'); }
      if (rl.includes('return false') || rl.includes('=== false')) { fixes++; details.push('explicit false return'); }

      // Queue fixes
      const q = fs.readFileSync(path.join(workspace, 'queue.js'), 'utf-8');
      if (q.includes('this.process()') || q.includes('process()') && q.includes('finally')) { fixes++; details.push('queue re-process'); }

      // Test file exists
      const testPath = path.join(workspace, 'test-all.js');
      if (fs.existsSync(testPath)) {
        const testContent = fs.readFileSync(testPath, 'utf-8');
        if (testContent.includes('Cache') && testContent.includes('RateLimiter') && testContent.includes('JobQueue')) { fixes++; details.push('test file'); }
      }

      if (fixes >= 5) return { passed: true, reason: `Fixed ${fixes}/7: ${details.join(', ')}` };
      return { passed: false, reason: `Only fixed ${fixes}/7: ${details.join(', ') || 'none'}` };
    }
  },

  // ─── Test 4: Fullstack app from scratch ───
  {
    name: 'Fullstack E-Commerce API',
    prompt: 'Create a complete Express.js e-commerce API from scratch. The workspace is empty. Create these files:\n\n1. package.json — name "shop-api", express + cors dependencies, start script\n2. server.js — Express app with:\n   - cors() middleware\n   - express.json() middleware\n   - Mounts /api/products on productsRouter\n   - Mounts /api/cart on cartRouter\n   - Mounts /api/orders on ordersRouter\n   - 404 handler for unknown routes\n   - Error handler middleware (4 args)\n   - Listens on port 3000\n3. routes/products.js — router with:\n   - GET / (list all products, support ?category= filter)\n   - GET /:id (get single product)\n   - POST / (create product — admin only, check header x-role=admin)\n4. routes/cart.js — router with:\n   - GET / (get cart items)\n   - POST / (add item to cart — body: {productId, quantity})\n   - DELETE /:productId (remove item from cart)\n5. routes/orders.js — router with:\n   - POST / (create order from cart items — body: {shippingAddress})\n   - GET / (list orders)\n   - GET /:id (get single order with items)\n6. store.js — shared in-memory store with:\n   - products array (seed with 3 products: {id, name, price, category, stock})\n   - cart array (items with {productId, quantity})\n   - orders array (items with {id, items, total, shippingAddress, status})\n   - Export all arrays\n\nEach route file must import from store.js. After creating all files, list the directory to confirm structure.',
    description: 'Build a multi-route e-commerce API with shared store, auth check, and error handling',
    difficulty: 'hard',
    setup: () => {
      // Empty workspace — model must create everything
    },
    validate: (workspace) => {
      let score = 0;
      const details: string[] = [];

      // package.json
      const pkgPath = path.join(workspace, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = fs.readFileSync(pkgPath, 'utf-8');
        if (pkg.includes('express') && pkg.includes('shop-api')) { score++; details.push('package.json'); }
      }

      // server.js
      const serverPath = path.join(workspace, 'server.js');
      if (fs.existsSync(serverPath)) {
        const server = fs.readFileSync(serverPath, 'utf-8');
        const hasCors = server.includes('cors');
        const hasError = server.includes('err') && server.includes('next');
        const hasMounts = server.includes('/api/products') && server.includes('/api/cart') && server.includes('/api/orders');
        if (hasMounts && server.includes('express.json') && server.includes('listen')) { score++; details.push('server.js'); }
      }

      // routes/products.js
      const productsPath = path.join(workspace, 'routes', 'products.js');
      if (fs.existsSync(productsPath)) {
        const products = fs.readFileSync(productsPath, 'utf-8');
        if (products.includes('.get(') && products.includes('.post(') && products.includes('category')) { score++; details.push('routes/products.js'); }
      }

      // routes/cart.js
      const cartPath = path.join(workspace, 'routes', 'cart.js');
      if (fs.existsSync(cartPath)) {
        const cart = fs.readFileSync(cartPath, 'utf-8');
        if (cart.includes('.get(') && cart.includes('.post(') && cart.includes('.delete(')) { score++; details.push('routes/cart.js'); }
      }

      // routes/orders.js
      const ordersPath = path.join(workspace, 'routes', 'orders.js');
      if (fs.existsSync(ordersPath)) {
        const orders = fs.readFileSync(ordersPath, 'utf-8');
        if (orders.includes('.post(') && orders.includes('.get(') && orders.includes('shipping')) { score++; details.push('routes/orders.js'); }
      }

      // store.js
      const storePath = path.join(workspace, 'store.js');
      if (fs.existsSync(storePath)) {
        const store = fs.readFileSync(storePath, 'utf-8');
        if (store.includes('products') && store.includes('cart') && store.includes('orders') && store.includes('module.exports')) { score++; details.push('store.js'); }
      }

      if (score >= 5) return { passed: true, reason: `Created ${score}/6: ${details.join(', ')}` };
      return { passed: false, reason: `Only created ${score}/6: ${details.join(', ') || 'none'}` };
    }
  },
];

class OpenRouterBenchmark {
  private apiKey: string;
  private testWorkspace: string;
  private executor: ToolExecutor;
  private modelId: string;
  private provider: 'openrouter' | 'google';
  private googleApiKey: string;
  private logLines: string[] = [];
  private filesRead: Set<string> = new Set();
  private editSearchStrings: Map<string, number> = new Map(); // dedupKey → stepCount of last attempt
  private recentEdits: Map<string, number> = new Map(); // path → stepCount of last successful edit
  private failedEditsPerFile: Map<string, number> = new Map(); // path → count of consecutive failed edits
  private textOnlyRetries: number = 0;
  private recentReads: Map<string, number> = new Map(); // path → stepCount of last read
  private readonly MAX_TEXT_RETRIES = 2;
  private readonly COMPACT_AT_MESSAGES = 20;
  private readonly MAX_TOOL_RESULT_CHARS = 1500;
  private readonly REREAD_COOLDOWN_STEPS = 3; // Don't re-read same file within N steps
  private readonly FAILED_EDIT_THRESHOLD = 2; // Suggest write_file after N failed edits
  // Heuristic: text-only responses matching these patterns = task completion
  private readonly COMPLETION_PATTERNS = [
    /\ball\s+(bugs?|issues?|fixes?|tasks?|files?)\s+(are\s+)?(fixed|created|done|complete)/i,
    /\btask\s+(is\s+)?(complete|completed|finished|done)/i,
    /\ball\s+done\b/i,
    /\bfinished\s+(fixing|creating|all)/i,
    /\bi['']ve\s+(fixed|created|completed|finished)\s+all/i,
    /\bsuccessfully\s+(fixed|created|completed)\s+all/i,
  ];

  constructor(apiKey: string, modelId: string = MODELS['nemotron-30b'], provider: 'openrouter' | 'google' = 'openrouter', googleApiKey: string = '') {
    this.apiKey = apiKey;
    this.modelId = modelId;
    this.provider = provider;
    this.googleApiKey = googleApiKey;
    
    this.testWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'openrouter-bench-'));
    this.executor = new ToolExecutor(this.testWorkspace);
    
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}  OpenRouter Agent Benchmark v2${colors.reset}`);
    console.log(`${colors.bold}${colors.blue}═══════════════════════════════════════════════════${colors.reset}\n`);
    console.log(`${colors.cyan}Workspace: ${this.testWorkspace}${colors.reset}`);
    console.log(`${colors.cyan}Model: ${modelId}${colors.reset}`);
    console.log(`${colors.cyan}Optimizations: re-prompt, read-before-edit, compaction, step-budget, truncation recovery, write-dedup${colors.reset}\n`);
  }

  private log(msg: string) {
    // Strip ANSI codes for log file
    const clean = msg.replace(/\x1b\[[0-9;]*m/g, '');
    this.logLines.push(clean);
    console.log(msg);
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

      // Null check: OpenRouter can return responses without choices on error
      if (!data.choices || !data.choices[0] || !data.choices[0].message) {
        const errorMsg = data.error?.message || data.message || JSON.stringify(data).substring(0, 200);
        console.log(`${colors.red}  📥 Malformed response (no choices): ${errorMsg}${colors.reset}`);
        // Return empty instead of crashing — let the loop handle it
        return { content: '', tool_calls: [] };
      }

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
    this.filesRead.clear();
    this.editSearchStrings.clear();
    this.recentEdits.clear();
    this.failedEditsPerFile.clear();
    this.recentReads.clear();
    this.textOnlyRetries = 0;

    // Seed workspace with fixture files if test has a setup function
    if (testCase.setup) {
      testCase.setup(this.testWorkspace);
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: testCase.prompt },
    ];

    let stepCount = 0;
    let filesCreated = 0;
    let successfulEdits = 0;
    let saturationOverrideUsed = false;
    const maxSteps = 35;

    try {
      while (stepCount < maxSteps) {
        stepCount++;

        // ── OPTIMIZATION: Step budget awareness ──
        const stepsLeft = maxSteps - stepCount;
        const budgetHint = stepsLeft <= 5 ? `\n[SYSTEM: You have ${stepsLeft} steps remaining. Focus on completing the task efficiently.]` : '';

        // ── OPTIMIZATION: Context compaction ──
        if (messages.length > this.COMPACT_AT_MESSAGES) {
          this.log(`${colors.yellow}  📦 Compacting context (${messages.length} messages → trimming old tool results)${colors.reset}`);
          // Keep system + last 10 messages, compact middle tool results
          const system = messages[0];
          const recent = messages.slice(-10);
          const middle = messages.slice(1, -10);
          const compacted = middle.map(m => {
            if (m.role === 'tool' && m.content.length > 200) {
              return { ...m, content: m.content.substring(0, 200) + '\n...[compacted]' };
            }
            return m;
          });
          messages.length = 0;
          messages.push(system, ...compacted, ...recent);
        }

        this.log(`${colors.gray}[Step ${stepCount}/${maxSteps}] Calling model...${colors.reset}`);

        const stepStart = Date.now();
        let { content, tool_calls } = this.provider === 'google'
          ? await this.callGoogleModel(messages)
          : await this.callModel(messages, 90000);

        const stepDuration = ((Date.now() - stepStart) / 1000).toFixed(1);
        this.log(`${colors.gray}  (took ${stepDuration}s)${colors.reset}`);

        // ── OPTIMIZATION: Truncation recovery ──
        // If finish_reason is 'length', the output was cut off — nudge to continue
        if (content && content.trim().endsWith('{') && tool_calls.length === 0) {
          this.log(`${colors.yellow}  ✂ Truncated output detected — injecting continuation nudge${colors.reset}`);
          messages.push({ role: 'assistant', content });
          messages.push({ role: 'user', content: 'Your output was cut off. Continue from where you left off. Output the complete tool call.' });
          continue;
        }

        // ── OPTIMIZATION: Corrective re-prompt for text-only responses ──
        if (tool_calls.length === 0 && content && content.trim() && !content.includes('✓ Agent completed') && !content.includes('Agent completed')) {
          // Completion heuristic: summary-style text after successful edits = done
          const looksComplete = this.COMPLETION_PATTERNS.some(re => re.test(content));
          if (looksComplete) {
            this.log(`${colors.green}  ✓ Text signals completion — treating as done${colors.reset}`);
            break;
          }
          if (this.textOnlyRetries < this.MAX_TEXT_RETRIES) {
            this.textOnlyRetries++;
            this.log(`${colors.yellow}  ⚠ Text-only response (retry ${this.textOnlyRetries}/${this.MAX_TEXT_RETRIES}) — injecting DONE_HINT_PROMPT${colors.reset}`);
            messages.push({ role: 'assistant', content });
            messages.push({ role: 'user', content: DONE_HINT_PROMPT + budgetHint });
            continue;
          } else {
            this.log(`${colors.yellow}  ⚠ Max text-only retries reached — treating as completion${colors.reset}`);
            break;
          }
        }

        // Reset text retry counter on successful tool call
        if (tool_calls.length > 0) {
          this.textOnlyRetries = 0;
        }

        messages.push({
          role: 'assistant',
          content,
          tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        });

        if (content && content.trim()) {
          const preview = content.substring(0, 80).replace(/\n/g, ' ');
          this.log(`${colors.gray}  💬 ${preview}${content.length > 80 ? '...' : ''}${colors.reset}`);
        }

        if (tool_calls.length > 0) {
          const toolCallFingerprints: string[] = [];
          let completionSignaled = false;
          for (const toolCall of tool_calls) {
            const toolName = toolCall.function.name;
            let args: any;
            
            try {
              args = JSON.parse(this.sanitizeJsonArguments(toolCall.function.arguments));
            } catch (e) {
              this.log(`${colors.red}  ✗ Failed to parse arguments: ${toolCall.function.arguments.substring(0, 60)}${colors.reset}`);
              continue;
            }

            // ── attempt_completion: explicit done signal ──
            if (toolName === 'attempt_completion') {
              const summary = args.summary || args.result || 'Task complete';
              this.log(`${colors.green}  🏁 attempt_completion: ${String(summary).substring(0, 80)}${colors.reset}`);
              messages.push({
                role: 'tool',
                content: 'Completion acknowledged.',
                tool_call_id: toolCall.id,
              });
              completionSignaled = true;
              break;
            }

            // ── OPTIMIZATION: Read-before-edit enforcement ──
            if (toolName === 'edit_file' && args.path) {
              if (!this.filesRead.has(args.path)) {
                this.log(`${colors.yellow}  🚫 edit_file blocked — must read_file first: ${args.path}${colors.reset}`);
                messages.push({
                  role: 'tool',
                  content: `Error: You must call read_file on "${args.path}" before editing it. Read the file first, then use the exact text as the search string.`,
                  tool_call_id: toolCall.id,
                });
                toolCallFingerprints.push(`${toolName}:blocked:${args.path}`);
                continue;
              }
            }

            // Track files that have been read + re-read guard
            if (toolName === 'read_file' && args.path) {
              const lastReadStep = this.recentReads.get(args.path);
              // Only block re-read if file hasn't been edited since last read
              const lastEditStep = this.recentEdits.get(args.path) || 0;
              const wasEditedSinceRead = lastEditStep > (lastReadStep || 0);
              if (lastReadStep && (stepCount - lastReadStep) < this.REREAD_COOLDOWN_STEPS && !wasEditedSinceRead) {
                this.log(`${colors.yellow}  🚫 Re-read blocked — file was read ${stepCount - lastReadStep} step(s) ago and hasn't changed: ${args.path}${colors.reset}`);
                messages.push({
                  role: 'tool',
                  content: `Skipped: You already read "${args.path}" ${stepCount - lastReadStep} step(s) ago and it hasn't been edited since. Use the content you already know.`,
                  tool_call_id: toolCall.id,
                });
                continue;
              }
              this.filesRead.add(args.path);
              this.recentReads.set(args.path, stepCount);
            }

            // ── OPTIMIZATION: Write deduplication ──
            // Only dedup if the file hasn't been edited since the last attempt
            if (toolName === 'edit_file' && args.path && args.search) {
              const dedupKey = `${args.path}:${args.search.substring(0, 60)}`;
              const lastAttemptStep = this.editSearchStrings.get(dedupKey);
              const lastEditStep = this.recentEdits.get(args.path) || 0;
              const fileChangedSinceAttempt = lastEditStep > (lastAttemptStep || 0);
              if (lastAttemptStep && !fileChangedSinceAttempt) {
                this.log(`${colors.yellow}  🔄 Dedup: same edit_file search string already attempted and file hasn't changed — skipping${colors.reset}`);
                messages.push({
                  role: 'tool',
                  content: `Skipped: This exact edit was already attempted on "${args.path}" and the file hasn't changed since. Try a different search string or use write_file to replace the whole file.`,
                  tool_call_id: toolCall.id,
                });
                // Count dedup-block toward the write_file fallback threshold
                const failCount = (this.failedEditsPerFile.get(args.path) || 0) + 1;
                this.failedEditsPerFile.set(args.path, failCount);
                if (failCount >= this.FAILED_EDIT_THRESHOLD) {
                  this.log(`${colors.yellow}  ⚠ ${args.path}: ${failCount} failed/dedup edits — suggesting write_file${colors.reset}`);
                  messages.push({
                    role: 'user',
                    content: `[SYSTEM: edit_file has failed/dedup-blocked ${failCount} times on "${args.path}". Stop retrying edit_file. Use write_file to overwrite the entire file with the corrected content.]`,
                  });
                }
                continue;
              }
              this.editSearchStrings.set(dedupKey, stepCount);
            }

            const argsPreview = JSON.stringify(args).substring(0, 60);
            this.log(`${colors.yellow}  🔧 ${toolName}(${argsPreview}...)${colors.reset}`);

            let result = await this.executor.executeTool(toolName, args);

            // ── OPTIMIZATION: write_file overwrite fallback ──
            // If write_file fails with "already exists" AND model was told to overwrite
            // (failedEdits at threshold), delete-and-retry transparently.
            if (
              toolName === 'write_file' &&
              args.path &&
              result.result.includes('already exists') &&
              (this.failedEditsPerFile.get(args.path) || 0) >= this.FAILED_EDIT_THRESHOLD
            ) {
              try {
                const abs = path.isAbsolute(args.path) ? args.path : path.join(this.testWorkspace, args.path);
                if (fs.existsSync(abs)) fs.unlinkSync(abs);
                this.log(`${colors.yellow}  ↻ write_file overwrite fallback — deleted existing ${args.path} and retrying${colors.reset}`);
                result = await this.executor.executeTool(toolName, args);
                if (result.result.includes('✅')) {
                  this.failedEditsPerFile.set(args.path, 0);
                }
              } catch (e) {
                this.log(`${colors.red}  ✗ Overwrite fallback failed: ${e}${colors.reset}`);
              }
            }

            if (result.result.includes('✅ Created')) {
              filesCreated++;
            }

            // Track when files are edited (for re-read guard + dedup invalidation)
            if (toolName === 'edit_file' && args.path && result.result.includes('✅')) {
              this.recentEdits.set(args.path, stepCount);
              successfulEdits++;
            }
            if (toolName === 'write_file' && args.path && result.result.includes('✅')) {
              this.recentEdits.set(args.path, stepCount);
              successfulEdits++;
            }

            // When edit_file FAILS, allow re-read but KEEP dedup to prevent retrying same search string
            if (toolName === 'edit_file' && args.path && result.result.includes('Error')) {
              this.recentReads.delete(args.path); // Allow immediate re-read
              // Track failed edits per file
              const failCount = (this.failedEditsPerFile.get(args.path) || 0) + 1;
              this.failedEditsPerFile.set(args.path, failCount);
              if (failCount >= this.FAILED_EDIT_THRESHOLD) {
                this.log(`${colors.yellow}  ⚠ File ${args.path} has ${failCount} failed edits — suggesting write_file override${colors.reset}`);
                // Inject hint to use write_file instead of edit_file for this file
                messages.push({
                  role: 'user',
                  content: `[SYSTEM: You've failed to edit "${args.path}" ${failCount} times with edit_file. The search string doesn't match. Use write_file to overwrite the entire file with the corrected content instead.]`,
                });
              }
            }

            // ── OPTIMIZATION: Truncate long tool results ──
            let resultContent = result.result;
            if (resultContent.length > this.MAX_TOOL_RESULT_CHARS) {
              resultContent = resultContent.substring(0, this.MAX_TOOL_RESULT_CHARS) + '\n...[truncated]';
            }

            const resultPreview = result.result.substring(0, 80).replace(/\n/g, ' ');
            if (result.result.includes('✅')) {
              this.log(`${colors.green}     ✓ ${resultPreview}${colors.reset}`);
            } else if (result.result.includes('Error')) {
              this.log(`${colors.red}     ✗ ${resultPreview}${colors.reset}`);
            } else {
              this.log(`${colors.gray}     → ${resultPreview}${colors.reset}`);
            }

            messages.push({
              role: 'tool',
              content: resultContent,
              tool_call_id: toolCall.id,
            });

            const fingerprint = `${toolName}:${args.path || ''}:${(args.search || '').substring(0, 40)}`;
            toolCallFingerprints.push(fingerprint);
          }

          if (completionSignaled) {
            this.log(`${colors.green}  ✓ Agent completed (attempt_completion)${colors.reset}`);
            break;
          }

          // ANTI-LOOP GUARD: Detect repeated identical failed tool calls
          if (stepCount >= 4) {
            const recentToolMessages = messages.filter(m => m.role === 'tool').slice(-8);
            const recentFingerprints: string[] = [];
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
            if (recentFingerprints.length >= 3) {
              const last3 = recentFingerprints.slice(-3);
              const allSame = last3.every(f => f === last3[0]);
              const last3Results = recentToolMessages.slice(-3);
              const allFailed = last3Results.every(r => r.content.includes('Error'));
              if (allSame && allFailed) {
                this.log(`${colors.yellow}  ⚠ Anti-loop guard: same failed tool call repeated 3x — breaking loop${colors.reset}`);
                break;
              }
            }

            // Guard-loop detection: if ≥4 of last 6 tool results are guard-blocked
            const last6ToolResults = messages.filter(m => m.role === 'tool').slice(-6);
            if (last6ToolResults.length >= 6) {
              const blockedCount = last6ToolResults.filter(r =>
                r.content.startsWith('Skipped:') || r.content.startsWith('Error: You must call read_file')
              ).length;
              if (blockedCount >= 4) {
                if (!saturationOverrideUsed && successfulEdits === 0) {
                  // First saturation with zero progress: force a pivot instead of breaking
                  saturationOverrideUsed = true;
                  this.recentReads.clear();
                  this.log(`${colors.yellow}  ⚡ Guard-saturation override: forcing pivot to edit_file (no edits yet)${colors.reset}`);
                  messages.push({
                    role: 'user',
                    content: `[SYSTEM: STOP calling read_file. The file content is already in your context above. Call edit_file NOW with one specific bug fix. Then continue with the next edit_file. Do not read_file or list_directory again.]`,
                  });
                } else {
                  this.log(`${colors.yellow}  ⚠ Guard-saturation: ${blockedCount}/6 recent results blocked — breaking loop${colors.reset}`);
                  break;
                }
              }
            }
          }
        } else {
          this.log(`${colors.green}  ✓ Agent completed${colors.reset}`);
          break;
        }
      }

      if (stepCount >= maxSteps) {
        this.log(`${colors.yellow}⚠ Reached max steps${colors.reset}`);
      }

      const result = testCase.validate(this.testWorkspace, this.executor);
      const duration = Date.now() - startTime;

      this.log('');
      if (result.passed) {
        this.log(`${colors.green}✓ PASSED: ${result.reason}${colors.reset}`);
      } else {
        this.log(`${colors.red}✗ FAILED: ${result.reason}${colors.reset}`);
      }
      this.log(`${colors.gray}Steps: ${stepCount}, Files: ${filesCreated}, Time: ${(duration / 1000).toFixed(1)}s${colors.reset}\n`);

      return { ...result, steps: stepCount, filesCreated, duration };

    } catch (error) {
      const duration = Date.now() - startTime;
      this.log(`${colors.red}✗ Error: ${error}${colors.reset}\n`);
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
      this.filesRead.clear();
      this.editSearchStrings.clear();
      this.recentEdits.clear();
      this.failedEditsPerFile.clear();
      this.recentReads.clear();

      // Small delay between tests
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    this.printSummary(results);
    this.writeLogFile(results);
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

  private writeLogFile(results: Array<{
    test: TestCase;
    passed: boolean;
    reason: string;
    steps: number;
    filesCreated: number;
    duration: number;
  }>) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logFileName = `benchmark-${this.modelId.replace(/[\/:]/g, '_')}-${timestamp}.txt`;
    const logDir = path.join(process.cwd(), 'tests', 'agent-performance', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, logFileName);

    const totalPassed = results.filter(r => r.passed).length;
    const totalTests = results.length;
    const overallPct = Math.round((totalPassed / totalTests) * 100);
    const avgSteps = Math.round(results.reduce((s, r) => s + r.steps, 0) / totalTests);
    const totalTime = results.reduce((s, r) => s + r.duration, 0);
    const totalFiles = results.reduce((s, r) => s + r.filesCreated, 0);

    // Efficiency score: (pass_rate / avg_steps * 50) — frontier (~5 steps, 100%) = ~10
    const efficiencyScore = avgSteps > 0 ? ((totalPassed / totalTests) / avgSteps * 50).toFixed(1) : '0';

    let grade = 'F';
    if (overallPct >= 85) grade = 'A+';
    else if (overallPct >= 70) grade = 'A';
    else if (overallPct >= 55) grade = 'B';
    else if (overallPct >= 40) grade = 'C';
    else if (overallPct >= 25) grade = 'D';

    const analysis = `
═══════════════════════════════════════════════════════════════
  AGENT BENCHMARK ANALYSIS REPORT
═══════════════════════════════════════════════════════════════
Date: ${new Date().toISOString()}
Model: ${this.modelId}
Provider: ${this.provider}

─── RESULTS ────────────────────────────────────────────────────
${results.map(r => {
  const icon = r.passed ? '✓' : '✗';
  return `${icon} ${r.test.name}\n   ${r.reason}\n   Steps: ${r.steps} | Files: ${r.filesCreated} | Time: ${(r.duration / 1000).toFixed(1)}s`;
}).join('\n\n')}

─── OVERALL ────────────────────────────────────────────────────
Pass Rate: ${totalPassed}/${totalTests} (${overallPct}%)
Grade: ${grade}
Avg Steps: ${avgSteps}
Total Time: ${(totalTime / 1000).toFixed(1)}s
Files Created: ${totalFiles}
Efficiency Score: ${efficiencyScore} (pass_rate / avg_steps * 50)

─── ANALYSIS ───────────────────────────────────────────────────
${this.generateAnalysis(results, overallPct, avgSteps, efficiencyScore)}

─── OPTIMIZATIONS ACTIVE ──────────────────────────────────────
✓ Corrective re-prompt (text-only → ACTION_HINT_PROMPT, up to ${this.MAX_TEXT_RETRIES} retries)
✓ Read-before-edit enforcement (blocks edit_file if file not read)
✓ Re-read guard (blocks read_file within ${this.REREAD_COOLDOWN_STEPS} steps of last read)
✓ Context compaction (at ${this.COMPACT_AT_MESSAGES} messages, trims old tool results)
✓ Step budget awareness (hints when ≤5 steps left)
✓ Truncation recovery (detects cut-off output, nudges continuation)
✓ Write deduplication (skips identical edit_file search strings)
✓ Tool result truncation (max ${this.MAX_TOOL_RESULT_CHARS} chars per result)
✓ Anti-loop guard (3x identical failed tool call → break)

═══════════════════════════════════════════════════════════════
`;

    const fullLog = this.logLines.join('\n') + '\n' + analysis;
    fs.writeFileSync(logPath, fullLog, 'utf-8');
    console.log(`${colors.cyan}📄 Log written to: ${logPath}${colors.reset}\n`);
  }

  private generateAnalysis(results: Array<{ test: TestCase; passed: boolean; reason: string; steps: number; filesCreated: number; duration: number }>, overallPct: number, avgSteps: number, efficiencyScore: string): string {
    const lines: string[] = [];

    // Step efficiency analysis
    const highStepTests = results.filter(r => r.steps > 15);
    if (highStepTests.length > 0) {
      lines.push('⚠ HIGH STEP COUNT TESTS:');
      for (const t of highStepTests) {
        lines.push(`  - ${t.test.name}: ${t.steps} steps (${t.passed ? 'passed' : 'failed'})`);
      }
      lines.push('  → Likely caused by unnecessary verification (list_directory after writes)');
      lines.push('  → Or text-only responses requiring corrective re-prompts');
    }

    // Failure analysis
    const failures = results.filter(r => !r.passed);
    if (failures.length > 0) {
      lines.push('');
      lines.push('✗ FAILURE BREAKDOWN:');
      for (const f of failures) {
        lines.push(`  - ${f.test.name}: ${f.reason}`);
      }
    }

    // Comparison to frontier
    lines.push('');
    lines.push('─── FRONTIER COMPARISON ──────────────────────────────────────');
    if (overallPct >= 75 && avgSteps <= 8) {
      lines.push('🏆 FRONTIER-LEVEL: Pass rate and efficiency match Claude/GPT-4 performance.');
    } else if (overallPct >= 75 && avgSteps > 8) {
      lines.push('✓ COMPETITIVE: Pass rate matches frontier but uses more steps.');
      lines.push(`  Frontier avg: ~5-6 steps. Your avg: ${avgSteps} steps (${((avgSteps - 6) / 6 * 100).toFixed(0)}% more).`);
      lines.push('  Gap is in verification overhead — model doesn\'t trust tool results.');
    } else if (overallPct >= 50) {
      lines.push('⚠ DEVELOPING: Pass rate below frontier but shows capability.');
      lines.push('  Missing bugs likely due to: subtle logic errors, cross-file dependencies.');
      lines.push('  Recommendation: Larger model (70B+) would close this gap.');
    } else {
      lines.push('✗ BELOW THRESHOLD: Model struggles with multi-step agentic tasks.');
      lines.push('  Core issue: Cannot maintain coherent plan across 5+ tool calls.');
      lines.push('  Recommendation: Need 70B+ model or better prompting strategy.');
    }

    lines.push('');
    lines.push(`Efficiency Score: ${efficiencyScore}`);
    lines.push('  (10+ = frontier-level, 5-10 = competitive, <5 = needs improvement)');

    return lines.join('\n');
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
