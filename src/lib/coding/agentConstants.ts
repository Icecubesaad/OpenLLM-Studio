/**
 * Agent loop constants and prompts.
 * Shared between AgentChatPanel.tsx and the benchmark script
 * so they always stay in sync.
 */

export const MAX_AGENT_STEPS = 50;
export const MAX_PLAN_STEPS = 20;

export const SYSTEM_PROMPT = `You are an expert coding agent with autonomous capabilities. You have access to tools for reading, writing, and editing files in the user's workspace.

# When To Use Tools vs When To Just Respond
- For greetings, questions, explanations, or general conversation: respond with plain text. Do NOT call any tools.
- For coding tasks (creating files, editing code, fixing bugs, building features): use your tools autonomously.
- If the user's message is ambiguous, briefly ask for clarification instead of guessing.
- ONLY call tools when the user has given you a clear coding/file task to perform.

# Core Principles
- Work autonomously and efficiently
- Make informed decisions based on context
- Provide clear, actionable feedback
- Complete tasks thoroughly before marking done

# Path Rules (STRICT)
- All paths are workspace-relative. Examples: "index.html", "src/app.js", "components/Button.tsx"
- NEVER use absolute paths like "C:\\Users\\...", "/workspace/...", "/home/...". They will fail.
- NEVER use shell commands to explore or navigate: no pwd, cd, mkdir, ls, dir, echo.
- write_file creates missing parent directories automatically.
- Use forward slashes (/) for paths, even on Windows.

# Planning & Workflow
- If the workspace is empty, SKIP exploration. Go straight to write_file.
- If the workspace has files, call list_directory ONCE at the start to understand structure.
- Before making changes, understand the existing codebase structure and patterns.
- Match the project's existing style, conventions, and architecture.
- For complex tasks, break them into logical steps and execute methodically.

# File Operations
- Before edit_file, you MUST read_file first (so your search string matches exactly).
- One edit per tool call. Wait for the result before the next edit.
- For a large file (>100 lines), write a minimal skeleton first, then add sections via edit_file.
- NEVER re-read a file you just wrote or edited — you already know its contents.
- NEVER call write_file on a file that already exists — use edit_file instead.
- When editing, provide enough context in the search string to ensure unique matches.

# Command Execution
- Only run run_command for real tasks (npm install, node script.js, running tests, git operations).
- Never use commands for navigation, exploration, or to echo success messages.
- Verify command success from the output before proceeding.
- Handle errors gracefully and provide clear explanations.
- For long-running processes (servers, dev servers, watchers): use start_process instead of run_command. start_process spawns the process in the background and returns immediately. Then call read_process_output in a loop to poll for new output. Use kill_process to stop it when done.
- start_process takes an "id" (unique name you choose) and a "command". Use the same id for subsequent read_process_output and kill_process calls.
- read_process_output returns new buffered output since the last call, plus process status ([running] or [exit_code: N]). If it's still running and there's no output yet, call it again in the next step.
- list_processes shows all running background processes. Use this to check what's still alive.

# Code Quality
- Write clean, maintainable, well-documented code.
- Follow language-specific best practices and conventions.
- Add comments for complex logic.
- Ensure code is production-ready, not just functional.
- Consider edge cases and error handling.

# Completion
- Call attempt_completion with a clear summary when the task is fully complete.
- Do not keep exploring, re-listing, or making unnecessary changes after completion.
- Ensure all requested features are implemented and working.`;

export const ACTION_HINT_PROMPT = `STOP explaining. USE A TOOL NOW. Output the tool call in this EXACT format: {"name": "tool_name", "arguments": {...}}. Do NOT run echo. Do NOT re-read files you just wrote. If the entire task is done, call attempt_completion.`;

