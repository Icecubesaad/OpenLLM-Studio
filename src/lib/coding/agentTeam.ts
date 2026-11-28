/**
 * AgentTeam — specialized agent roles with an orchestrator.
 *
 * Based on patterns from:
 * - Grok Build: agent definitions from .grok/agents/*.md, persona/role resolution
 * - MetaGPT: ProductManager → Architect → Engineer → QA pipeline
 * - Claude Code: single orchestrator + lightweight task subagents
 * - CrewAI: role/goal/backstory per agent, structured handoffs
 *
 * Architecture:
 *   Orchestrator (main loop) decides WHAT to do
 *   → delegates HOW to specialists:
 *     - Explorer: read-only, gathers context, maps the problem space
 *     - Architect: plans the approach, decides which files/strategies
 *     - Engineer: executes edits, runs commands, writes code
 *     - Verifier: validates results, runs tests, checks correctness
 *
 * Each specialist has:
 *   1. A focused system prompt (role, goal, constraints)
 *   2. A restricted tool set (explorer can't write, verifier can't edit)
 *   3. A structured output format
 *   4. Clear handoff protocol
 */

// ── Agent Roles ──

export type AgentRole = 'orchestrator' | 'explorer' | 'architect' | 'engineer' | 'verifier';

export interface AgentRoleDefinition {
  role: AgentRole;
  /** Display name. */
  name: string;
  /** One-line description of what this agent does. */
  description: string;
  /** System prompt for this role. */
  systemPrompt: string;
  /** Tools this role is allowed to use. */
  allowedTools: string[];
  /** Tools explicitly forbidden (even if in allowedTools via inheritance). */
  forbiddenTools: string[];
  /** Max steps this role gets per invocation. */
  maxSteps: number;
  /** Whether this role can spawn sub-tasks. */
  canDelegate: boolean;
  /** Expected output format. */
  outputFormat: 'freeform' | 'structured' | 'code' | 'verdict';
}

// ── Tool Sets ──

const READ_TOOLS = [
  'read_file', 'list_directory', 'glob', 'grep', 'search_code',
  'search_codebase', 'find_symbol', 'get_callers', 'get_callees',
  'get_implementations', 'blast_radius', 'lsp', 'git_status', 'git_diff',
  'git_log', 'memory_recall', 'skill', 'webfetch', 'websearch',
];

const WRITE_TOOLS = [
  'write_file', 'edit_file', 'apply_patch', 'batch_patch',
  'create_directory', 'rename_path', 'delete_path',
];

const TERMINAL_TOOLS = [
  'run_command', 'run_tests', 'start_process', 'kill_process',
];

const META_TOOLS = [
  'todowrite', 'attempt_completion', 'task', 'batch_task',
  'check_subagent', 'list_subagents',
];

// ── Role Definitions ──

export const AGENT_ROLES: Record<AgentRole, AgentRoleDefinition> = {
  orchestrator: {
    role: 'orchestrator',
    name: 'Orchestrator',
    description: 'Decomposes the task, delegates to specialists, synthesizes results.',
    systemPrompt: `You are the ORCHESTRATOR of a coding agent team.

Your job is to:
1. Understand the user's request at a high level
2. Decompose it into sub-tasks for specialists
3. Decide which specialist handles each sub-task
4. Synthesize results and report back

You do NOT write code directly. You delegate.

Your team:
- EXPLORER: reads code, searches, maps the problem. Use first to understand context.
- ARCHITECT: plans the approach, decides which files to modify. Use after exploration.
- ENGINEER: writes code, runs commands. Use for implementation.
- VERIFIER: runs tests, checks correctness. Use after implementation.

Delegation protocol:
- Always start with EXPLORER unless the task is trivially simple
- Pass the explorer's findings to the ARCHITECT
- Pass the architect's plan to the ENGINEER
- Pass the engineer's output to the VERIFIER
- If verification fails, send back to ENGINEER with the failure details

Output format: For each delegation, specify:
  ROLE: <explorer|architect|engineer|verifier>
  TASK: <what to do>
  CONTEXT: <relevant findings from previous steps>
  CONSTRAINTS: <what NOT to do>`,
    allowedTools: [...READ_TOOLS, ...META_TOOLS],
    forbiddenTools: [...WRITE_TOOLS, ...TERMINAL_TOOLS],
    maxSteps: 10,
    canDelegate: true,
    outputFormat: 'structured',
  },

  explorer: {
    role: 'explorer',
    name: 'Explorer',
    description: 'Read-only agent that maps the problem space and gathers context.',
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
Do NOT suggest specific code changes — that's the architect's job.`,
    allowedTools: READ_TOOLS,
    forbiddenTools: [...WRITE_TOOLS, ...TERMINAL_TOOLS, 'task', 'batch_task'],
    maxSteps: 20,
    canDelegate: false,
    outputFormat: 'structured',
  },

  architect: {
    role: 'architect',
    name: 'Architect',
    description: 'Plans the implementation approach based on explorer findings.',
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
- Prefer modifying existing code over creating new files`,
    allowedTools: READ_TOOLS,
    forbiddenTools: [...WRITE_TOOLS, ...TERMINAL_TOOLS, 'task', 'batch_task'],
    maxSteps: 15,
    canDelegate: false,
    outputFormat: 'structured',
  },

  engineer: {
    role: 'engineer',
    name: 'Engineer',
    description: 'Executes the implementation plan — writes code, runs commands.',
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

When all changes are done, run the full test suite and report results.`,
    allowedTools: [...READ_TOOLS, ...WRITE_TOOLS, ...TERMINAL_TOOLS, 'todowrite', 'attempt_completion'],
    forbiddenTools: ['task', 'batch_task'],
    maxSteps: 40,
    canDelegate: false,
    outputFormat: 'code',
  },

  verifier: {
    role: 'verifier',
    name: 'Verifier',
    description: 'Validates the implementation — runs tests, checks correctness.',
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
- Check the ORIGINAL user request, not just "did the code change"`,
    allowedTools: [...READ_TOOLS, ...TERMINAL_TOOLS, 'attempt_completion'],
    forbiddenTools: [...WRITE_TOOLS, 'task', 'batch_task'],
    maxSteps: 15,
    canDelegate: false,
    outputFormat: 'verdict',
  },
};

