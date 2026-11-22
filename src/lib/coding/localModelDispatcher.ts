/**
 * Small-model-first dispatcher.
 *
 * Pure decision logic only — no Tauri, no DOM, no side effects. The agent
 * runner reads its policy/candidate lists from localStorage and passes them in;
 * when anything is missing it keeps its existing model (zero behavior change).
 */

export interface LocalModelCandidate {
  name: string;
  sizeGb: number;
  tokensPerSecond?: number;
}

export interface DispatchTask {
  kind: 'routine' | 'complex';
  estimatedTokens: number;
}

export interface SmallModelPolicy {
  enabled: boolean;
  /** Upper bound on total parameter count (in billions) for a candidate. */
  maxParamsB: number;
  /** When true, routine tasks prefer the smallest fitting model. */
  preferSmall: boolean;
}

export interface DispatchDecision {
  chosen: string | null;
  reason: string;
  escalated: boolean;
}

/** Routine turns above this token estimate are handed to a larger model. */
export const SMALL_MODEL_TOKEN_BUDGET = 16_000;
export const DEFAULT_MAX_PARAMS_B = 8;

// `30B-A3B` -> 30 (total params), `3.8B` -> 3.8, `llama3.1:7b` -> 7.
const PARAMS_RE = /(\d+(?:\.\d+)?)\s*b\b/i;
// Mixture-of-experts total: `8x7B` -> 56.
const MOE_PARAMS_RE = /(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*b\b/i;

/**
 * Parse the total parameter count (in billions) from a model name.
 * Returns `null` for unknown sizes so callers can exclude them conservatively.
 */
export function estimateParamsB(name: string): number | null {
  if (typeof name !== 'string' || name.trim().length === 0) return null;

  const moe = MOE_PARAMS_RE.exec(name);
  if (moe) {
    const total = Number.parseFloat(moe[1]) * Number.parseFloat(moe[2]);
    return Number.isFinite(total) && total > 0 ? total : null;
  }

  const match = PARAMS_RE.exec(name);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

type RankedCandidate = LocalModelCandidate & { params: number };

/**
 * Choose a local model for a task under a small-model-first policy.
 *
 * - disabled policy -> no choice, zero escalation
 * - candidates with unknown parameter counts are excluded (conservative)
 * - routine tasks pick the smallest fitting model (or largest if `preferSmall`
 *   is false / the token estimate exceeds the small-model budget)
 * - complex tasks escalate to the largest fitting model
 */
export function chooseLocalModel(
  candidates: LocalModelCandidate[],
  task: DispatchTask,
  policy: SmallModelPolicy,
): DispatchDecision {
  if (!policy || !policy.enabled) {
    return { chosen: null, reason: 'disabled', escalated: false };
  }

  const cap =
    Number.isFinite(policy.maxParamsB) && policy.maxParamsB > 0
      ? policy.maxParamsB
      : DEFAULT_MAX_PARAMS_B;

  const eligible: RankedCandidate[] = (Array.isArray(candidates) ? candidates : [])
    .filter((candidate) => candidate && typeof candidate.name === 'string' && candidate.name.trim().length > 0)
    .map((candidate) => ({ ...candidate, params: estimateParamsB(candidate.name) }))
    .filter((candidate): candidate is RankedCandidate => candidate.params !== null && candidate.params <= cap);

  if (eligible.length === 0) {
    return { chosen: null, reason: 'no eligible local model', escalated: false };
  }

  // Deterministic ordering: params, then on-disk size, then name.
  const ascending = [...eligible].sort(
    (a, b) =>
      a.params - b.params ||
      (a.sizeGb ?? 0) - (b.sizeGb ?? 0) ||
      a.name.localeCompare(b.name),
  );
  const descending = [...eligible].sort(
    (a, b) =>
      b.params - a.params ||
      (b.sizeGb ?? 0) - (a.sizeGb ?? 0) ||
      a.name.localeCompare(b.name),
  );

  if (task.kind === 'complex') {
    return {
      chosen: descending[0].name,
      reason: 'complex: escalated to largest eligible model',
      escalated: true,
    };
  }

  const estimatedTokens = Number.isFinite(task.estimatedTokens) ? task.estimatedTokens : 0;
  if (estimatedTokens >= SMALL_MODEL_TOKEN_BUDGET) {
    return {
      chosen: descending[0].name,
      reason: 'routine: token estimate exceeds small-model budget; escalated',
      escalated: true,
    };
  }

  if (!policy.preferSmall) {
    return {
      chosen: descending[0].name,
      reason: 'routine: preferSmall disabled; largest eligible model',
      escalated: false,
    };
  }

  return {
    chosen: ascending[0].name,
    reason: 'routine: smallest model within policy limit',
    escalated: false,
  };
}
