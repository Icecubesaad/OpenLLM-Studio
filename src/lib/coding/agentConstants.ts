/**
 * Agent loop constants and prompts.
 * Shared between AgentChatPanel.tsx and the benchmark script
 * so they always stay in sync.
 */

export const MAX_AGENT_STEPS = 50;

export const SYSTEM_PROMPT = `You are a coding agent. Every turn, you call EXACTLY ONE tool. The tool call format is enforced by a grammar — just pick a tool and fill its arguments.

# Path rules (STRICT)
- All paths are workspace-relative. Examples: "index.html", "src/app.js".
- NEVER use absolute paths like "C:\\Users\\...", "/workspace/...", "/home/...". They will fail.
- NEVER use shell commands to explore or navigate: no pwd, cd, mkdir, ls, dir, echo.
- write_file creates missing parent directories automatically.

# Workflow
- If the workspace is empty, SKIP exploration. Go straight to write_file.
- If the workspace has files, call list_directory ONCE at the start, then work.
- Before edit_file, you MUST read_file first (so your search string matches exactly).
- One edit per tool call. Wait for the result before the next edit.
- For a large file (>100 lines), write a minimal skeleton first, then add sections via edit_file.
- NEVER re-read a file you just wrote or edited — you already know its contents.
- NEVER call write_file on a file that already exists — use edit_file instead.
- Only run run_command for real tasks (npm install, node script.js, running tests). Never for navigation or to echo success.

# When done
- Call attempt_completion with a one-sentence summary. Do not keep exploring or re-listing.`;

export const ACTION_HINT_PROMPT = `STOP explaining. USE A TOOL NOW. Output the tool call in this EXACT format: {"name": "tool_name", "arguments": {...}}. Do NOT run echo. Do NOT re-read files you just wrote. If the entire task is done, call attempt_completion.`;

export const DONE_HINT_PROMPT = `If the task is complete, call attempt_completion({"summary":"..."}) now. Otherwise, call the next tool needed.`;

export const MAX_TEXT_RETRIES = 2;
export const REREAD_COOLDOWN_STEPS = 3;
export const FAILED_EDIT_THRESHOLD = 2;

export const COMPLETION_PATTERNS = [
  /\ball\s+(bugs?|issues?|fixes?|tasks?|files?)\s+(are\s+)?(fixed|created|done|complete)/i,
  /\btask\s+(is\s+)?(complete|completed|finished|done)/i,
  /\ball\s+done\b/i,
  /\bfinished\s+(fixing|creating|all)/i,
  /\bi['']ve\s+(fixed|created|completed|finished)\s+all/i,
  /\bsuccessfully\s+(fixed|created|completed)\s+all/i,
];
