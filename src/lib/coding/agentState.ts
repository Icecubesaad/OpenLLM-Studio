/** Agent workflow phases.
 *
 * `isToolAllowed` / `canTransitionTo` are not a state machine — they always
 * allow. The live gate is AgentRunner.getToolsForPhase:
 *   - recovery mode (after stuck detection) is read-only for N steps
 *   - verify phase adds terminal/process tools
 *   - otherwise the edit set is offered from step 1 (writes included)
 * Phase labels in the UI follow inferred tool activity.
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
