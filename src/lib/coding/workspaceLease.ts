/**
 * Coordinates agent startup with destructive workspace operations.
 *
 * A reset request reserves the workspace synchronously before it awaits any
 * filesystem work. New runs therefore cannot slip in between the reset's
 * active-run check and its first delete. Completed resets are queued per
 * workspace, while a reset requested during an active run fails immediately.
 */

export class WorkspaceLeaseBusyError extends Error {
  constructor(workspaceRoot: string) {
    super(`Workspace is busy: ${workspaceRoot}`);
    this.name = 'WorkspaceLeaseBusyError';
  }
}

type ReleaseLease = () => void;

interface WorkspaceLeaseState {
  activeRuns: number;
  resetActive: boolean;
  pendingResets: number;
  resetTail: Promise<void>;
}

const workspaceStates = new Map<string, WorkspaceLeaseState>();

export function normalizeWorkspaceLeaseKey(workspaceRoot: string): string {
  const normalized = workspaceRoot.trim().replace(/\\/g, '/');
  const trimmed = normalized.replace(/\/+$/, '');
  const stable = trimmed || (normalized.startsWith('/') ? '/' : normalized);
  return /^[A-Za-z]:\//.test(stable) ? stable.toLowerCase() : stable;
}

function getState(workspaceRoot: string): WorkspaceLeaseState {
  const key = normalizeWorkspaceLeaseKey(workspaceRoot);
  let state = workspaceStates.get(key);
  if (!state) {
    state = {
      activeRuns: 0,
      resetActive: false,
      pendingResets: 0,
      resetTail: Promise.resolve(),
    };
    workspaceStates.set(key, state);
  }
  return state;
}

function maybeForget(workspaceRoot: string, state: WorkspaceLeaseState): void {
  if (state.activeRuns === 0 && !state.resetActive && state.pendingResets === 0) {
    workspaceStates.delete(normalizeWorkspaceLeaseKey(workspaceRoot));
  }
}

/**
 * Acquire a shared run lease synchronously. Returning `null` means a reset is
 * already active or queued, so the caller must not initialize its executor or
 * brain against the workspace.
 */
export function acquireWorkspaceRunLease(workspaceRoot: string): ReleaseLease | null {
  const state = getState(workspaceRoot);
  if (state.resetActive || state.pendingResets > 0) return null;

  state.activeRuns += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.activeRuns = Math.max(0, state.activeRuns - 1);
    maybeForget(workspaceRoot, state);
  };
}

/** True while one or more runs owns this workspace. */
export function hasActiveWorkspaceRun(workspaceRoot: string): boolean {
  return getState(workspaceRoot).activeRuns > 0;
}

/**
 * Run an exclusive reset. The request is reserved synchronously, before the
 * first await, so a run cannot start after the caller checked for activity.
 * `null` means an active run already owns the workspace.
 */
export async function withWorkspaceResetLease<T>(
  workspaceRoot: string,
  work: () => Promise<T>,
): Promise<T | null> {
  const state = getState(workspaceRoot);
  if (state.activeRuns > 0) return null;

  state.pendingResets += 1;
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const previous = state.resetTail;
  const queued = previous.then(() => gate);
  state.resetTail = queued;
  let reservationReleased = false;

  try {
    await previous;
    state.pendingResets = Math.max(0, state.pendingResets - 1);
    reservationReleased = true;
    state.resetActive = true;
    try {
      return await work();
    } finally {
      state.resetActive = false;
      releaseGate();
    }
  } finally {
    // If awaiting the previous reset itself failed, release this request's
    // reservation as well. Normal completion already decremented the count.
    if (!reservationReleased) {
      state.pendingResets = Math.max(0, state.pendingResets - 1);
    }
    if (state.resetTail === queued) {
      state.resetTail = Promise.resolve();
    }
    maybeForget(workspaceRoot, state);
  }
}

/** Test-only cleanup for isolated lease tests. */
export function clearWorkspaceLeasesForTests(): void {
  workspaceStates.clear();
}
