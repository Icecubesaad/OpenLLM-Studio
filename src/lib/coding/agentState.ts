/** Agent workflow phases.
 *
 * Phases are now purely cosmetic UI labels. The model is a free agent: it may
 * call any tool at any step and decides on its own when to explore, edit,
 * verify, or finish. No tool is gated by phase.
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

/** Kept for backward compatibility. Always returns true so every tool is
 *  callable in every phase. The agent loop no longer enforces a state machine. */
export function isToolAllowed(_phase: AgentPhase, _toolName: string): boolean {
  return true;
}

/** Kept for backward compatibility. Returns null because phases no longer
 *  auto-advance through a fixed pipeline. */
export function getDefaultNextPhase(_phase: AgentPhase): null {
  return null;
}

/** Kept for backward compatibility. Always returns true. */
export function canTransitionTo(_from: AgentPhase, _to: AgentPhase): boolean {
  return true;
}
