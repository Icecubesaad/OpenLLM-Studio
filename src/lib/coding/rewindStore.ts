/**
 * Rewind Store — Codex-style session checkpoints.
 *
 * Every user turn snapshots the working tree (via `createCheckpoint`, a cheap
 * `git stash create` that never touches the worktree). The UI can then rewind
 * the session to any earlier turn: files are restored with `undoCheckpoint`
 * and the conversation is truncated back to the point's message index.
 *
 * Points are persisted in localStorage (keyed by session id) so rewinds
 * survive app restarts — the git stash refs they reference persist in the
 * repository itself.
 *
 * NOTE: points dropped by a rewind (or by session deletion) leave their
 * `git stash create` objects dangling until `git gc` reclaims them. This is
 * intentional — pruning refs eagerly risks destroying a snapshot the user
 * could still want — and is bounded by the per-session point cap.
 */

import { createCheckpoint, undoCheckpoint, type Checkpoint } from './checkpoint';
import { logFlow } from './tauri';
import { hasActiveWorkspaceRun } from './workspaceLease';

export interface RewindPoint {
  id: string;
  sessionId: string;
  /** Number of messages in the session BEFORE this turn's user message. */
  messageIndex: number;
  /** Short label — the turn's user message (truncated) or a custom name. */
  label: string;
  timestamp: string;
  checkpoint: Checkpoint;
}

export interface RewindResult {
  success: boolean;
  error?: string;
  point?: RewindPoint;
}

const STORE_PREFIX = 'openllm.rewind.';
const MAX_POINTS_PER_SESSION = 20;
const MAX_LABEL_LENGTH = 64;

type Listener = () => void;
const listeners = new Set<Listener>();

function loadPoints(sessionId: string): RewindPoint[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(`${STORE_PREFIX}${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RewindPoint[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePoints(sessionId: string, points: RewindPoint[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${STORE_PREFIX}${sessionId}`, JSON.stringify(points));
  } catch {
    // Storage full / unavailable — rewinds are best-effort in-memory then.
  }
}

function notify(): void {
  for (const l of listeners) l();
}

/** Subscribe to rewind-point changes for the UI. Returns an unsubscribe fn. */
export function subscribeRewindStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** List rewind points for a session, newest first. */
export function listRewindPoints(sessionId: string): RewindPoint[] {
  return loadPoints(sessionId);
}

/** Number of rewind points for a session (for badges). */
export function countRewindPoints(sessionId: string): number {
  return loadPoints(sessionId).length;
}

/**
 * Snapshot the workspace at the start of a turn and record it as a rewind
 * point. Returns null when checkpoints are unavailable (non-git workspace in
 * the Tauri runtime — git stash is required).
 */
export async function createRewindPoint(
  workspaceRoot: string,
  sessionId: string,
  messageIndex: number,
  label: string,
): Promise<RewindPoint | null> {
  const shortLabel = label.trim().slice(0, MAX_LABEL_LENGTH) || 'Checkpoint';
  const result = await createCheckpoint(workspaceRoot, shortLabel);
  if (!result.success || !result.checkpoint) {
    // A failed snapshot means NO rewind button will appear for this turn. Log
    // the reason so a missing rewind affordance is diagnosable (usually: not
    // a git workspace, or the terminal channel is unavailable).
    logFlow('rewind', 'checkpoint FAILED — rewind will not be available for this turn', {
      sessionId,
      messageIndex,
      error: result.error ?? 'no checkpoint returned',
    });
    return null;
  }
  logFlow('rewind', 'checkpoint created', {
    sessionId,
    messageIndex,
    type: result.checkpoint.type,
    stashRef: result.checkpoint.stashRef.slice(0, 12),
  });

  const point: RewindPoint = {
    id: `rw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    sessionId,
    messageIndex,
    label: shortLabel,
    timestamp: new Date().toISOString(),
    checkpoint: result.checkpoint,
  };

  const points = loadPoints(sessionId);
  points.unshift(point);
  if (points.length > MAX_POINTS_PER_SESSION) points.length = MAX_POINTS_PER_SESSION;
  savePoints(sessionId, points);
  notify();
  return point;
}

/**
 * Restore a session to a rewind point: working tree first, then report the
 * message index the caller should truncate the conversation to.
 *
 * Points created AFTER the restored one are dropped — their snapshots no
 * longer correspond to any reachable state.
 */
export async function rewindToPoint(
  workspaceRoot: string,
  sessionId: string,
  pointId: string,
): Promise<RewindResult> {
  const points = loadPoints(sessionId);
  const point = points.find((p) => p.id === pointId);
  if (!point) {
    return { success: false, error: 'Checkpoint not found — it may belong to a different session.' };
  }

  // Stop is asynchronous at the UI boundary. Refuse to restore while an
  // agent still owns the workspace rather than racing its final tool write.
  if (hasActiveWorkspaceRun(workspaceRoot)) {
    return { success: false, error: 'The agent is still stopping. Try rewind again after the run has fully stopped.' };
  }

  logFlow('rewind', 'restore requested', { sessionId, pointId, stashRef: point.checkpoint.stashRef.slice(0, 12) });
  const restore = await undoCheckpoint(workspaceRoot, point.checkpoint.stashRef);
  if (!restore.success) {
    logFlow('rewind', 'restore FAILED', { sessionId, error: restore.error });
    return { success: false, error: restore.error ?? 'Failed to restore checkpoint.' };
  }
  logFlow('rewind', 'restore ok', { sessionId, messageIndex: point.messageIndex });

  // Keep the restored point and anything older; drop newer points (their
  // snapshots are no longer reachable after the rewind).
  const idx = points.indexOf(point);
  const remaining = points.slice(idx);
  savePoints(sessionId, remaining);
  notify();

  return { success: true, point };
}

/** Remove all rewind points for a session (called when a session is deleted). */
export function clearRewindPoints(sessionId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(`${STORE_PREFIX}${sessionId}`);
  } catch {
    // ignore
  }
  notify();
}