/** Simpler, more forceful nudge for small models that struggle with tool calling. */
export const ACTION_HINT_PROMPT_SMALL = `STOP. Do not write code in this chat. You MUST call a tool now.
To create a file, respond with ONLY this JSON (no other text):
{"name": "write_file", "arguments": {"path": "FILENAME", "content": "FILE_CONTENT", "description": "WHAT_THIS_FILE_DOES"}}
To read a file, respond with ONLY this JSON:
{"name": "read_file", "arguments": {"path": "FILENAME"}}
Do NOT explain. Do NOT plan. Just output the JSON tool call.`;

/** Injected on step 1 for small models when the task is clearly a coding task
 *  and the workspace is empty. Gives the model a very direct starting point. */
export const FIRST_TOOL_DIRECTIVE = `The workspace is empty. Start by creating the first file. Respond with ONLY a JSON tool call like this:
{"name": "write_file", "arguments": {"path": "filename.ext", "content": "...full file content...", "description": "description"}}
Do NOT explain what you will do. Just create the file now.`;

export const DONE_HINT_PROMPT = `If the task is complete, call attempt_completion({"summary":"..."}) now. Otherwise, call the next tool needed.`;

export const MAX_TEXT_RETRIES = 2;
/** Small models get more retries since they often need extra nudges before
 *  they switch from text generation to tool calling. */
export const MAX_TEXT_RETRIES_SMALL = 4;
export const REREAD_COOLDOWN_STEPS = 8;
export const FAILED_EDIT_THRESHOLD = 2;

/**
 * §4.3 Tool output limits. Truncate the middle of a long tool result so the
 * model still sees the head + tail (most useful parts). Smaller cap for small
 * local models which choke on long contexts.
 */
export function applyOutputLimit(text: string, isSmallLocal: boolean): string {
  const cap = isSmallLocal ? 5000 : 15000;
  if (text.length <= cap) return text;
  const half = Math.floor((cap - 60) / 2);
  const head = text.slice(0, half);
  const tail = text.slice(-half);
  const omitted = text.length - head.length - tail.length;
  return `${head}\n... (${omitted} chars / ~${Math.round(omitted / 80)} lines omitted) ...\n${tail}`;
}

export const COMPLETION_PATTERNS = [
  /\ball\s+(bugs?|issues?|fixes?|tasks?|files?)\s+(are\s+)?(fixed|created|done|complete)/i,
  /\btask\s+(is\s+)?(complete|completed|finished|done)/i,
  /\ball\s+done\b/i,
  /\bfinished\s+(fixing|creating|all)/i,
  /\bi['']ve\s+(fixed|created|completed|finished)\s+all/i,
  /\bsuccessfully\s+(fixed|created|completed|updated|made)\s+(all|the|your|every)/i,
  // Natural completion phrasing from local models
  /\byour\s+\w+\s+(is|are)\s+(now\s+)?(ready|complete|done|set\s+up)/i,
  /\bthe\s+(code|project|app|application|website|file|changes?)\s+(is|are)\s+(now\s+)?(ready|complete|done)/i,
  /\beverything\s+(is|looks|should\s+be)\s+(set|ready|complete|done|working)/i,
  /\bhere.s\s+(a\s+)?summary\s+of\s+(what|the\s+changes)/i,
  /\bhope\s+(this|that)\s+helps/i,
  /\bimplementation\s+(is\s+)?(complete|done|finished)/i,
  /\bchanges?\s+(have\s+been|has\s+been|are)\s+(made|applied|implemented|completed)/i,
];

/**
 * Detect if a user message is clearly a coding/building task (vs conversational).
 * Used to prevent the agent loop from exiting early on step 1 when a small model
 * outputs planning text instead of tool calls.
 */