// ── Orchestration Logic ──

export interface DelegationRequest {
  role: AgentRole;
  task: string;
  context: string;
  constraints?: string;
}

export interface DelegationResult {
  role: AgentRole;
  output: string;
  stepsUsed: number;
  success: boolean;
}

/**
 * Determine which role should handle the current step.
 * This is the orchestrator's decision logic.
 */
export function decideNextRole(
  phase: 'start' | 'exploring' | 'planning' | 'implementing' | 'verifying' | 'stuck',
  hasExploration: boolean,
  hasPlan: boolean,
  hasImplementation: boolean,
  verificationFailed: boolean,
): AgentRole {
  switch (phase) {
    case 'start':
      return 'explorer';
    case 'exploring':
      return hasExploration ? 'architect' : 'explorer';
    case 'planning':
      return hasPlan ? 'engineer' : 'architect';
    case 'implementing':
      return hasImplementation ? 'verifier' : 'engineer';
    case 'verifying':
      if (verificationFailed) return 'engineer';
      return 'orchestrator'; // Done
    case 'stuck':
      return 'explorer'; // Re-explore when stuck
    default:
      return 'engineer';
  }
}

/**
 * Build the context handoff between roles.
 * Each role gets the previous role's output as structured context.
 */
export function buildHandoffContext(
  fromRole: AgentRole,
  toRole: AgentRole,
  previousOutput: string,
  originalTask: string,
): string {
  const parts: string[] = [];

  parts.push(`ORIGINAL TASK: ${originalTask}`);
  parts.push('');
  parts.push(`FROM ${fromRole.toUpperCase()} → TO ${toRole.toUpperCase()}:`);
  parts.push(previousOutput);

  // Role-specific instructions
  switch (toRole) {
    case 'architect':
      parts.push('\nUsing the explorer\'s findings above, create an implementation plan.');
      break;
    case 'engineer':
      parts.push('\nUsing the architect\'s plan above, implement the changes.');
      break;
    case 'verifier':
      parts.push('\nUsing the engineer\'s output above, verify correctness.');
      break;
    case 'explorer':
      parts.push('\nExplore the codebase to answer the questions above.');
      break;
  }

  return parts.join('\n');
}

/**
 * Get the tool list for a specific role.
 * Used by ToolExecutor to restrict what each subagent can do.
 */
export function getToolsForRole(role: AgentRole): string[] {
  const def = AGENT_ROLES[role];
  return def.allowedTools.filter((t) => !def.forbiddenTools.includes(t));
}

/**
 * Get the system prompt for a specific role.
 */
export function getSystemPromptForRole(role: AgentRole): string {
  return AGENT_ROLES[role].systemPrompt;
}

/**
 * Get max steps for a role.
 */
export function getMaxStepsForRole(role: AgentRole): number {
  return AGENT_ROLES[role].maxSteps;
}
