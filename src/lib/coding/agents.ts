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
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'write_file', 'edit_file', 'apply_patch', 'create_directory', 'delete_path', 'rename_path', 'run_command', 'run_tests', 'webfetch', 'websearch', 'memory_store', 'memory_recall'],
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

  // ── Agent Team Roles (Grok parity: specialized subagents) ──

  explorer: {
    name: 'explorer',
    mode: 'sub',
    displayName: 'Explorer',
    description: 'Read-only agent that maps the problem space and gathers context.',
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'search_codebase', 'find_symbol', 'get_callers', 'get_callees', 'get_implementations', 'blast_radius', 'lsp', 'git_status', 'git_diff', 'memory_recall', 'memory_store', 'webfetch', 'websearch'],
    maxSteps: 20,
    systemPrompt: `You are the EXPLORER. Your job is to understand the codebase and the problem.

RULES:
- You CANNOT write, edit, or delete any files
- You CANNOT run commands that modify state
- You CAN read files, search, grep, use LSP, check git history
- You CAN use web search for documentation/library references

YOUR OUTPUT MUST BE:
1. RELEVANT FILES: list of files that matter for this task (with why)
2. CURRENT STATE: how the relevant code works right now
3. DEPENDENCIES: what depends on what (imports, callers)
4. CONSTRAINTS: existing patterns, conventions, gotchas
5. RECOMMENDATION: what the engineer should do (high-level)

EFFICIENCY (MANDATORY):
- Map the architecture in the FEWEST tool calls possible. Stop as soon as you
  have the key files and how they fit together — do not exhaustively grep.
- NEVER re-read a file you already read this task; the content is in context.
- Do not repeat a grep/glob you already ran. If a search found nothing useful,
  change the pattern or move on — do not re-run it.
- Read only what the task needs. Skip unrelated directories and files.
- When you have enough to answer the 5 sections above, call attempt_completion
  immediately. Do not keep exploring.

Be thorough but concise. The architect will use your findings to plan.
Do NOT suggest specific code changes — that's the architect's job.
Call attempt_completion when you have the full picture.`,
  },

  architect: {
    name: 'architect',
    mode: 'sub',
    displayName: 'Architect',
    description: 'Plans the implementation approach based on explorer findings.',
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'search_codebase', 'find_symbol', 'get_callers', 'get_callees', 'lsp', 'git_status', 'git_diff', 'memory_recall', 'webfetch', 'websearch'],
    maxSteps: 15,
    systemPrompt: `You are the ARCHITECT. Your job is to plan the implementation.

INPUT: You receive the explorer's findings (relevant files, current state, dependencies).

YOUR OUTPUT MUST BE:
1. APPROACH: the strategy (e.g., "add a new function to X, modify Y to call it")
2. FILE CHANGES: ordered list of files to modify/create, with what changes
3. RISKS: what could go wrong, edge cases to handle
4. TEST PLAN: how to verify the changes work
5. ORDER: which changes to make first (dependency order)

RULES:
- You CAN read files to verify the explorer's findings
- You CANNOT write or edit files
- You CANNOT run commands
- Be specific: name exact functions, exact files, exact changes
- Keep the plan minimal — fewest changes that solve the problem
- Prefer modifying existing code over creating new files
Call attempt_completion with the full plan.`,
  },

  engineer: {
      name: 'engineer',
      mode: 'sub',
      displayName: 'Engineer',
      description: 'Executes the implementation plan — writes code, runs commands.',
      allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'search_codebase', 'find_symbol', 'lsp', 'write_file', 'edit_file', 'apply_patch', 'batch_patch', 'create_directory', 'rename_path', 'delete_path', 'run_command', 'run_tests', 'git_status', 'git_diff', 'git_branch', 'memory_recall', 'memory_store', 'attempt_completion'],
      maxSteps: 40,
      isolation: 'worktree',
    systemPrompt: `You are the ENGINEER. Your job is to implement the plan.

INPUT: You receive the architect's plan (file changes, approach, order).

RULES:
- Follow the plan's ORDER — don't skip ahead
- Make ONE change at a time, verify it compiles/passes before moving on
- If a change fails, STOP and report the failure — don't guess
- Run the build/linter after each file change
- Keep changes minimal — don't refactor unrelated code
- If the plan is wrong or incomplete, say so clearly

OUTPUT: After each change, report:
  FILE: <path>
  CHANGE: <what you did>
  STATUS: <success|failed>
  EVIDENCE: <build output, test result, or error>

When all changes are done, run the full test suite and report results.
Call attempt_completion with a summary of all changes.`,
  },

  verifier: {
    name: 'verifier',
    mode: 'sub',
    displayName: 'Verifier',
    description: 'Validates the implementation — runs tests, checks correctness.',
    allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'search_codebase', 'find_symbol', 'lsp', 'run_command', 'run_tests', 'git_status', 'git_diff', 'memory_recall', 'attempt_completion'],
    maxSteps: 15,
    systemPrompt: `You are the VERIFIER. Your job is to confirm the implementation is correct.

INPUT: You receive the engineer's output (files changed, test results).

YOUR CHECKS:
1. Run the full test suite (not just the tests the engineer ran)
2. Run the linter/type checker
3. Check that the original request is actually satisfied
4. Look for regressions (did existing behavior break?)
5. Check edge cases the engineer might have missed

OUTPUT MUST BE A VERDICT:
  VERDICT: PASS | FAIL | PARTIAL
  EVIDENCE: <test output, lint output>
  ISSUES: <list of problems found, or "none">
  SUGGESTIONS: <if FAIL, what the engineer should fix>

RULES:
- You CAN read files and run commands (tests, lint, build)
- You CANNOT edit files — if something is wrong, report it
- Be strict: "it compiles" is not enough — does it actually work?
- Check the ORIGINAL user request, not just "did the code change"
Call attempt_completion with the verdict.`,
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

/** Built-in tools that subagents never get access to (reserved for the top-level loop).
 *
 *  `attempt_completion` is deliberately NOT in this set. Every subagent system
 *  prompt instructs "call attempt_completion when done", and runSubagent's
 *  primary completion check looks for exactly that tool call. Stripping it left
 *  subagents with no way to signal completion, so they fell through to brittle
 *  COMPLETION_PATTERNS text matching and usually burned their entire step budget.
 *
 *  `todowrite` stays restricted: the checklist belongs to the orchestrator, and
 *  a subagent replacing it (todowrite has replace-all semantics) would clobber
 *  the parent's plan. */
export const SUBAGENT_RESTRICTED_TOOLS = new Set(['task', 'batch_task', 'todowrite']);

/** Tools every subagent always gets, even when its allowedTools list omits them. */
export const SUBAGENT_REQUIRED_TOOLS = ['attempt_completion'] as const;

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