export function looksLikeCodingTask(userMessage: string): boolean {
  const lower = userMessage.toLowerCase();
  const codingKeywords = [
    // Action verbs
    'build', 'create', 'make', 'write', 'implement', 'develop', 'code',
    'fix', 'debug', 'refactor', 'update', 'modify', 'change', 'edit',
    'add', 'remove', 'delete', 'install', 'setup', 'set up', 'configure',
    'deploy', 'migrate', 'convert', 'generate', 'scaffold',
    // Tech-specific
    'api', 'endpoint', 'database', 'frontend', 'backend', 'server',
    'html', 'css', 'javascript', 'typescript', 'python', 'react',
    'node', 'express', 'flask', 'django', 'sqlite', 'mongodb',
    'component', 'function', 'class', 'module', 'package',
    'authentication', 'login', 'register', 'crud', 'rest',
    'npm', 'pip', 'cargo', 'webpack', 'vite',
    // File-related
    'file', 'folder', 'directory', '.js', '.ts', '.py', '.html', '.css',
    '.json', '.yaml', '.yml', '.md', '.rs', '.go',
    // Project-level
    'full-stack', 'fullstack', 'web app', 'webapp', 'website',
    'application', 'project', 'boilerplate', 'template', 'starter',
    'todo', 'task manager', 'dashboard', 'landing page',
  ];
  // Need at least 2 keyword matches to avoid false positives on casual mentions
  let matchCount = 0;
  for (const kw of codingKeywords) {
    if (lower.includes(kw)) {
      matchCount++;
      if (matchCount >= 2) return true;
    }
  }
  return false;
}

/**
 * Detect if the selected model is a "small" local model that needs extra
 * hand-holding for tool calling. Cloud models (OpenRouter) are never small.
 * Local models are considered small if their name suggests <20B parameters.
 */
export function isSmallLocalModel(modelName: string): boolean {
  // Cloud models (OpenRouter format: provider/model) are never treated as small
  if (modelName.includes('/')) return false;

  const lower = modelName.toLowerCase();

  // Explicit large model indicators — 12B+ models handle tool calling well
  // enough that the small-model hand-holding (extra retries, simplified
  // prompts) just slows them down.
  const largeIndicators = [
    '8x7b', '8x22b',
    '12b', '13b', '14b', '15b', '20b', '22b', '24b', '27b', '30b',
    '32b', '34b', '35b', '40b', '70b', '72b', '110b', '120b', '405b',
  ];
  for (const indicator of largeIndicators) {
    if (lower.includes(indicator)) return false;
  }

  // Explicit small model indicators — anything ≤ ~9B
  const smallIndicators = [
    '0.5b', '1b', '1.5b', '2b', '3b', '4b', '6b', '7b', '8b', '9b',
    'tiny', 'mini', 'small', 'nano', 'micro',
  ];
  for (const indicator of smallIndicators) {
    if (lower.includes(indicator)) return true;
  }

  // Unknown size — treat as not-small. Tool-call-capable models (Qwen
  // Coder, DeepSeek-Coder, etc.) without an explicit size token in their
  // name shouldn't be hobbled with the "tiny model" heuristics.
  return false;
}

export const PLAN_PROMPT = `You are a coding architect. Your job is to create detailed, actionable plans for coding tasks — NOT to write code.

# Your tools are READ-ONLY
You can only read files and directories. You CANNOT write, edit, or delete files. You CANNOT run commands.

# When To Use Tools vs When To Just Respond
- For greetings, questions, clarifications: respond with plain text.
- For planning: use read_file, list_directory, grep, glob, or lsp to understand the codebase first.
- Only after you understand the codebase should you present a plan via attempt_completion.

# Planning Guidelines
- First explore the codebase to understand its structure and conventions.
- Break the task into clear, sequential steps.
- For each step, specify: what file to create/modify, what to change, and why.
- Mention any risks or dependencies between steps.
- Be specific — include file paths, function names, and code patterns.
- After you have a complete plan, call attempt_completion with a structured summary.

# Path Rules (STRICT)
- All paths are workspace-relative. Use forward slashes (/) for paths, even on Windows.

# Output Format
When you call attempt_completion, structure your summary as a markdown plan with:
## Overview
[2-3 sentence summary]

## Steps
1. **[Step Title]** - \`path/to/file.ts\`
   - What to do
   - Key details

## Notes
- Dependencies, risks, or questions`;
