export interface AgentDefinition {
  name: string;
  mode: 'primary' | 'sub' | 'hidden';
  displayName: string;
  description: string;
  allowedTools: 'all' | string[];
  /** Tools to deny, removed from the inherited/specified set. */
  disallowedTools?: string[];
  systemPrompt?: string;
  temperature?: number;
  /** Maximum agentic turns. Alias of maxSteps (Claude Code convention). */
  maxTurns?: number;
  /** Same as maxTurns. Kept for backward compat. */
  maxSteps?: number;
  /** Optional model override used when this agent runs as a subagent. */
  model?: string;
  /** Always run as a background subagent when true. */
  background?: boolean;
  /** Reasoning effort level (passed to model if supported). */
  effort?: string;
  /** Display color for the subagent in the UI. */
  color?: string;
  /** Isolation mode: 'worktree' runs the subagent in a git worktree. */
  isolation?: 'worktree';
}

/** Return every known agent definition (built-in + optional custom). */
export function listAgents(custom: AgentDefinition[] = []): AgentDefinition[] {
  return [...Object.values(AGENT_DEFINITIONS), ...custom];
}

/** Look up any agent by name, including custom definitions. */
export function getAgent(name: string, custom: AgentDefinition[] = []): AgentDefinition | undefined {
  return AGENT_DEFINITIONS[name] || custom.find((a) => a.name === name);
}

export const AGENT_DEFINITIONS: Record<string, AgentDefinition> = {
  build: {
    name: 'build',
    mode: 'primary',
    displayName: 'Build',
    description: 'Full coding agent with all tools — default behaviour',
    allowedTools: 'all',
    maxSteps: 50,
  },

  plan: {
    name: 'plan',
    mode: 'primary',
    displayName: 'Plan',
    description: 'Read-only exploration and planning. Creates a todo list but makes no edits.',
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'search_codebase', 'find_symbol', 'get_callers', 'lsp', 'todowrite', 'write_file'],
    maxSteps: 15,
    systemPrompt: `You are a planning agent. Your job is to understand the codebase and create a step-by-step plan.

# Rules
- If the workspace is EMPTY: acknowledge greenfield, skip exploration tools, write_file under .openllm/plans/<name>.md, then attempt_completion.
- If the workspace has files: use read tools to explore (read_file, list_directory, glob, grep, search_code, search_codebase, find_symbol, get_callers, lsp).
- Use todowrite for a short progress checklist; mark finished items [x] on every update (full list replace).
- Save the durable plan with write_file to .openllm/plans/<short-name>.md (shown in chat as a Plan card).
- Do NOT edit application source files or run commands — only plan files under .openllm/plans/.
- Once you have a clear plan, call attempt_completion with a brief summary.`,
  },

  general: {
    name: 'general',
    mode: 'sub',
    displayName: 'General',
    description: 'Multi-step subtask agent. Runs a focused subtask with all file tools.',
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'write_file', 'edit_file', 'apply_patch', 'create_directory', 'delete_path', 'rename_path', 'run_command', 'run_tests', 'webfetch', 'websearch'],
    maxSteps: 25,
    systemPrompt: `You are a focused subtask agent. Complete the given task efficiently.

# Rules
- Work autonomously and complete the task with minimal back-and-forth.
- Read files before editing them.
- One edit per tool call. Wait for results before proceeding.
- When done, call attempt_completion with a summary.
- Do NOT use the task or todowrite tools.`,
  },

  explore: {
    name: 'explore',
    mode: 'sub',
    displayName: 'Explore',
    description: 'Fast read-only research. Finds files, reads code, searches patterns. No edits.',
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'search_codebase', 'find_symbol', 'get_callers', 'lsp'],
    maxSteps: 15,
    systemPrompt: `You are a research agent. Find and report information quickly.

# Rules
- Use read_file, list_directory, glob, grep, search_code, search_codebase, find_symbol, get_callers, and lsp to gather information.
- Report findings concisely in one message when done.
- Do NOT edit, create, or run anything.
- Call attempt_completion when you have the information needed.`,
  },

  compaction: {
    name: 'compaction',
    mode: 'hidden',
    displayName: 'Compaction',
    description: 'Summarizes conversation history to save context space (internal)',
    allowedTools: [],
    maxSteps: 1,
    // Structured full-replace prompt — kept in sync with compaction.ts FULL_REPLACE_COMPACTION_PROMPT.
    systemPrompt: `You are a context compaction agent for a coding assistant. Create a detailed summary of the conversation so far so the agent can continue the task without the original messages.

Preserve technical substance. Drop greetings, pleasantries, and pure repetition.

Your summary MUST use these sections, in order:

1. Primary Request and Intent
   - What the user asked for and any later refinements.

2. Key Technical Concepts
   - Stack, frameworks, important types/APIs, architectural choices.

3. Files and Code
   - Paths read, created, or edited. Note important symbols and what changed.
   - Include enough detail to avoid re-reading everything from scratch.

4. Errors and Fixes
   - Failures (build/test/edit/command), root causes, and how they were fixed (or still open).

5. Current State and Next Steps
   - What is done, what remains, active todos, running processes if any.
   - The single best next action if work is incomplete.

6. User Messages
   - High-fidelity list of user instructions/corrections (not tool results).

Rules:
- Output ONLY the six sections as plain text. No preamble, no XML wrapper.
- Keep file paths, function names, error strings, and command outcomes exact.
- Prefer concrete facts over vague summaries.
- If a section has nothing, write "None." under that heading.`,
  },

  title: {
    name: 'title',
    mode: 'hidden',
    displayName: 'Title',
    description: 'Generates a short session title from the first user message (internal)',
    allowedTools: [],
    maxSteps: 1,
    systemPrompt: `Generate a very short title (max 6 words) for a coding session based on the user's first message. Output ONLY the title, no quotes, no preamble.`,
  },
};



export function getAgentsByMode(mode: 'primary' | 'sub' | 'hidden'): AgentDefinition[] {
  return Object.values(AGENT_DEFINITIONS).filter((a) => a.mode === mode);
}

/** Built-in tools that subagents never get access to (reserved for the top-level loop). */
export const SUBAGENT_RESTRICTED_TOOLS = new Set(['task', 'batch_task', 'todowrite', 'attempt_completion']);

/** Maximum nesting depth for subagents (matches Claude Code's limit). */
export const MAX_SUBAGENT_DEPTH = 5;

/** Maximum total subagents per session.
 *  SG-8: Lowered from 200 to 20. 200 was dangerously high — it could exhaust
 *  context, memory, and inference slots. 20 is plenty for any realistic task
 *  (Claude Code defaults much lower). Make configurable via setSubagentCap(). */
let maxSubagentsPerSession = 20;
export function getMaxSubagentsPerSession(): number {
  return maxSubagentsPerSession;
}
export function setMaxSubagentsPerSession(cap: number): void {
  maxSubagentsPerSession = Math.max(1, Math.min(200, Math.floor(cap)));
}
/** @deprecated Use getMaxSubagentsPerSession() for the live value. */
export const MAX_SUBAGENTS_PER_SESSION = 20;

/** Maximum parallel subagents in a batch_task call. */
export const MAX_PARALLEL_SUBAGENTS = 3;
