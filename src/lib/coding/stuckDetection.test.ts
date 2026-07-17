import { describe, it, expect } from 'vitest';
import {
  computeStuckScore,
  STUCK_SCORE_THRESHOLD,
  STUCK_RECOVERY_COOLDOWN_STEPS,
  STUCK_RECENT_WINDOW,
  type LoopHistoryEntry,
} from './stuckDetection';

const ok = (toolName: string, primaryArg: string): LoopHistoryEntry => ({
  toolName,
  primaryArg,
  searchHash: '',
  wasError: false,
});

const err = (toolName: string, primaryArg: string): LoopHistoryEntry => ({
  toolName,
  primaryArg,
  searchHash: '',
  wasError: true,
});

describe('computeStuckScore', () => {
  it('returns 0 for empty history', () => {
    const r = computeStuckScore([]);
    expect(r.score).toBe(0);
    expect(r.isStuck).toBe(false);
    expect(r.signals.exactRepeat).toBe(false);
    expect(r.signals.oscillation).toBe(false);
    expect(r.signals.consecutiveErrors).toBe(0);
    expect(r.reason).toBe('');
  });

  it('does not flag a normal mixed edit sequence', () => {
    const history: LoopHistoryEntry[] = [
      ok('read_file', 'src/a.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('run_command', 'npm test'),
      ok('edit_file', 'src/b.ts'),
      ok('read_file', 'src/b.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.isStuck).toBe(false);
    expect(r.score).toBeLessThan(STUCK_SCORE_THRESHOLD);
  });

  it('flags an exact repeat of the same tool+arg in the recent window', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/login.js'),
      ok('edit_file', 'src/login.js'),
      ok('edit_file', 'src/login.js'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.exactRepeat).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(2);
  });

  it('does not flag exact repeat for non-consecutive occurrences', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.exactRepeat).toBe(false);
  });

  it('flags oscillation (A→B→A→B) in the last four calls', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.oscillation).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(2);
  });

  it('flags oscillation even when embedded in a longer sequence', () => {
    // 6 entries: A,B,A,B,A,B — last 4 are B,A,B,A
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.oscillation).toBe(true);
  });

  it('does NOT flag oscillation when the sequence is too short', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.oscillation).toBe(false);
  });

  it('does NOT flag oscillation when A and B are identical', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/a.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.oscillation).toBe(false);
    expect(r.signals.exactRepeat).toBe(true);
  });

  it('flags 3+ consecutive write/edit errors', () => {
    const history: LoopHistoryEntry[] = [
      ok('read_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.consecutiveErrors).toBe(3);
    expect(r.score).toBeGreaterThanOrEqual(3);
    expect(r.isStuck).toBe(true);
  });

  it('gives a smaller penalty for 2 consecutive errors', () => {
    const history: LoopHistoryEntry[] = [
      err('edit_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.consecutiveErrors).toBe(2);
    expect(r.score).toBe(1);
    expect(r.isStuck).toBe(false);
  });

  it('resets consecutiveErrors on a successful tool call', () => {
    const history: LoopHistoryEntry[] = [
      err('edit_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
      ok('read_file', 'src/y.ts'), // breaks the streak
      err('edit_file', 'src/z.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.consecutiveErrors).toBe(1);
  });

  it('crosses the threshold when multiple signals combine', () => {
    // 3 consecutive read_file calls (exact repeat +2) plus 3 consecutive
    // edit_file errors (+3) → total 5 ≥ 4 → isStuck.
    const history: LoopHistoryEntry[] = [
      ok('read_file', 'src/x.ts'),
      ok('read_file', 'src/x.ts'),
      ok('read_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
      err('edit_file', 'src/x.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.exactRepeat).toBe(true);
    expect(r.signals.consecutiveErrors).toBe(3);
    expect(r.isStuck).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(STUCK_SCORE_THRESHOLD);
  });

  it('ignores empty primaryArg for exact-repeat / oscillation', () => {
    const history: LoopHistoryEntry[] = [
      ok('read_file', ''),
      ok('read_file', ''),
      ok('read_file', ''),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.exactRepeat).toBe(false);
    expect(r.signals.oscillation).toBe(false);
  });

  it('only inspects the recent window for oscillation', () => {
    // 4 unique entries then A,B,A,B,A,B at the tail. The last 4 are A,B,A,B.
    const unique: LoopHistoryEntry[] = [
      ok('read_file', 'u1'),
      ok('read_file', 'u2'),
      ok('read_file', 'u3'),
      ok('read_file', 'u4'),
    ];
    const tail: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
    ];
    const r = computeStuckScore([...unique, ...tail]);
    expect(r.signals.oscillation).toBe(true);
    expect(r.signals.exactRepeat).toBe(false);
  });

  it('exposes tuning constants', () => {
    expect(STUCK_SCORE_THRESHOLD).toBe(4);
    expect(STUCK_RECOVERY_COOLDOWN_STEPS).toBe(4);
    expect(STUCK_RECENT_WINDOW).toBe(6);
  });

  it('reason is empty when not stuck', () => {
    const r = computeStuckScore([ok('read_file', 'src/a.ts')]);
    expect(r.reason).toBe('');
  });

  it('reason summarizes signals when stuck', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/login.js'),
      ok('edit_file', 'src/login.js'),
      ok('edit_file', 'src/login.js'),
    ];
    const r = computeStuckScore(history);
    expect(r.reason).toContain('same tool');
  });

  // ─── loopKey attribution (the bug that caused the nudge to name the wrong tool) ───

  it('attributes loopKey to the CURRENT call when it is the repeated one', () => {
    // Three read_file on the same path at the tail → loopKey must be read_file::…,
    // NOT the write_file entries that happen to share the window.
    const history: LoopHistoryEntry[] = [
      err('write_file', 'src/app.py'),
      ok('read_file', 'src/app.py'),
      ok('read_file', 'src/app.py'),
      ok('read_file', 'src/app.py'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.exactRepeat).toBe(true);
    expect(r.loopKey).toBe('read_file::src/app.py');
    expect(r.repeatCount).toBe(3);
  });

  it('returns empty loopKey when the current call is NOT part of a repetition', () => {
    // write_file repeated 3× earlier, but the CURRENT (last) call is a fresh
    // read_file on a different file. The model has moved on — loopKey must be
    // empty so the caller does not nudge it for the stale write_file repeat.
    // This is precisely the scenario from the production logs where the nudge
    // wrongly said "write_file on fastapi_app.py" while the model called read_file.
    const history: LoopHistoryEntry[] = [
      err('write_file', 'src/app.py'),
      err('write_file', 'src/app.py'),
      err('write_file', 'src/app.py'),
      ok('read_file', 'src/other.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.loopKey).toBe('');
    expect(r.repeatCount).toBe(0);
  });

  it('does not report exactRepeat for a stale streak that ended before the tail', () => {
    // A,A,A then B — the A streak does not touch the last entry, so it must NOT
    // count as an exact repeat (the model already broke out of it).
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.exactRepeat).toBe(false);
    expect(r.loopKey).toBe('');
  });

  it('gives an oscillation a composite loopKey covering both sides', () => {
    const history: LoopHistoryEntry[] = [
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
      ok('edit_file', 'src/a.ts'),
      ok('edit_file', 'src/b.ts'),
    ];
    const r = computeStuckScore(history);
    expect(r.signals.oscillation).toBe(true);
    // Both A and B sides map to the same composite key so the caller keeps ONE
    // nudge counter for the ping-pong instead of two counters that never reach 3.
    expect(r.loopKey).toContain('edit_file::src/a.ts');
    expect(r.loopKey).toContain('edit_file::src/b.ts');
  });
});
