/**
 * Doom-loop / stuck detection for the coding agent.
 *
 * Pure, side-effect-free helpers so the scoring logic can be unit-tested
 * without spinning up the React loop. The loop in AgentChatPanel feeds its
 * `loopHistory` (recent (toolName, primaryArg, searchHash, wasError) entries)
 * into `computeStuckScore` and decides what to do with the result.
 *
 * Scoring model:
 *   exact repeat (3+ consecutive same tool + arg)  → +2
 *   oscillation (A→B→A→B in last 4 calls)          → +2
 *   ≥3 consecutive WRITE/EDIT errors                → +3
 *   2 consecutive WRITE/EDIT errors                 → +1
 *
 * Threshold (STUCK_SCORE_THRESHOLD) of 4 means the agent needs at least two
 * independent stuck signals (or 3+ errors plus a repeat/oscillation) before
 * the stronger doom-loop recovery prompt is injected. The existing per-step
 * nudge in AgentChatPanel still handles single-signal cases.
 */

export interface LoopHistoryEntry {
  toolName: string;
  primaryArg: string;
  searchHash?: string;
  wasError: boolean;
}

/** Tools whose errors strongly indicate the agent is stuck on a write/edit. */
const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'batch_patch',
  'delete_path',
  'rename_path',
  'run_command',
]);

/** Doom-loop trigger threshold. ≥ this score → inject recovery prompt. */
export const STUCK_SCORE_THRESHOLD = 4;

/** Suppress re-injection for this many steps after a recovery prompt fires. */
export const STUCK_RECOVERY_COOLDOWN_STEPS = 4;

/** How many recent entries to consider when scoring. */
export const STUCK_RECENT_WINDOW = 6;

export interface StuckSignals {
  exactRepeat: boolean;
  oscillation: boolean;
  consecutiveErrors: number;
}

export interface StuckResult {
  /** Numeric score 0..∞ */
  score: number;
  /** Individual signals that contributed (for diagnostics / UI). */
  signals: StuckSignals;
  /** Human-readable reason; empty when not stuck. */
  reason: string;
  /** True when score ≥ threshold. */
  isStuck: boolean;
  /**
   * The loop key attributed to the CURRENT (last) call when it is itself part
   * of an active repetition. The caller uses this so the nudge it injects names
   * the tool the model is calling *right now* — not a stale key from earlier in
   * the window. For oscillation (A↔B) this is a composite "A <-> B" key so both
   * sides of the ping-pong share a single nudge counter in the caller. Empty
   * when the current call is not part of any repetition.
   */
  loopKey: string;
  /** How many times `loopKey` (the current call's key) appears in the recent
   *  window. Diagnostic; the caller uses its own nudge counter to decide stop. */
  repeatCount: number;
}

const emptySignals = (): StuckSignals => ({
  exactRepeat: false,
  oscillation: false,
  consecutiveErrors: 0,
});

function makeKey(entry: LoopHistoryEntry): string | undefined {
  if (!entry.primaryArg) return undefined;
  return `${entry.toolName}::${entry.primaryArg}`;
}

/**
 * Compute the stuck score for the current loop state.
 *
 * Pass the full loopHistory; the function inspects only the recent window
 * (last STUCK_RECENT_WINDOW entries) to avoid stale penalties from earlier
 * work.
 */
export function computeStuckScore(history: readonly LoopHistoryEntry[]): StuckResult {
  const signals = emptySignals();

  if (history.length === 0) {
    return { score: 0, signals, reason: '', isStuck: false, loopKey: '', repeatCount: 0 };
  }

  const window = history.slice(-STUCK_RECENT_WINDOW);
  // Per-entry loop keys for the recent window, so loopKey can be attributed to
  // the CURRENT (last) call rather than a stale entry that scored 3 anywhere in
  // the window. An oscillation pair shares a composite key so both sides of the
  // ping-pong map to ONE nudge counter in the caller.
  const entryKey = (e: LoopHistoryEntry): string | undefined => {
    const k = makeKey(e);
    if (!k) return undefined;
    if (e.searchHash && (e.toolName === 'edit_file' || e.toolName === 'write_file')) {
      return `${k}::${e.searchHash}`;
    }
    return k;
  };
  const windowKeys = window.map(entryKey);

  // 1) Exact repeat: the CURRENT (last) entry is part of a streak of 3+
  //    consecutive entries with the same non-empty key. Requiring the streak to
  //    touch the tail means the loopKey we attribute always names the call the
  //    model is making *right now* — never a stale entry from earlier in the
  //    window (the bug that caused nudges to name write_file while the model
  //    was actually calling read_file).
  let currentRepeatCount = 1;
  const currentKey = windowKeys[windowKeys.length - 1];
  if (currentKey) {
    let streak = 1;
    for (let i = window.length - 2; i >= 0; i--) {
      if (windowKeys[i] === currentKey) streak++;
      else break;
    }
    if (streak >= 3) {
      signals.exactRepeat = true;
      currentRepeatCount = streak;
    }
  }

  // 2) Oscillation: last 4 entries form A→B→A→B with A ≠ B.
  //    Mirrors the existing loop detector in AgentChatPanel.tsx.
  let oscillationComposite = '';
  if (window.length >= 4) {
    const kLast = windowKeys[window.length - 1];
    const kSecond = windowKeys[window.length - 2];
    const kThird = windowKeys[window.length - 3];
    const kFourth = windowKeys[window.length - 4];
    if (
      kLast &&
      kSecond &&
      kLast === kThird &&
      kSecond === kFourth &&
      kLast !== kSecond
    ) {
      signals.oscillation = true;
      // Composite key so both A and B sides of the ping-pong share one nudge
      // counter in the caller — otherwise the model bounces between them and
      // each side only ever reaches count 2, never crossing the stop threshold.
      const pair = [kSecond, kLast].sort();
      oscillationComposite = `${pair[0]} <-> ${pair[1]}`;
      currentRepeatCount = Math.max(currentRepeatCount, 2);
    }
  }

  // 3) Consecutive WRITE/EDIT errors at the tail of history.
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e.wasError && WRITE_TOOLS.has(e.toolName)) {
      signals.consecutiveErrors++;
    } else {
      break;
    }
  }

  // Compose score.
  let score = 0;
  const reasons: string[] = [];
  if (signals.exactRepeat) {
    score += 2;
    reasons.push('same tool called repeatedly on the same target');
  }
  if (signals.oscillation) {
    score += 2;
    reasons.push('tool calls are oscillating between targets');
  }
  if (signals.consecutiveErrors >= 3) {
    score += 3;
    reasons.push(`${signals.consecutiveErrors} consecutive write/edit errors`);
  } else if (signals.consecutiveErrors >= 2) {
    score += 1;
    reasons.push(`${signals.consecutiveErrors} consecutive write/edit errors`);
  }

  // Attribute the loopKey to the CURRENT call when it is part of an active
  // repetition. Oscillation takes precedence (its composite covers both sides);
  // otherwise the current call's own key. Empty when the current call is fine —
  // the caller then knows the nudge does NOT apply to whatever runs next.
  const loopKey = oscillationComposite || (signals.exactRepeat ? (currentKey || '') : '');

  return {
    score,
    signals,
    reason: reasons.length ? `Stuck signals: ${reasons.join('; ')}.` : '',
    isStuck: score >= STUCK_SCORE_THRESHOLD,
    loopKey,
    repeatCount: loopKey ? currentRepeatCount : 0,
  };
}
