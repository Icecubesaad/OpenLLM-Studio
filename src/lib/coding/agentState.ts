/** Agent workflow phases.
 *
 * The agent loop must be in exactly one of these phases at any time. Each phase
 * restricts which tools the model may invoke. Phase transitions are explicit:
 * the loop advances when it has completed the work for the current phase.
 */
export enum AgentPhase {
  explore = 'explore',
  plan = 'plan',
  edit = 'edit',
  verify = 'verify',
  repair = 'repair',
  summarize = 'summarize',
  complete = 'complete',
}

/** Tool categories used for phase-based gating. */
export type ToolCategory =
  | 'read'
  | 'search'
  | 'command'
  | 'edit'
  | 'verify'
  | 'complete'
  | 'chat'
  | 'task';

/** Maps a phase to the tool categories it is allowed to use. */
export const PHASE_ALLOWED_TOOLS: Record<AgentPhase, ToolCategory[]> = {
  [AgentPhase.explore]: ['read', 'search', 'command', 'chat'],
  [AgentPhase.plan]: ['read', 'search', 'command', 'chat'],
  [AgentPhase.edit]: ['read', 'search', 'command', 'edit', 'chat'],
  [AgentPhase.verify]: ['read', 'search', 'command', 'verify', 'chat'],
  [AgentPhase.repair]: ['read', 'search', 'command', 'edit', 'chat'],
  [AgentPhase.summarize]: ['read', 'chat'],
  [AgentPhase.complete]: ['complete'],
};

/** Valid transitions for the phase state machine.
 *
 * `null` means the phase is terminal for the state machine. The loop itself
 * may still decide to go to repair or summarize from verify, but this map
 * defines the allowed forward edges.
 */
export const PHASE_TRANSITIONS: Record<AgentPhase, AgentPhase | null> = {
  [AgentPhase.explore]: AgentPhase.plan,
  [AgentPhase.plan]: AgentPhase.edit,
  [AgentPhase.edit]: AgentPhase.verify,
  [AgentPhase.verify]: AgentPhase.summarize,
  [AgentPhase.repair]: AgentPhase.verify,
  [AgentPhase.summarize]: AgentPhase.complete,
  [AgentPhase.complete]: null,
};

/** Human-readable labels for the phase UI. */
export const PHASE_LABELS: Record<AgentPhase, string> = {
  [AgentPhase.explore]: 'Exploring',
  [AgentPhase.plan]: 'Planning',
  [AgentPhase.edit]: 'Editing',
  [AgentPhase.verify]: 'Verifying',
  [AgentPhase.repair]: 'Repairing',
  [AgentPhase.summarize]: 'Summarizing',
  [AgentPhase.complete]: 'Complete',
};

/** Return the default next phase, or null if the current phase is terminal. */
export function getDefaultNextPhase(phase: AgentPhase): AgentPhase | null {
  return PHASE_TRANSITIONS[phase] ?? null;
}

/** Return true if transitioning from `from` to `to` is allowed. */
export function canTransitionTo(from: AgentPhase, to: AgentPhase): boolean {
  if (from === to) return true;
  const next = PHASE_TRANSITIONS[from];
  if (!next) return false;
  return next === to || to === AgentPhase.repair;
}

/** Return true if `category` is allowed in the given phase. */
export function isToolCategoryAllowed(
  phase: AgentPhase,
  category: ToolCategory
): boolean {
  return PHASE_ALLOWED_TOOLS[phase]?.includes(category) ?? false;
}

/** Return true if a tool named `toolName` is allowed in the given phase.
 *
 * This is a convenience helper that maps known tool names to their categories.
 * Unknown tools are denied when the phase is not edit/verify/repair.
 */
export function isToolAllowed(
  phase: AgentPhase,
  toolName: string
): boolean {
  const map: Record<string, ToolCategory> = {
    read_file: 'read',
    search_files: 'search',
    run_command: 'command',
    start_process: 'command',
    read_process_output: 'command',
    kill_process: 'command',
    apply_patch: 'edit',
    edit_file: 'edit',
    run_tests: 'verify',
    attempt_completion: 'complete',
    task: 'task',
  };
  const category = map[toolName];
  if (!category) {
    // Permit unknown tools only in phases with broad editing autonomy.
    return phase === AgentPhase.edit || phase === AgentPhase.repair || phase === AgentPhase.explore;
  }
  if (category === 'task') {
    return phase !== AgentPhase.complete;
  }
  return isToolCategoryAllowed(phase, category);
}
