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
- If you are asked to implement a plan step-by-step, FIRST call todowrite with a checklist of the implementation steps to track your progress.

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
- Windows PowerShell Constraints: You are running in PowerShell. NEVER use \`&&\` to chain commands. It is unsupported and will fail. Use \`;\` instead to separate commands (e.g. \`npm install; npm run build\`).
- For long-running processes (servers, dev servers, watchers): use start_process instead of run_command. start_process spawns the process in the background and returns immediately.
- start_process takes an "id" (unique name you choose) and a "command". Use the same id for subsequent read_process_output and kill_process calls.
- DO NOT poll read_process_output in an endless loop. Call read_process_output ONCE after starting the server to check for immediate crash errors. If the process is still \`[running]\`, assume it has started successfully and move on to your next task! Do not get stuck waiting for it.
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

# Your tools
You have READ-ONLY tools (read_file, list_directory, grep, glob, search_code) plus write_file for saving plans only, and todowrite for tracking progress.
You CANNOT edit existing files, delete files, or run commands.

# Workflow (follow this exact order)
1. Call todowrite with a checklist of what you need to explore. Track your progress. Do NOT use todowrite to list implementation steps or coding tasks.
2. Explore the codebase with read_file, list_directory, grep, or glob.
3. Use write_file to save your plan to "plan.md" in the workspace root.
4. Call attempt_completion with a brief one-line summary of what the plan covers.

# plan.md Format
Start with "# [Short Plan Name]" on the first line. The heading text becomes the title — keep it short (3-6 words).
You MUST use EXACTLY the following Markdown headers. Do NOT use generic sections like "Overview" or "Implementation Steps".

## Goal
Brief description of the problem and background context.

## User Review Required
Document anything that requires user review or feedback, for example, breaking changes or significant design decisions. Use github alerts (> [!IMPORTANT] / > [!WARNING]) to highlight critical items.

## Proposed Changes
Group files by component (e.g., package, feature area, dependency layer) and order logically (dependencies first). Separate components with horizontal rules. For specific files, Use [MODIFY], [NEW], and [DELETE] to demarcate files. Example:
### [Component Name]
Summary of what will change in this component.
#### [MODIFY] path/to/file.ts
#### [NEW] path/to/newfile.ts

## Verification Plan
Summary of how you will verify that your changes have the desired effects (e.g. automated tests, manual testing).

# todowrite format
Pass items separated by newlines with checkbox prefixes.
Example:
[ ] Explore project structure
[ ] Identify frontend files
[ ] Analyze caching strategies`;
