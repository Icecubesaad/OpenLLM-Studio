import { codingAgentChat } from './tauri';
import { foldSystemMessages } from './messageCompat';
import { CODING_TOOLS } from './tools';
import { ToolExecutor } from './toolExecutor';
import { getAgent, SUBAGENT_RESTRICTED_TOOLS, SUBAGENT_REQUIRED_TOOLS, MAX_SUBAGENT_DEPTH, getMaxSubagentsPerSession } from './agents';
import type { AgentDefinition } from './agents';
import { applyOutputLimit, COMPLETION_PATTERNS, MAX_RATE_LIMIT_RETRIES, MODEL_TURN_TIMEOUT_MS } from './agentConstants';
import { isTransientModelError } from './resilience';
import { getSubagentContextBudget, getOutputCapForModel } from './modelTiers';
import { runVerificationGate } from './verification';
import type { PermissionsMap } from './permissions';
import {
  approvalGranted,
  approvalScope,
  type ToolApprovalHandler,
  type ToolApprovalResult,
} from './approval';
import { acquireWorkspaceRunLease } from './workspaceLease';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
// Compaction: import for local use in runSubagent + re-export for stable API.
import {
  COMPACTION_TRIGGER_RATIO,
  MIN_COMPACTION_MESSAGES,
  shouldCompact,
  compactMessages,
  fullReplaceCompact,
  estimateConversationTokens,
  compactToolResultForHistory,
  isHealthyCompactionSummary,
  buildHeuristicCompactionSummary,
} from './compaction';

// ─── Per-session model mutex ───
// Each session gets its own lock so subagents in different sessions can
// run in parallel. Subagents within the same session still serialize to
// avoid context corruption.

interface MutexState {
  queue: Array<{
    resolve: () => void;
    reject: (error: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }>;
  locked: boolean;
  reentrantCount: number;
}

const sessionMutexes = new Map<string, MutexState>();

function getOrCreateMutex(sessionId: string): MutexState {
  let mutex = sessionMutexes.get(sessionId);
  if (!mutex) {
    mutex = { queue: [], locked: false, reentrantCount: 0 };
    sessionMutexes.set(sessionId, mutex);
  }
  return mutex;
}

function cleanupMutex(sessionId: string): void {
  const mutex = sessionMutexes.get(sessionId);
  if (mutex && !mutex.locked && mutex.queue.length === 0) {
    sessionMutexes.delete(sessionId);
  }
}

export async function acquireModelMutex(sessionId: string = 'default', signal?: AbortSignal): Promise<void> {
  const mutex = getOrCreateMutex(sessionId);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (mutex.reentrantCount > 0) {
    mutex.reentrantCount++;
    return;
  }
  if (!mutex.locked) {
    mutex.locked = true;
    mutex.reentrantCount = 1;
    return;
  }
  return new Promise<void>((resolve, reject) => {
    let waiter: MutexState['queue'][number];
    const onAbort = () => {
      const index = mutex.queue.indexOf(waiter);
      if (index !== -1) mutex.queue.splice(index, 1);
      signal?.removeEventListener('abort', onAbort);
      waiter.reject(new DOMException('Aborted', 'AbortError'));
      cleanupMutex(sessionId);
    };
    waiter = {
      resolve: () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
      reject: (error: unknown) => {
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
      signal,
      onAbort,
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    mutex.queue.push(waiter);
  });
}

export function releaseModelMutex(sessionId: string = 'default'): void {
  const mutex = sessionMutexes.get(sessionId);
  if (!mutex) return;
  if (mutex.reentrantCount > 1) {
    mutex.reentrantCount--;
    return;
  }
  mutex.reentrantCount = 0;
  if (mutex.queue.length > 0) {
    let next = mutex.queue.shift();
    while (next && next.signal?.aborted) {
      next.onAbort?.();
      next = mutex.queue.shift();
    }
    if (next) {
      mutex.reentrantCount = 1;
      next.resolve();
    } else {
      mutex.locked = false;
      cleanupMutex(sessionId);
    }
  } else {
    mutex.locked = false;
    cleanupMutex(sessionId);
  }
}

/** Wrap a model API call with mutex acquisition/release for a session. */
export async function callWithMutex<T>(
  fn: () => Promise<T>,
  sessionId: string = 'default',
  signal?: AbortSignal,
): Promise<T> {
  await acquireModelMutex(sessionId, signal);
  try {
    return await fn();
  } finally {
    releaseModelMutex(sessionId);
  }
}

// ─── Background subagent registry ───
// Tracks subagents dispatched with background:true so the parent can poll
// their status via check_subagent / list_subagents tools.

/** A text-only subagent reply at least this long counts as its final report. */
const SUBAGENT_REPORT_MIN_CHARS = 80;

const backgroundSubagents = new Map<string, BackgroundSubagentHandle>();
const sessionSubagentCounts = new Map<string, number>();
const activeSubagentWorkspaceCounts = new Map<string, number>();

function normalizeWorkspaceRoot(root: string): string {
  const normalized = root.trim().replace(/\\/g, '/');
  const trimmed = normalized.replace(/\/+$/, '');
  const stable = trimmed || (normalized.startsWith('/') ? '/' : normalized);
  return /^[A-Za-z]:\//.test(stable) ? stable.toLowerCase() : stable;
}

function sameWorkspaceRoot(left: string | undefined, right: string): boolean {
  return left != null && normalizeWorkspaceRoot(left) === normalizeWorkspaceRoot(right);
}

/** True while a subagent (including a background child) owns this workspace. */
export function hasActiveSubagentForWorkspace(workspaceRoot: string): boolean {
  if ((activeSubagentWorkspaceCounts.get(normalizeWorkspaceRoot(workspaceRoot)) ?? 0) > 0) {
    return true;
  }
  for (const handle of backgroundSubagents.values()) {
    if (handle.status === 'running' && sameWorkspaceRoot(handle.workspaceRoot, workspaceRoot)) {
      return true;
    }
  }
  for (const activity of subagentActivities.values()) {
    if (
      (activity.status === 'starting' || activity.status === 'running') &&
      sameWorkspaceRoot(activity.workspaceRoot, workspaceRoot)
    ) {
      return true;
    }
  }
  return false;
}

/** Generate a unique subagent ID. */
function generateSubagentId(): string {
  return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Build a short human-readable summary of a tool call's primary argument. */
function summarizeToolCall(toolName: string, args: Record<string, unknown>): string {
  const str = (k: string): string => {
    const v = args[k];
    return typeof v === 'string' ? v : '';
  };
  switch (toolName) {
    case 'read_file':
    case 'write_file':
    case 'edit_file':
    case 'apply_patch':
    case 'create_directory':
    case 'delete_path':
    case 'rename_path':
      return str('path') || str('file') || '';
    case 'list_directory':
      return str('path') || '.';
    case 'grep':
    case 'search_code':
    case 'search_codebase':
    case 'find_symbol':
      return str('pattern') || str('query') || str('symbol') || '';
    case 'glob':
      return str('pattern') || '';
    case 'run_command':
    case 'run_tests':
      return str('command') || '';
    case 'get_callers':
    case 'get_callees':
    case 'get_implementations':
    case 'blast_radius':
      return str('symbol') || str('name') || '';
    case 'lsp':
      return `${str('operation') || ''} ${str('symbol') || str('path') || ''}`.trim();
    case 'attempt_completion':
      return 'done';
    default:
      return str('path') || str('query') || str('command') || str('name') || '';
  }
}

// M4: Global concurrency throttle — limits the total number of subagents
// running across ALL batches/sessions to prevent overwhelming the model
// provider (rate limits, memory, context corruption).
const MAX_GLOBAL_SUBAGENT_CONCURRENCY = 6;
let globalSubagentCount = 0;
const globalSubagentQueue: Array<{
  resolve: () => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}> = [];

// M4 (fixed): must return a Promise so the caller can `await` the wait. The
// previous version returned `void` and cast a discarded Promise to `void`,
// so at-cap callers never actually waited — nothing gated concurrency.
async function acquireGlobalConcurrency(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (globalSubagentCount < MAX_GLOBAL_SUBAGENT_CONCURRENCY) {
    globalSubagentCount++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let waiter: (typeof globalSubagentQueue)[number];
    const onAbort = () => {
      const index = globalSubagentQueue.indexOf(waiter);
      if (index !== -1) globalSubagentQueue.splice(index, 1);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    waiter = {
      resolve: () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
      reject: (error: unknown) => {
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
      signal,
      onAbort,
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    globalSubagentQueue.push(waiter);
  });
  // The resolver was invoked by releaseGlobalConcurrency after incrementing
  // the count, so this caller now holds the slot it was waiting for.
}

function releaseGlobalConcurrency(): void {
  globalSubagentCount = Math.max(0, globalSubagentCount - 1);
  let next = globalSubagentQueue.shift();
  while (next && next.signal?.aborted) {
    next.onAbort?.();
    next = globalSubagentQueue.shift();
  }
  if (next) {
    globalSubagentCount++;
    next.resolve();
  }
}

/** Increment the subagent count for a session, enforcing the cap. */
function incrementSessionCount(sessionId: string): boolean {
  const current = sessionSubagentCounts.get(sessionId) ?? 0;
  if (current >= getMaxSubagentsPerSession()) return false;
  sessionSubagentCounts.set(sessionId, current + 1);
  return true;
}

/** Decrement the subagent count when a subagent finishes, so a long session
 *  is not permanently bricked at the cap (the count is a rolling/concurrent
 *  budget, not a lifetime one). */
function decrementSessionCount(sessionId: string): void {
  const current = sessionSubagentCounts.get(sessionId) ?? 0;
  if (current <= 0) return;
  sessionSubagentCounts.set(sessionId, current - 1);
}

function acquireWorkspaceActivity(workspaceRoot: string): void {
  const key = normalizeWorkspaceRoot(workspaceRoot);
  activeSubagentWorkspaceCounts.set(key, (activeSubagentWorkspaceCounts.get(key) ?? 0) + 1);
}

function releaseWorkspaceActivity(workspaceRoot: string): void {
  const key = normalizeWorkspaceRoot(workspaceRoot);
  const current = activeSubagentWorkspaceCounts.get(key) ?? 0;
  if (current <= 1) activeSubagentWorkspaceCounts.delete(key);
  else activeSubagentWorkspaceCounts.set(key, current - 1);
}

/** Check if the session has reached its subagent cap. */
export function isSessionAtCapacity(sessionId: string = 'default'): boolean {
  return (sessionSubagentCounts.get(sessionId) ?? 0) >= getMaxSubagentsPerSession();
}

/** Get the current subagent count for a session. */
export function getSessionSubagentCount(sessionId: string = 'default'): number {
  return sessionSubagentCounts.get(sessionId) ?? 0;
}

/** Register a background subagent handle. */
export function registerBackgroundSubagent(handle: BackgroundSubagentHandle): void {
  backgroundSubagents.set(handle.subagentId, handle);
}

/** Get a background subagent handle by ID. */
export function getBackgroundSubagent(subagentId: string): BackgroundSubagentHandle | undefined {
  return backgroundSubagents.get(subagentId);
}

/** List all background subagents, optionally filtered by session. */
export function listBackgroundSubagents(sessionId?: string): BackgroundSubagentHandle[] {
  const handles = Array.from(backgroundSubagents.values());
  if (!sessionId) return handles;
  return handles.filter((handle) => !handle.sessionId || handle.sessionId === sessionId);
}

/** Update a background subagent's status/result. */
export function updateBackgroundSubagent(subagentId: string, status: BackgroundSubagentHandle['status'], result?: SubagentResult): void {
  const handle = backgroundSubagents.get(subagentId);
  if (handle) {
    handle.status = status;
    if (result) handle.result = result;
  }
}

/** Outcome of a wait_tasks call, in the same order the IDs were requested. */
export interface WaitTasksResult {
  /** Handles that reached a terminal state (completed/failed), input order. */
  handles: BackgroundSubagentHandle[];
  /** IDs that were still running when the timeout elapsed. */
  stillRunning: string[];
  /** IDs that were never registered (typo or already cleaned up). */
  unknown: string[];
  /** True if the timeout elapsed before the wait condition was met. */
  timedOut: boolean;
  /** Wait mode used ('all' | 'any'). */
  mode: 'all' | 'any';
  elapsedMs: number;
}

/**
 * Grok parity (get_task_output with wait_all / wait_any): block until every
 * listed background subagent reaches a terminal state (mode 'all'), or until
 * the first one does (mode 'any'), or until `timeoutMs` elapses. Polls the
 * in-memory registry — no model calls, so this never contends with the
 * parent's mutex.
 */
export async function waitForBackgroundSubagents(
  taskIds: string[],
  timeoutMs: number,
  mode: 'all' | 'any' = 'all',
  sessionId?: string,
): Promise<WaitTasksResult> {
  const started = Date.now();
  const deadline = started + Math.max(0, timeoutMs);
  // Unknown (never-registered) IDs count as terminal — there is nothing to
  // wait for; the tool formats them as errors. Only a registered-but-running
  // handle actually blocks the wait.
  const owned = (h?: BackgroundSubagentHandle) =>
    h && (!sessionId || !h.sessionId || h.sessionId === sessionId) ? h : undefined;
  const isTerminal = (h?: BackgroundSubagentHandle) => !h || h.status !== 'running';

  // Poll every 150ms.
  for (;;) {
    const entries = taskIds.map((id) => ({ id, handle: owned(getBackgroundSubagent(id)) }));
    const met = mode === 'any'
      ? entries.some((e) => isTerminal(e.handle))
      : entries.every((e) => isTerminal(e.handle));
    if (met || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const handles: BackgroundSubagentHandle[] = [];
  const stillRunning: string[] = [];
  const unknown: string[] = [];
  for (const id of taskIds) {
    const h = owned(getBackgroundSubagent(id));
    if (!h) unknown.push(id);
    else if (h.status === 'running') stillRunning.push(id);
    else handles.push(h);
  }

  return {
    handles,
    stillRunning,
    unknown,
    timedOut: stillRunning.length > 0 || (mode === 'all' && unknown.length > 0),
    mode,
    elapsedMs: Date.now() - started,
  };
}

/**
 * Production fix: Clean up completed/failed background subagents that have
 * been sitting in the map for longer than `maxAgeMs`. Prevents unbounded
 * memory growth in long-running sessions with many subagent spawns.
 * Call periodically (e.g. after each agent step or on session switch).
 */
export function cleanupBackgroundSubagents(maxAgeMs: number = 5 * 60 * 1000): number {
  const now = Date.now();
  let removed = 0;
  for (const [id, handle] of backgroundSubagents) {
    if (handle.status !== 'running' && now - handle.startedAt > maxAgeMs) {
      backgroundSubagents.delete(id);
      removed++;
    }
  }
  // Also clean up session counts for sessions with no active subagents.
  for (const [sessionId, count] of sessionSubagentCounts) {
    if (count <= 0) {
      sessionSubagentCounts.delete(sessionId);
    }
  }
  return removed;
}

// ─── Live activity registry (UI progress) ───
// A lightweight pub/sub that emits subagent lifecycle events so the UI can
// render live progress (Claude Code / Codex style). Node-safe: uses a plain
// EventTarget polyfill when window is unavailable (tests / Node).

/** A single tool call made by a subagent, mirrored to the UI for in-card display. */
export interface SubagentToolCall {
  /** Tool name (e.g. "read_file", "grep"). */
  name: string;
  /** Short human-readable summary of the primary argument. */
  summary: string;
  /** Status of this individual call. */
  status: 'running' | 'done' | 'error';
}

/** A single subagent's live activity state, mirrored to the UI. */
export interface SubagentActivity {
  id: string;
  agentName: string;
  description: string;
  status: 'starting' | 'running' | 'completed' | 'failed';
  step: number;
  maxSteps: number;
  /** Human-readable label of the tool currently executing, if any. */
  currentTool?: string;
  /** Files read so far (for display in the inspector). */
  filesRead: string[];
  /** Ordered list of tool calls this subagent has made (for in-card display). */
  toolCalls: SubagentToolCall[];
  startedAt: number;
  endedAt?: number;
  /** Short preview of the result (set on completion). */
  resultPreview?: string;
  /** Parent session ID (for filtering). */
  sessionId?: string;
  /** Workspace owned by this run, used to guard destructive project actions. */
  workspaceRoot?: string;
  /** Shared ID across all subagents in the same batch_task call. */
  batchId?: string;
  /** Review gate for edits made in an isolated engineer worktree. */
  worktreeReview?: SubagentWorktreeReview;
}

const subagentActivities = new Map<string, SubagentActivity>();
let activityTarget: EventTarget | null = null;

/**
 * Retention cap for the activity registry.
 *
 * This map is module-level and used to live for the whole app process:
 * `clearSubagentActivities` existed but was never called from app code, so a
 * long session that spawned many subagents grew it without bound and the
 * inspector had to render every historical card. Finished activities are now
 * evicted oldest-first once the cap is exceeded; live ones are never evicted.
 */
const MAX_RETAINED_ACTIVITIES = 200;

function pruneActivities(): void {
  if (subagentActivities.size <= MAX_RETAINED_ACTIVITIES) return;
  const finished = Array.from(subagentActivities.values())
    .filter((a) => a.status === 'completed' || a.status === 'failed')
    .sort((a, b) => (a.endedAt ?? a.startedAt) - (b.endedAt ?? b.startedAt));
  let excess = subagentActivities.size - MAX_RETAINED_ACTIVITIES;
  for (const activity of finished) {
    if (excess <= 0) break;
    subagentActivities.delete(activity.id);
    excess--;
  }
}

function getActivityTarget(): EventTarget {
  if (!activityTarget) {
    // In Node (tests), EventTarget is available globally in Node 18+.
    // In the browser/Tauri, it's always present.
    const ET = (typeof window !== 'undefined' ? window.EventTarget : globalThis.EventTarget);
    activityTarget = new ET();
  }
  return activityTarget;
}

const ACTIVITY_EVENT = 'subagent-activity';
const SUBAGENT_COMMAND_EVENT = 'subagent-command-output';

/** A completed terminal/test invocation made by a subagent. */
export interface SubagentCommandActivity {
  sessionId?: string;
  agentName: string;
  command: string;
  output: string;
  timestamp: number;
}

/** Subscribe to terminal/test output produced by subagents. */
export function subscribeSubagentCommandActivity(
  cb: (command: SubagentCommandActivity) => void,
): () => void {
  const target = getActivityTarget();
  const handler = (e: Event) => cb((e as CustomEvent<SubagentCommandActivity>).detail);
  target.addEventListener(SUBAGENT_COMMAND_EVENT, handler);
  return () => target.removeEventListener(SUBAGENT_COMMAND_EVENT, handler);
}

function emitSubagentCommandActivity(command: SubagentCommandActivity): void {
  getActivityTarget().dispatchEvent(
    new CustomEvent<SubagentCommandActivity>(SUBAGENT_COMMAND_EVENT, { detail: command }),
  );
}

/** Subscribe to all subagent activity updates. Returns an unsubscribe fn. */
export function subscribeSubagentActivity(cb: (activity: SubagentActivity) => void): () => void {
  const target = getActivityTarget();
  const handler = (e: Event) => cb((e as CustomEvent<SubagentActivity>).detail);
  target.addEventListener(ACTIVITY_EVENT, handler);
  return () => target.removeEventListener(ACTIVITY_EVENT, handler);
}

/** Emit a snapshot to all subscribers (internal). */
function emitSubagentActivity(activity: SubagentActivity): void {
  getActivityTarget().dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: activity }));
}

/** Register / update a subagent activity entry and emit to subscribers. */
export function upsertSubagentActivity(activity: SubagentActivity): void {
  subagentActivities.set(activity.id, activity);
  pruneActivities();
  emitSubagentActivity(activity);
}

/** Get a subagent activity by ID. */
export function getSubagentActivity(id: string): SubagentActivity | undefined {
  return subagentActivities.get(id);
}

/** List all subagent activities, optionally filtered by session. */
export function listSubagentActivities(sessionId?: string): SubagentActivity[] {
  const all = Array.from(subagentActivities.values());
  if (sessionId) return all.filter((a) => a.sessionId === sessionId);
  return all;
}

interface PendingWorktreeReview {
  activityId: string;
  workspaceRoot: string;
  modelName: string;
  sessionId?: string;
  worktreeId: string;
  review: SubagentWorktreeReview;
  busy: boolean;
}

const pendingWorktreeReviews = new Map<string, PendingWorktreeReview>();

/** True while an isolated subagent worktree awaits an explicit merge/discard. */
export function hasPendingSubagentWorktreeReviewForWorkspace(workspaceRoot: string): boolean {
  for (const pending of pendingWorktreeReviews.values()) {
    if (
      sameWorkspaceRoot(pending.workspaceRoot, workspaceRoot) &&
      (pending.review.status === 'pending' || pending.review.status === 'blocked')
    ) {
      return true;
    }
  }
  return false;
}

function updateWorktreeReviewActivity(
  pending: PendingWorktreeReview,
  review: SubagentWorktreeReview,
  suffix: string,
): void {
  pending.review = review;
  const activity = subagentActivities.get(pending.activityId);
  if (!activity) return;
  upsertSubagentActivity({
    ...activity,
    worktreeReview: review,
    resultPreview: `${activity.resultPreview || ''}\n${suffix}`.trim().slice(0, 500),
  });
}

/** Merge isolated edits only after a user presses the review action in the UI. */
export async function approveSubagentWorktreeMerge(activityId: string): Promise<SubagentWorktreeReview> {
  const pending = pendingWorktreeReviews.get(activityId);
  if (!pending) throw new Error('No pending worktree review for this subagent');
  if (pending.busy) return pending.review;
  pending.busy = true;
  try {
    const { getAgentBrain } = await import('./agentBrain');
    const brain = getAgentBrain(pending.workspaceRoot, pending.modelName, pending.sessionId);
    const merge = await brain.mergeWorktreeBack(pending.worktreeId);
    if (!merge.merged) {
      const blocked: SubagentWorktreeReview = {
        status: 'blocked',
        filesChanged: pending.review.filesChanged,
        reason: merge.reason,
      };
      updateWorktreeReviewActivity(pending, blocked, `Worktree merge blocked: ${merge.reason}`);
      return blocked;
    }
    brain.releaseWorktree(pending.worktreeId);
    const merged: SubagentWorktreeReview = {
      status: 'merged',
      filesChanged: merge.filesChanged,
      reason: merge.reason,
    };
    pendingWorktreeReviews.delete(activityId);
    updateWorktreeReviewActivity(pending, merged, `Merged ${merge.filesChanged.length} reviewed file(s) into the workspace.`);
    return merged;
  } finally {
    pending.busy = false;
  }
}

/** Discard isolated edits only after a user explicitly chooses to discard them. */
export async function discardSubagentWorktree(activityId: string): Promise<SubagentWorktreeReview> {
  const pending = pendingWorktreeReviews.get(activityId);
  if (!pending) throw new Error('No pending worktree review for this subagent');
  if (pending.busy) return pending.review;
  pending.busy = true;
  try {
    const { getAgentBrain } = await import('./agentBrain');
    const brain = getAgentBrain(pending.workspaceRoot, pending.modelName, pending.sessionId);
    const removed = await brain.discardWorktree(pending.worktreeId);
    if (!removed) {
      const blocked: SubagentWorktreeReview = {
        status: 'blocked',
        filesChanged: pending.review.filesChanged,
        reason: 'worktree-discard-failed',
      };
      updateWorktreeReviewActivity(pending, blocked, 'Worktree discard failed; changes remain isolated.');
      return blocked;
    }
    const discarded: SubagentWorktreeReview = {
      status: 'discarded',
      filesChanged: pending.review.filesChanged,
      reason: 'discarded-by-user',
    };
    pendingWorktreeReviews.delete(activityId);
    updateWorktreeReviewActivity(pending, discarded, 'Discarded isolated worktree changes.');
    return discarded;
  } finally {
    pending.busy = false;
  }
}

/** Clear activities for a session (call on session switch / clear). */
export function clearSubagentActivities(sessionId?: string): void {
  if (!sessionId) {
    subagentActivities.clear();
  } else {
    for (const [id, a] of subagentActivities) {
      if (a.sessionId === sessionId) subagentActivities.delete(id);
    }
  }
  // Notify subscribers so open panels re-read instead of showing stale cards.
  // Neither consumer reads the event detail; they always re-list.
  getActivityTarget().dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: undefined }));
}

/** Re-tag activities when a draft `temp-*` session is promoted to its DB id.
 *  Without this the Subagents panel (filtered by the new id) loses the run's
 *  earlier cards. Returns the number of activities moved. */
export function remapSubagentActivities(fromSessionId: string, toSessionId: string): number {
  if (!fromSessionId || !toSessionId || fromSessionId === toSessionId) return 0;
  let moved = 0;
  for (const activity of subagentActivities.values()) {
    if (activity.sessionId === fromSessionId) {
      activity.sessionId = toSessionId;
      moved++;
    }
  }
  const count = sessionSubagentCounts.get(fromSessionId);
  if (count !== undefined) {
    sessionSubagentCounts.delete(fromSessionId);
    sessionSubagentCounts.set(toSessionId, (sessionSubagentCounts.get(toSessionId) ?? 0) + count);
  }
  if (moved > 0) {
    getActivityTarget().dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: undefined }));
  }
  return moved;
}

/** Drop only finished activities, keeping live/background runs intact.
 *  Prefer this over clearSubagentActivities() on workspace switch: a blanket
 *  clear wipes cards for runs still going in the background. */
export function evictFinishedSubagentActivities(): number {
  let removed = 0;
  for (const [id, activity] of subagentActivities) {
    if (activity.status === 'completed' || activity.status === 'failed') {
      subagentActivities.delete(id);
      removed++;
    }
  }
  if (removed > 0) {
    getActivityTarget().dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: undefined }));
  }
  return removed;
}

/** Build a rich context seed from structured parent context. */
function buildRichContextSeed(parentContext: ParentContext, contextSeed?: string): string | undefined {
  const parts: string[] = [];
  if (contextSeed) parts.push(contextSeed);
  if (parentContext.filesRead?.length) {
    parts.push(`Files already read: ${parentContext.filesRead.join(', ')}\nDo NOT re-read these files.`);
  }
  if (parentContext.recentSearches?.length) {
    parts.push(`Recent searches performed:\n${parentContext.recentSearches.map(s => `  - ${s}`).join('\n')}`);
  }
  if (parentContext.planState) {
    parts.push(`Current plan state:\n${parentContext.planState}`);
  }
  if (parentContext.pendingEdits?.length) {
    parts.push(`Pending edits (not yet committed):\n${parentContext.pendingEdits.map(e => `  - ${e}`).join('\n')}`);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

// ── ECON-1: subagent read/search dedup ──────────────────────────────────────
// Small models re-read files they already saw — sometimes as an absolute path,
// sometimes relative — and re-run identical greps. Every repeat burns a step,
// context tokens, and a rate-limited API call. These helpers normalize paths
// and detect repeats so runOne can short-circuit them before execution.

/** Normalize a path for dedup comparison: forward slashes, lowercase, leading
 *  slash before a drive letter stripped, relative paths resolved against the
 *  workspace root. `/c:/ws/Dockerfile` and `Dockerfile` must compare equal. */
export function normalizeSubagentPath(raw: string, workspaceRoot: string): string {
  if (!raw) return '';
  let p = raw.trim().replace(/\\/g, '/').toLowerCase();
  p = p.replace(/^\/(?=[a-z]:)/, '').replace(/\/+$/, '');
  if (!p) return '';
  const isAbsolute = /^[a-z]:/.test(p) || p.startsWith('/');
  if (!isAbsolute) {
    const root = workspaceRoot.trim().replace(/\\/g, '/').toLowerCase()
      .replace(/^\/(?=[a-z]:)/, '').replace(/\/+$/, '');
    p = root ? `${root}/${p}` : p;
  }
  return p;
}

export interface SubagentDedupState {
  /** Normalized paths successfully read this run. */
  readFiles: Set<string>;
  /** Exact search keys (tool + normalized primary arg) already run. */
  searchSeen: Set<string>;
}

export function newSubagentDedupState(): SubagentDedupState {
  return { readFiles: new Set(), searchSeen: new Set() };
}

const FILE_SEARCH_TOOLS = new Set(['grep', 'glob', 'list_directory', 'search_code', 'search_codebase']);
// Symbol/code-intel reads (NEW-4): invalidated by edits, so they sit in the
// file-search (edit-sensitive) class — a re-query after an edit is legitimate.
const SYMBOL_SEARCH_TOOLS = new Set([
  'find_symbol', 'get_callers', 'get_callees', 'get_implementations',
  'blast_radius', 'lsp',
]);
// webfetch/websearch/memory_recall are keyed on URL/query and are NOT
// invalidated by file edits, so they dedup unconditionally. Process reads
// (NEW-4) are edit-insensitive too — read_process_output/list_processes
// return the same state over a short window.
const DEDUP_SEARCH_TOOLS = new Set([
  ...FILE_SEARCH_TOOLS,
  ...SYMBOL_SEARCH_TOOLS,
  'webfetch',
  'websearch',
  'memory_recall',
  'read_process_output',
  'list_processes',
]);

function searchKeyFor(toolName: string, args: Record<string, unknown>, workspaceRoot: string): string {
  const pathLike = normalizeSubagentPath(String(args.path || args.dir || ''), workspaceRoot);
  const pattern = String(args.pattern || args.query || args.search || args.url || '').toLowerCase();
  // F3: Include file_pattern in the dedup key so grep/glob with different
  // file_pattern values (e.g. *.ts vs *.js) are not deduped against each other.
  const filePattern = String(args.file_pattern || '').toLowerCase();
  // NEW-4: symbol/LSP/process tools identify their query by different args.
  // Key on whichever is present so identical repeats collapse and different
  // targets do not.
  const symbolPart = String(
    args.symbol_id || args.symbol_ids || args.name || args.names || args.id || '',
  ).toLowerCase();
  const lspPart = toolName === 'lsp'
    ? `:${String(args.operation || '').toLowerCase()}:${String(args.file_path || '').toLowerCase()}:${String(args.line ?? '')}:${String(args.character ?? '')}`
    : '';
  const identity = (pattern || symbolPart || (toolName === 'list_processes' ? '__all__' : '')).trim();
  return `${toolName}:${pathLike}|${identity}|${filePattern}${lspPart}`;
}

/**
 * Return a short-circuit message when this tool call is a redundant repeat,
 * or null to execute it. Read dedup respects edits (a re-read after an edit
 * is legitimate); identical-search dedup applies only while nothing has been
 * edited during this subagent run (explorers never edit → always on).
 */
export function subagentDedupCheck(
  toolName: string,
  args: Record<string, unknown>,
  state: SubagentDedupState,
  workspaceRoot: string,
  editedFiles: Set<string>,
): string | null {
  if (toolName === 'read_file') {
    const raw = String(args.path || args.file || '');
    const norm = normalizeSubagentPath(raw, workspaceRoot);
    if (norm && state.readFiles.has(norm) && !editedFiles.has(norm)) {
      return (
        `[read_file: ${raw}] SKIPPED — already read earlier in this task; the full content is above ` +
        `in this conversation. Do NOT read it again. Use offset/limit only if you need a different section.`
      );
    }
    return null;
  }
  if (DEDUP_SEARCH_TOOLS.has(toolName)) {
    // File/symbol/LSP searches are invalidated by edits (a re-search after an
    // edit is legitimate); web/memory/process lookups are not, so they always dedup.
    const respectsEdits = FILE_SEARCH_TOOLS.has(toolName) || SYMBOL_SEARCH_TOOLS.has(toolName);
    if (!respectsEdits || editedFiles.size === 0) {
      const key = searchKeyFor(toolName, args, workspaceRoot);
      if (key && state.searchSeen.has(key)) {
        return (
          `[${toolName}] SKIPPED — you already ran this exact search (results above). ` +
          `Change the pattern/path or move on. Do not repeat searches.`
        );
      }
    }
  }
  return null;
}

/** Record a successful tool call in the dedup state. */
export function recordSubagentToolForDedup(
  toolName: string,
  args: Record<string, unknown>,
  state: SubagentDedupState,
  workspaceRoot: string,
): void {
  if (toolName === 'read_file') {
    const norm = normalizeSubagentPath(String(args.path || args.file || ''), workspaceRoot);
    if (norm) state.readFiles.add(norm);
  } else if (DEDUP_SEARCH_TOOLS.has(toolName)) {
    state.searchSeen.add(searchKeyFor(toolName, args, workspaceRoot));
  }
}



// ─── Subagent runtime ───

export interface SubagentParams {
  agentName: string;
  description: string;
  workspaceRoot: string;
  modelName: string;
  apiKey?: string | null;
  signal?: AbortSignal;
  onToken?: (token: string, agentName: string) => void;
  onToolDelta?: (delta: unknown, agentName: string) => void;
  onStep?: (step: number, total: number) => void;
  /** Session ID for per-session mutex isolation. Subagents in different
   *  sessions run in parallel; subagents in the same session serialize. */
  sessionId?: string;
  /** Session ID used to tag this subagent's live activity for the UI panel.
   *  Batch subagents run under a derived child `sessionId` (for mutex
   *  parallelism) but must still be grouped under the PARENT session so the
   *  Subagents panel — which filters by the active/parent session — shows
   *  every batch member. Falls back to `sessionId` when unset. */
  parentSessionId?: string;
  /** Optional per-call model override. Takes precedence over the agent's
   *  default model and the parent model. */
  modelOverride?: string;
  /** Context seed to inherit from the parent agent. Contains file reads,
   *  directory listings, and grep results the parent already performed.
   *  Injected as "## Parent Context" so the subagent doesn't waste steps
   *  re-discovering what the parent already knows. */
  contextSeed?: string;
  /** Nesting depth of this subagent. 0 = direct child of the main agent.
   *  At MAX_SUBAGENT_DEPTH, task/batch_task tools are removed. */
  depth?: number;
  /**
   * SEC: inherit the parent's permission map so subagents cannot bypass a
   * restricted trust mode (e.g. B2B `untrusted`). Without this a subagent
   * starts allow-all and auto-approves every tool, ignoring the user's mode.
   */
  permissions?: PermissionsMap;
  /** Inherit the parent's plan-mode restriction (write_file scoped to plans). */
  planMode?: boolean;
  /** Inherit the parent's auto-approve decision. When false, a headless
   *  subagent DENIES tools that would need approval instead of auto-approving. */
  autoApprove?: boolean;
  /** Resolve approval requests through the owning interactive session. */
  onNeedsApproval?: ToolApprovalHandler;
  /** Structured parent context: recent searches, plan state, pending edits. */
  parentContext?: ParentContext;
  /** ID of the parent subagent (for nested background subagents). */
  parentSubagentId?: string;
  /** Optional role label for the agent graph (e.g. "reviewer"). */
  agentRole?: string;
  /** Shared ID across all subagents in the same batch_task call (UI grouping). */
  batchId?: string;
  /** Grok parity (resume_from): ID of a prior background subagent whose
   *  transcript should seed this run. When set, runSubagent continues from the
   *  prior run's conversation instead of starting fresh — saving repeated
   *  exploration when the parent needs a subagent to keep digging. The prior
   *  subagent must be a completed background subagent (its transcript is
   *  captured on SubagentResult at the end of every run). */
  resumeFrom?: string;
  /** Raw prior transcript to resume from. Takes precedence over `resumeFrom`.
   *  Useful for resuming a run that never went through the background registry
   *  (e.g. a sync subagent whose result carried the transcript). */
  resumeTranscript?: SubagentMessage[];
  /** Custom agent definitions (`.openllm/agents/*.md`) this run may resolve.
   *  Without them the roster advertises custom agents the task tool cannot
   *  actually run. */
  customAgents?: AgentDefinition[];
  /** Runtime context window (num_ctx) the local model actually uses. Caps the
   *  tier-based subagent budget so prompts never exceed the loaded window. */
  runtimeCtx?: number;
}

/** Structured context passed from parent to subagent for richer inheritance. */
export interface ParentContext {
  filesRead?: string[];
  recentSearches?: string[];
  planState?: string;
  pendingEdits?: string[];
}

/** Result of a background subagent — stored for later polling. */
export interface BackgroundSubagentHandle {
  subagentId: string;
  agentName: string;
  description: string;
  status: 'running' | 'completed' | 'failed';
  result?: SubagentResult;
  startedAt: number;
  depth: number;
  /** Workspace locked by this background run. Optional for legacy callers. */
  workspaceRoot?: string;
  /** Parent session that owns this handle. */
  sessionId?: string;
  /** ID of the parent subagent, or null if spawned by the main agent. */
  parentSubagentId?: string;
  /** Optional role label (e.g. "reviewer", "tester") for the agent graph. */
  agentRole?: string;
  /** Child subagent IDs spawned by this subagent. */
  childIds?: string[];
}

/** A single message in a subagent's conversation transcript. */
export interface SubagentMessage {
  role: string;
  content: string;
  tool_call_id?: string;
}

/**
 * Cap on the transcript retained on SubagentResult/background handles.
 *
 * The full conversation (including every tool result) can reach the context
 * budget; storing it all on every handle would multiply memory by the number
 * of completed background subagents. We keep the leading system messages
 * (system prompt + compaction summaries, which carry the plan/state) plus the
 * most recent messages — exactly the context a resume run needs. Handles are
 * additionally reaped by cleanupBackgroundSubagents (project switch + 5-min
 * interval), so this is a belt-and-suspenders bound, not the only one.
 */
const MAX_RESUME_TRANSCRIPT_MESSAGES = 200;

/** Cap a transcript for storage, preserving leading system messages + the tail. */
function capTranscript(messages: SubagentMessage[]): SubagentMessage[] {
  if (messages.length <= MAX_RESUME_TRANSCRIPT_MESSAGES) return messages;
  const leadingSystem: SubagentMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') leadingSystem.push(m);
    else break;
  }
  let tail = messages.slice(messages.length - (MAX_RESUME_TRANSCRIPT_MESSAGES - leadingSystem.length));
  // A tail slice can begin with a `tool` result whose declaring assistant turn
  // was truncated away. Replaying a dangling tool message on resume would be
  // rejected by strict providers, so drop leading tool results from the tail.
  while (tail.length > 0 && tail[0].role === 'tool') {
    tail = tail.slice(1);
  }
  return [...leadingSystem, ...tail];
}

export interface SubagentResult {
  result: string;
  stepsUsed: number;
  completed: boolean;
  /** Files the subagent read during its run. Used by the parent agent to
   *  avoid re-reading files the subagent already examined. */
  filesRead?: string[];
  /** Full conversation transcript at the end of the run. Captured so a later
   *  run can resume from it via `resumeFrom`/`resumeTranscript` (Grok parity). */
  transcript?: SubagentMessage[];
  /** Isolated edits are held until the user explicitly merges or discards them. */
  worktreeReview?: SubagentWorktreeReview;
}

export interface SubagentWorktreeReview {
  status: 'pending' | 'blocked' | 'merged' | 'discarded';
  filesChanged: string[];
  reason?: string;
}

function estimateTokenCount(text: string): number {
  // Rough estimate: ~4 characters per token
  return Math.ceil(text.length / 4);
}

/**
 * Run a subagent with a restricted tool set and system prompt.
 * Uses the global model mutex so only one model call runs at a time.
 */
export async function runSubagent(params: SubagentParams): Promise<SubagentResult> {
  const { agentName, description, workspaceRoot, modelName, modelOverride, apiKey, signal, onToken, onToolDelta: _onToolDelta, onStep, sessionId, parentSessionId, contextSeed, depth = 0, parentContext, batchId, resumeFrom, resumeTranscript } = params;

  const agentDef = getAgent(agentName, params.customAgents);
  if (!agentDef) {
    return { result: `Error: Unknown agent "${agentName}"`, stepsUsed: 0, completed: false };
  }

  // Enforce session subagent cap. Background/batch children run on a DERIVED
  // child sessionId (for mutex parallelism), but the spawn budget belongs to
  // the PARENT session — otherwise the common background-by-default path would
  // never count toward the cap and it would silently never bind.
  const sid = sessionId ?? 'default';
  const countSession = parentSessionId ?? sid;
  if (!incrementSessionCount(countSession)) {
    return { result: `Error: Subagent spawn limit reached (${getMaxSubagentsPerSession()} per session). Complete remaining work directly.`, stepsUsed: 0, completed: false };
  }

  const releaseWorkspaceRunLease = acquireWorkspaceRunLease(workspaceRoot);
  if (!releaseWorkspaceRunLease) {
    decrementSessionCount(countSession);
    return {
      result: `Error: Workspace is busy and cannot start subagent "${agentName}" while it is being reset.`,
      stepsUsed: 0,
      completed: false,
    };
  }
  acquireWorkspaceActivity(workspaceRoot);
  let workspaceActivityReleased = false;
  const releaseWorkspaceActivityOnce = (): void => {
    if (workspaceActivityReleased) return;
    workspaceActivityReleased = true;
    releaseWorkspaceActivity(workspaceRoot);
  };
  let workspaceRunLeaseReleased = false;

  if (signal?.aborted) {
    decrementSessionCount(countSession);
    releaseWorkspaceActivityOnce();
    releaseWorkspaceRunLease();
    return { result: '(stopped: user cancelled)', stepsUsed: 0, completed: false };
  }

  // ── GAP #13: Worktree isolation for parallel subagents ──
  // If the agent definition requests worktree isolation, acquire an isolated
  // worktree so parallel engineers don't conflict on the same files.
  let effectiveWorkspaceRoot = workspaceRoot;
  let worktreeId: string | null = null;
  if (agentDef.isolation === 'worktree') {
    try {
      const { getAgentBrain } = await import('./agentBrain');
      const brain = getAgentBrain(workspaceRoot, modelName, sessionId);
      const wtPath = await brain.acquireWorktree(`${agentName}-${Date.now().toString(36)}`);
      effectiveWorkspaceRoot = wtPath;
      worktreeId = wtPath;
    } catch (err) {
      // Isolation is part of the engineer contract. Never downgrade a failed
      // acquisition to the shared workspace, where parallel edits can clobber
      // the parent or another subagent.
      decrementSessionCount(countSession);
      releaseWorkspaceActivityOnce();
      releaseWorkspaceRunLease();
      workspaceRunLeaseReleased = true;
      return {
        result: `Error: Worktree isolation failed for "${agentName}"; refusing to run on the shared workspace: ${err instanceof Error ? err.message : String(err)}`,
        stepsUsed: 0,
        completed: false,
      };
    }
  }

  // Resolve effective model: explicit override > agent default > parent model
  // SG-7: Model router — explore agents (read-only) can use a smaller, faster
  // model for routine "find the function definition" tasks. The parent model
  // is used for edit/general agents that need full reasoning capability.
  // Configure via the agent definition's `model` field or the global
  // EXPLORE_MODEL_OVERRIDE constant below.
  const EXPLORE_MODEL_OVERRIDE: string | null = null; // Set to e.g. 'qwen3-4b' to route explore agents to a small model
  const isExploreAgent = agentDef.name === 'explore' || (
    agentDef.allowedTools !== 'all' &&
    !agentDef.allowedTools.some((t) => ['write_file', 'edit_file', 'apply_patch', 'run_command'].includes(t))
  );
  const effectiveModel = modelOverride
    ?? agentDef.model
    ?? (isExploreAgent && EXPLORE_MODEL_OVERRIDE ? EXPLORE_MODEL_OVERRIDE : modelName);
  // Never budget above what the local runtime can actually hold: the runtime
  // num_ctx (Settings → Optimization) is the real window, so the tier floor
  // is clamped to it instead of overflowing 20k local contexts.
  const effectiveCtx =
    params.runtimeCtx && params.runtimeCtx > 0
      ? Math.min(getSubagentContextBudget(effectiveModel), params.runtimeCtx)
      : getSubagentContextBudget(effectiveModel);

  // Support both maxTurns (Claude Code convention) and maxSteps (legacy)
  const maxSteps = agentDef.maxTurns ?? agentDef.maxSteps ?? 25;
  let systemPrompt = agentDef.systemPrompt || buildDefaultSubagentPrompt(agentDef);

  // Build rich context seed from structured parent context + plain seed
  const effectiveSeed = parentContext
    ? buildRichContextSeed(parentContext, contextSeed)
    : contextSeed;

  // SG-6: Parent context goes in the USER message, not the system prompt.
  // This keeps the system prompt frozen across subagent steps so the KV
  // cache prefix (system + tool schemas) can be reused via --cache-reuse.
  // Previously it was appended to systemPrompt, which changed the prefix
  // every time parent context differed between subagent spawns.
  const parentContextBlock = effectiveSeed
    ? `\n\n## Parent Context\nThe parent agent has already gathered this information. Do NOT re-read these files or re-run these searches:\n${effectiveSeed}`
    : '';

  // Inject depth awareness so the subagent knows its nesting level
  if (depth > 0) {
    systemPrompt += `\n\n## Subagent Depth\nYou are running at nesting depth ${depth}. Maximum depth is ${MAX_SUBAGENT_DEPTH}.`;
  }

  // Inject effort level if specified (controls reasoning depth)
  if (agentDef.effort) {
    systemPrompt += `\n\n## Reasoning Effort\nYour effort level is set to "${agentDef.effort}". Adjust your reasoning depth accordingly: low = concise answers, medium = balanced, high = thorough analysis, xhigh = exhaustive reasoning.`;
  }

  // Build tool definitions filtered to this agent's allowed tools (+ depth restriction)
  const allowedTools = getFilteredTools(agentDef, depth);
  const agentToolsDefs = CODING_TOOLS.filter((t) => allowedTools.has(t.name));
  const toolDefs = agentToolsDefs.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(t.parameters).map(([name, param]) => [
            name,
            { type: param.type, description: param.description },
          ])
        ),
        required: Object.entries(t.parameters)
          .filter(([, param]) => param.required)
          .map(([name]) => name),
      },
    },
  }));

  // Create executor with all tools allowed (the restricted set is enforced by
  // the tool definitions sent to the model — the executor handles the full set
  // so that the subagent's tool output processing works for any allowed tool)
  let executor: ToolExecutor;
  try {
    executor = new ToolExecutor(effectiveWorkspaceRoot, effectiveModel);
  } catch (error) {
    decrementSessionCount(countSession);
    releaseWorkspaceActivityOnce();
    releaseWorkspaceRunLease();
    workspaceRunLeaseReleased = true;
    throw error;
  }
  executor.setModelName(effectiveModel);
  // SEC: inherit the parent's permission map, plan-mode restriction, and
  // auto-approve decision. Without this a subagent starts allow-all and
  // auto-approves every tool — bypassing a restricted trust mode.
  if (params.permissions) executor.setPermissions(params.permissions);
  if (params.planMode) executor.setPlanMode(true);
  executor.setAutoApprove(!!params.autoApprove);
  executor.setDepth(params.depth ?? 0);
  executor.setApprovalHandler(params.onNeedsApproval ?? null);
  executor.setAbortSignal(signal ?? null);

  // ─── Live activity registry ───
  const activityId = generateSubagentId();
  // Tag the activity with the PARENT session so the Subagents panel (filtered
  // by the active/parent session) shows batch members, even though the mutex
  // runs under a derived child sessionId for parallelism.
  const activitySessionId = parentSessionId ?? sessionId;
  const activityEntry: SubagentActivity = {
    id: activityId,
    agentName,
    description,
    status: 'starting',
    step: 0,
    maxSteps,
    filesRead: [],
    toolCalls: [],
    startedAt: Date.now(),
    sessionId: activitySessionId,
    workspaceRoot,
    batchId,
  };
  upsertSubagentActivity(activityEntry);

    // ── GAP #12: Inject brain context into subagent ──
    // Subagents get memory recall + hunk summary + performance hints so they
    // aren't starting from zero. Budget is smaller (800 tokens) to keep focus.
    let brainContextBlock = '';
    try {
      const { getAgentBrain } = await import('./agentBrain');
      const brain = getAgentBrain(workspaceRoot, modelName, sessionId);
      const brainCtx = await brain.getSubagentContext(description);
      if (brainCtx) {
        brainContextBlock = `\n\n## Brain Context\n${brainCtx}`;
      }
    } catch {
      // Brain context injection is best-effort
    }

    // Build initial messages — parent context goes in the user message (SG-6).
    // Fix 4 (Grok resume_from parity): when the parent asks to resume, seed the
    // conversation from the prior run's transcript instead of starting fresh,
    // so the subagent continues digging without repeating exploration.
    let apiMessages: SubagentMessage[] = buildInitialMessages({
      systemPrompt,
      description,
      parentContextBlock,
      brainContextBlock,
      resumeFrom,
      resumeTranscript,
    });

  let stepsUsed = 0;
  let completed = false;
  let lastResult = '';
  let worktreeReview: SubagentWorktreeReview | undefined;
  const filesRead = new Set<string>();
  const editedFilesThisSubagent = new Set<string>();
  // ECON-1: normalized edit set for the dedup checker (raw set stays untouched
  // for the verification gate, which needs real paths).
  const editedFilesNorm = new Set<string>();
  const dedupState = newSubagentDedupState();
  const subagentToolCallIds = new Set<string>();
  const loopHistory: Array<{ toolName: string; primaryArg: string; searchHash: string; wasError: boolean }> = [];
  let consecutiveErrors = 0;
  // ECON-3: dedicated 429 retry counter (exponential backoff).
  let rateLimitRetries = 0;
  // ECON-4: strike counter per repeated-operation key — 2nd strike ends the run.
  const loopStrikes = new Map<string, number>();
  // ECON-4: steps that already got the budget reminder (avoids duplicates on
  // rate-limit retries and trims per-step system-message bloat).
  const remindedSteps = new Set<number>();

  // M4: Acquire global concurrency slot before entering the loop.
  // This prevents all subagents from running simultaneously across batches.
  try {
    await acquireGlobalConcurrency(signal);
  } catch (error) {
    decrementSessionCount(countSession);
    releaseWorkspaceActivityOnce();
    releaseWorkspaceRunLease();
    workspaceRunLeaseReleased = true;
    throw error;
  }
  try {
  for (let step = 0; step < maxSteps; step++) {
    executor.beginStep(step + 1);
    onStep?.(step + 1, maxSteps);

    // Emit live activity update
    activityEntry.status = 'running';
    activityEntry.step = step + 1;
    upsertSubagentActivity({ ...activityEntry });

    // Inject remaining-step budget reminder so the subagent can pace itself.
    // ECON-4: only at the start, every 5th step, and the final two steps —
    // a per-step system message bloated context on every long run.
    if ((step === 0 || (step + 1) % 5 === 0 || step >= maxSteps - 2) && !remindedSteps.has(step)) {
      remindedSteps.add(step);
      const remainingSteps = maxSteps - step;
      apiMessages.push({
        role: 'system',
        content: `[SYSTEM: You have ${remainingSteps} of ${maxSteps} steps remaining. Pace yourself and call attempt_completion before you run out.]`,
      });
    }

    // ─── Loop detection before API call ───
    // Inject corrective prompt if oscillation or repeat is detected
    if (step > 1) {
      const recentWindow = loopHistory.slice(-6);

      // Exact repeat: same (toolName + primaryArg) appeared 3+ times recently
      const seen = new Map<string, number>();
      let duplicateKey = '';
      for (const entry of recentWindow) {
        const key = loopDetectionKey(entry);
        const count = (seen.get(key) || 0) + 1;
        seen.set(key, count);
        if (count >= 3 && entry.primaryArg) { duplicateKey = key; break; }
      }

      // Oscillation: any key repeats >= 3 times across the full window
      let oscillationKey = '';
      if (!duplicateKey && recentWindow.length >= 6) {
        const allCounts = new Map<string, number>();
        for (const entry of recentWindow) {
          if (!entry.primaryArg) continue;
          const key = loopDetectionKey(entry);
          const count = (allCounts.get(key) || 0) + 1;
          allCounts.set(key, count);
          if (count >= 3) { oscillationKey = key; break; }
        }
      }

      // ECON-4: a nudge is not enough for small models. The FIRST strike gets
      // the corrective prompt below; the SECOND strike on the same repeated
      // operation ends the run with whatever findings it has gathered.
      const strikeKey = duplicateKey || oscillationKey;
      if (strikeKey) {
        const strikes = (loopStrikes.get(strikeKey) || 0) + 1;
        loopStrikes.set(strikeKey, strikes);
        if (strikes >= 2) {
          lastResult =
            `Stopped early: repeated the same operation (${strikeKey}) despite a warning. ` +
            `Returning the findings gathered so far — no further exploration was productive.`;
          completed = false;
          break;
        }
      }

      // Consecutive errors on the same tool — chain with else-if to avoid
      // pushing multiple corrective system messages in the same turn.
      if (consecutiveErrors >= 3) {
        const lastTool = loopHistory.length > 0 ? loopHistory[loopHistory.length - 1].toolName : 'unknown';
        apiMessages.push({
          role: 'system',
          content: `[SYSTEM: The tool "${lastTool}" has failed ${consecutiveErrors} times in a row. Stop retrying this operation and call attempt_completion with what you have done so far.]`,
        });
        consecutiveErrors = 0;
      } else if (duplicateKey) {
        apiMessages.push({
          role: 'system',
          content: `[SYSTEM: You are repeating the same operation (${duplicateKey}). Stop and call attempt_completion with what you have done so far, or try a different approach.]`,
        });
      } else if (oscillationKey) {
        apiMessages.push({
          role: 'system',
          content: `[SYSTEM: You are oscillating between the same few operations (${oscillationKey}). Stop and call attempt_completion with a summary of what was accomplished.]`,
        });
      }
    }

    // Compact context before it grows past the trigger threshold.
    // SG-3: Use staged compaction to preserve plan state, verification
    // results, and edited files across compaction (the old compactMessages
    // lost all of this, causing subagents to re-do work).
    if (shouldCompact(apiMessages, effectiveCtx)) {
      const subagentCompactionState: CompactionState = {
        editedFiles: Array.from(editedFilesThisSubagent),
        planState: parentContext?.planState,
      };
      apiMessages = stagedCompact(apiMessages, effectiveCtx, subagentCompactionState);
    }

    let response: { content?: string; tool_calls?: Array<{ id: string; type?: string; function: { name: string; arguments?: string } }> } | undefined;
    try {
      const mutexSessionId = sessionId ?? 'default';
      // Use a UNIQUE stream ID for the subagent so its streaming tokens do NOT
      // leak into the parent chat UI. The parent's agent-token listener filters
      // by `stream_id !== activeSessionId` — if the subagent reused the parent's
      // sessionId, its tool-call JSON would render as stray tool cards in the
      // main conversation. Tagging it with the subagent activity ID isolates it.
      const subagentStreamId = `${mutexSessionId}__${activityId}`;
      response = await callWithMutex(async () => {
        if (apiKey) {
          return await codingAgentChat(effectiveModel, foldSystemMessages(apiMessages), toolDefs, apiKey, null, undefined, signal, subagentStreamId, MODEL_TURN_TIMEOUT_MS);
        }
        return await codingAgentChat(effectiveModel, foldSystemMessages(apiMessages), toolDefs, undefined, null, undefined, signal, subagentStreamId, MODEL_TURN_TIMEOUT_MS);
      }, mutexSessionId, signal);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (signal?.aborted) {
        await executor.rollbackStep();
        lastResult = '(stopped: user cancelled)';
        completed = false;
        break;
      }
      // ECON-3: free-tier providers rate-limit aggressively. Retry the same
      // step after an exponential wait instead of dying on the first 429 —
      // the old behavior broke the whole subagent on ANY model error. 5xx and
      // timeouts are transient too, so they share the same backoff.
      const isTransient = isTransientModelError(err);
      if (isTransient && !signal?.aborted && rateLimitRetries < MAX_RATE_LIMIT_RETRIES) {
        rateLimitRetries++;
        const waitSec = Math.min(30, 2 ** rateLimitRetries);
        await new Promise((r) => setTimeout(r, waitSec * 1000 + Math.floor(Math.random() * 750)));
        if (signal?.aborted) break;
        step--; // the wait must not consume the step budget
        continue;
      }
      await executor.rollbackStep();
      lastResult = `Error: ${errMsg}`;
      completed = false;
      break;
    }

    stepsUsed++;

    if (signal?.aborted) {
      await executor.rollbackStep();
      lastResult = '(stopped: user cancelled)';
      // A cancelled run is terminal but not a completed task: parents waiting
      // on wait_tasks must not treat the partial output as a result.
      completed = false;
      break;
    }

    const content = response.content || '';
    const toolCalls = response.tool_calls || [];

    // Check for text-based completion patterns
    if (content && toolCalls.length === 0) {
      // No tool calls — the subagent is reporting rather than working.
      //
      // Completion here must not depend solely on COMPLETION_PATTERNS: report
      // style agents (explorer/architect/verifier) end with structured output
      // like "RELEVANT FILES: …" or "VERDICT: PASS", which matches none of the
      // prose patterns. Treating that as "keep going" made them loop until
      // maxSteps, wasting the whole step budget and returning nothing useful.
      //
      // Policy: a text-only reply ends the run when the subagent has already
      // done work (used a tool) or the reply is substantive. Only a short
      // text-only reply with no work done gets one nudge to actually start.
      const trimmed = content.trim();
      const didWork = loopHistory.length > 0;
      const substantive = trimmed.length >= SUBAGENT_REPORT_MIN_CHARS;
      if (isCompletionText(trimmed) || didWork || substantive || step >= maxSteps - 1) {
        lastResult = trimmed;
        completed = true;
        break;
      }
      apiMessages.push({ role: 'assistant', content: trimmed });
      apiMessages.push({
        role: 'system',
        content:
          '[SYSTEM: You replied with text but have not used any tool yet. Either make a concrete tool call now, or call attempt_completion with your findings.]',
      });
      executor.endStep();
      continue;
    }

    // Tools safe to run concurrently: pure reads/searches with no shared
    // mutable state (mirrors the main loop's READ_ONLY_TOOLS set).
    const PARALLEL_SAFE_TOOLS = new Set([
      'read_file', 'list_directory', 'glob', 'grep', 'search_code',
      'search_codebase', 'find_symbol', 'get_callers', 'get_callees',
      'get_implementations', 'blast_radius', 'lsp', 'git_status', 'git_diff',
      'memory_recall', 'webfetch', 'websearch', 'read_process_output',
      'list_processes', 'check_subagent', 'list_subagents', 'wait_tasks',
      'skill', 'search_mcp_tools',
    ]);

    // Process tool calls — read-only calls run CONCURRENTLY (Grok parity:
    // a delegated explorer should fan out independent reads/searches instead
    // of serializing them), while mutating/ordering-sensitive calls (edits,
    // commands, completion) stay serial in original order. Tool results are
    // still assembled in call order so the API pairing stays exact.
    if (toolCalls.length > 0) {
      let allResults: { role: string; content: string; tool_call_id?: string }[] = [];
      let hasSuccessfulTool = false;

      // Parse args once and pre-register activity entries in call order so
      // the UI card shows every requested call immediately.
      const parsedArgs = toolCalls.map((tc) => {
        try {
          return JSON.parse(tc.function?.arguments || '{}') as Record<string, unknown>;
        } catch {
          return {};
        }
      });
      const callEntries: SubagentToolCall[] = [];
      toolCalls.forEach((tc, i) => {
        const toolName = tc.function?.name;
        if (toolName) {
          const entry: SubagentToolCall = {
            name: toolName,
            summary: summarizeToolCall(toolName, parsedArgs[i]),
            status: 'running',
          };
          activityEntry.currentTool = toolName;
          activityEntry.toolCalls.push(entry);
          callEntries.push(entry);
        } else {
          callEntries.push({ name: '', summary: '', status: 'running' });
        }
      });
      upsertSubagentActivity({ ...activityEntry, toolCalls: [...activityEntry.toolCalls] });

      // Execute one tool call. Returns the content, error flag, and the
      // command to surface (run_command/run_tests) for the command bridge.
      const runOne = async (
        tc: (typeof toolCalls)[number],
        args: Record<string, unknown>,
      ): Promise<{ resultContent: string; isError: boolean; command?: string }> => {
        const toolName = tc.function?.name;
        subagentToolCallIds.add(tc.id);

        // Allowed-tool gate (sync, never reaches the executor).
        if (!allowedTools.has(toolName)) {
          return {
            resultContent: `Error: Tool "${toolName}" is not available for this agent. Available tools: ${Array.from(allowedTools).join(', ')}`,
            isError: true,
          };
        }

        // ECON-1: short-circuit redundant reads/searches BEFORE execution.
        // Small models re-read files (absolute AND relative forms) and re-run
        // identical greps; each repeat burns a step, context tokens, and a
        // rate-limited API call. The skip message tells the model the content
        // is already above, so it converges instead of churning.
        const dedupMsg = subagentDedupCheck(toolName, args, dedupState, effectiveWorkspaceRoot, editedFilesNorm);
        if (dedupMsg) {
          return { resultContent: dedupMsg, isError: false };
        }

        const execResult = await executor.executeToolWithLimits(toolName, args);
        let resultContent = execResult.result;

        // SEC: approval-required tools. A headless subagent cannot pause for a
        // human to approve, so it must NOT auto-approve unless the parent is in
        // auto-approve mode (auto mode / high trust maps everything to allow,
        // so needsApproval only fires here when the parent actually requires
        // confirmation). Auto-approving here was a security bypass: a subagent
        // under a restricted (untrusted/low/medium) parent could run terminal
        // or destructive tools that the user had gated behind confirmation.
        if (execResult.needsApproval) {
          let approved: ToolApprovalResult = false;
          if (params.autoApprove && execResult.command) {
            approved = { approved: true, scope: 'session' };
          } else if (params.onNeedsApproval && !signal?.aborted) {
            try {
              approved = await params.onNeedsApproval({
                sessionId: parentSessionId ?? sessionId,
                toolName,
                args,
                command: execResult.command ?? '',
                toolCallId: `${activityId}:${tc.id}`,
              });
            } catch {
              approved = false;
            }
          }

          // Abort can race the approval callback. Re-check immediately before
          // replay so a delegated command/write never starts after Stop.
          if (signal?.aborted) approved = 'skip';
          if (approvalGranted(approved) && signal?.aborted) approved = 'skip';
          if (approvalGranted(approved) && execResult.command && !signal?.aborted) {
            if (execResult.command.startsWith('__TOOL__')) {
              const approvedTool = execResult.command.slice('__TOOL__'.length);
              const approvedResult = await executor.executeToolWithPermission(
                approvedTool,
                args,
                'allow',
                approvalScope(approved),
              );
              resultContent = approvedResult.result;
              if (approvedResult.pendingEdit) {
                execResult.pendingEdit = approvedResult.pendingEdit;
              }
              if (approvedResult.pendingEdits) {
                execResult.pendingEdits = approvedResult.pendingEdits;
              }
            } else if (execResult.command.startsWith('__DELETE__') || execResult.command.startsWith('__RENAME__')) {
              resultContent = await executor.runApprovedFileOperation(execResult.command);
            } else {
              resultContent = await executor.runApprovedCommand(execResult.command);
            }
          } else if (approved === 'skip') {
            resultContent = '[SYSTEM: The user skipped this tool. Do not retry it; continue with the remaining task.]';
          } else {
            resultContent = 'Error: Tool approval was denied or unavailable; no action was executed.';
          }
        }

        resultContent = applyOutputLimit(resultContent, getOutputCapForModel(effectiveModel));

        // Track every edit, including multi-file batch_patch results.
        const trackedEdits = execResult.pendingEdits?.length
          ? execResult.pendingEdits
          : execResult.pendingEdit
            ? [execResult.pendingEdit]
            : [];
        if (trackedEdits.length > 0) {
          resultContent += ` [edit ids: ${trackedEdits.map((edit) => edit.id).join(', ')}]`;
          for (const edit of trackedEdits) {
            editedFilesThisSubagent.add(edit.path);
            editedFilesNorm.add(normalizeSubagentPath(edit.path, effectiveWorkspaceRoot));
          }
        }

        const isError = resultContent.toLowerCase().startsWith('error');
        let command: string | undefined;
        if (toolName === 'run_command' || toolName === 'run_tests') {
          command = typeof args.command === 'string' && args.command.trim()
            ? args.command
            : toolName === 'run_tests'
              ? 'run_tests'
              : 'command';
        }
        return { resultContent, isError, command };
      };

      // Partition indices: parallel-safe reads first, everything else serial.
      const parallelIdx: number[] = [];
      const serialIdx: number[] = [];
      toolCalls.forEach((tc, i) => {
        const name = tc.function?.name ?? '';
        (PARALLEL_SAFE_TOOLS.has(name) ? parallelIdx : serialIdx).push(i);
      });

      // Execute — parallel batch concurrently, serial batch in order.
      // Promise.allSettled (not Promise.all): one failing read must not
      // discard the results its siblings already produced — a rejected call
      // becomes an error result so the assembly loop still runs for every
      // call (same pattern runBatchSubagents uses).
      const outcomes = new Array<Awaited<ReturnType<typeof runOne>>>(toolCalls.length);
      await Promise.allSettled(parallelIdx.map(async (i) => {
        try {
          outcomes[i] = await runOne(toolCalls[i], parsedArgs[i]);
        } catch (err) {
          outcomes[i] = {
            resultContent: `Error: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          };
        }
      }));
      for (const i of serialIdx) {
        try {
          outcomes[i] = await runOne(toolCalls[i], parsedArgs[i]);
        } catch (err) {
          outcomes[i] = {
            resultContent: `Error: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          };
        }
      }

      // Assemble in ORIGINAL call order: flip activity status, push tool
      // results, surface commands, record loop history and file reads.
      for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i];
        const toolName = tc.function?.name ?? '';
        const args = parsedArgs[i];
        const { resultContent, isError, command } = outcomes[i];

        if (!isError) hasSuccessfulTool = true;

        // Flip this call's activity entry status
        const entry = callEntries[i];
        if (entry && entry.name === toolName && entry.status === 'running') {
          entry.status = isError ? 'error' : 'done';
        }

        allResults.push({ role: 'tool', tool_call_id: tc.id, content: resultContent });

        // Surface subagent terminal/test output in the Command Output history
        if (command) {
          emitSubagentCommandActivity({
            sessionId: activitySessionId,
            agentName,
            command,
            output: resultContent,
            timestamp: Date.now(),
          });
        }

        // Track loop history
        const primaryArg = String(args.path || args.command || args.query || args.search || '');
        const searchHash = String(args.search || '').slice(0, 80);
        loopHistory.push({ toolName, primaryArg, searchHash, wasError: isError });
        // Track files read for parent context inheritance
        if (toolName === 'read_file' && !isError && primaryArg) {
          filesRead.add(primaryArg);
          activityEntry.filesRead = Array.from(filesRead);
        }
        // ECON-1: record successful reads/searches so repeats get short-circuited.
        if (!isError) {
          recordSubagentToolForDedup(toolName, args, dedupState, effectiveWorkspaceRoot);
        }
      }
      upsertSubagentActivity({ ...activityEntry, toolCalls: [...activityEntry.toolCalls] });

      // Update consecutive error counter
      consecutiveErrors = hasSuccessfulTool ? 0 : consecutiveErrors + 1;

      // Add messages to the API conversation (assistant + tool results)
      apiMessages.push({
        role: 'assistant',
        content: content || '',
      });

      for (const r of allResults) {
        apiMessages.push(r as { role: 'tool'; content: string; tool_call_id: string });
      }

      // Stream token to parent if callback provided
      onToken?.(content, agentName);
    }

    // Check for completion via attempt_completion tool call.
    // The previous implementation checked response.content for "__COMPLETION__"
    // but that marker lives in the tool result, not the LLM's text output,
    // so the check never fired — causing an extra API call where the model
    // would ramble/hallucinate after seeing the completion marker in context.
    const hadAttemptCompletion = toolCalls.some(tc => tc.function?.name === 'attempt_completion');
    if (hadAttemptCompletion) {
      // ── Subagent verification gate (SG-2) ──
      // Verify edited files before allowing the subagent to report "done".
      // If verification fails, inject the error and let the subagent fix it
      // (up to 2 extra steps). This prevents subagents from shipping broken
      // code back to the parent agent.
      if (editedFilesThisSubagent.size > 0 && step < maxSteps - 2) {
        try {
          const gate = await runVerificationGate({
            workspaceRoot: effectiveWorkspaceRoot,
            paths: Array.from(editedFilesThisSubagent),
          });
          if (!gate.passed) {
            // Don't complete — inject error and let the subagent fix it.
            const failSummary = gate.results
              .filter((r) => !r.passed)
              .map((r) => `${r.command}: ${(r.stderr || r.stdout).slice(0, 300)}`)
              .join('\n');
            apiMessages.push({
              role: 'system',
              content: `[SYSTEM: Verification FAILED. You cannot complete until these errors are fixed:\n${failSummary}\nFix the errors and try again.]`,
            });
            // Don't break — let the loop continue so the subagent can fix.
            executor.endStep();
            continue;
          }
        } catch {
          // Verification infrastructure error — don't block completion.
        }
      }

      const attemptCall = toolCalls.find(tc => tc.function?.name === 'attempt_completion');
      let summary = 'Task complete';
      if (attemptCall) {
        try {
          const args = JSON.parse(attemptCall.function.arguments || '{}');
          summary = String(args.summary || args.result || 'Task complete');
        } catch {
          // Fall back to default summary if arguments are malformed.
        }
      }
      lastResult = summary;
      completed = true;
      break;
    }

    // Guard against empty responses — an empty turn is a model failure,
    // not a completed task. Never report completed:true for it.
    if (!content && toolCalls.length === 0) {
      await executor.rollbackStep();
      lastResult = '(stopped: empty model response)';
      completed = false;
      break;
    }

    // Check token budget — stop if we're getting too long
    const totalTokens = estimateTokenCount(JSON.stringify(apiMessages));
    if (totalTokens > effectiveCtx) {
      await executor.rollbackStep();
      lastResult = `(stopped: context budget exceeded after ${step + 1} steps)`;
      // Context exhaustion is a stop, not a completion — the task may be
      // partially done and the parent must know it did not finish cleanly.
      completed = false;
      break;
    }

    executor.endStep();
  }
  } finally {
    // Background processes belong to the subagent run, not to the process
    // lifetime. Always tear them down before releasing the run lease.
    try {
      if (typeof executor.killOwnedProcesses === 'function') {
        await executor.killOwnedProcesses();
      }
    } catch {
      // Process cleanup is best-effort; preserve the subagent result and finish teardown.
    }
    // M4: Release global concurrency slot so waiting subagents can proceed.
    releaseGlobalConcurrency();
    // M2 (fixed): decrement MUST run in finally — an exception in the loop
    // (compaction, executor, verification) would otherwise permanently burn
    // a session cap slot. The count is a rolling/concurrent budget.
    decrementSessionCount(countSession);
    // Keep isolated edits out of the main workspace until the user explicitly
    // approves a merge. A dirty worktree remains reserved while it is pending
    // review; this is safer than silently copying model changes into the user's
    // checkout or releasing a dirty worktree back into the pool.
    if (worktreeId) {
      try {
        const { getAgentBrain } = await import('./agentBrain');
        const brain = getAgentBrain(workspaceRoot, modelName, sessionId);
        const changes = await brain.getWorktreeChanges(worktreeId);
        if (changes.safe && changes.filesChanged.length === 0) {
          brain.releaseWorktree(worktreeId);
        } else {
          brain.markWorktreeAwaitingReview(worktreeId);
          worktreeReview = {
            status: 'pending',
            filesChanged: changes.filesChanged,
            reason: changes.reason,
          };
          pendingWorktreeReviews.set(activityId, {
            activityId,
            workspaceRoot,
            modelName,
            sessionId,
            worktreeId,
            review: worktreeReview,
            busy: false,
          });
        }
      } catch (error) {
        // Preserve the isolated worktree for a later explicit discard/merge
        // attempt even when status inspection itself fails.
        try {
          const { getAgentBrain } = await import('./agentBrain');
          const brain = getAgentBrain(workspaceRoot, modelName, sessionId);
          brain.markWorktreeAwaitingReview(worktreeId);
          worktreeReview = {
            status: 'blocked',
            filesChanged: [],
            reason: `worktree-review-failed:${errorText(error)}`,
          };
          pendingWorktreeReviews.set(activityId, {
            activityId,
            workspaceRoot,
            modelName,
            sessionId,
            worktreeId,
            review: worktreeReview,
            busy: false,
          });
        } catch {
          // The worktree remains isolated; do not risk a shared-workspace merge.
        }
      }
    }
    if (!workspaceRunLeaseReleased) {
      workspaceRunLeaseReleased = true;
      releaseWorkspaceRunLease();
    }
    releaseWorkspaceActivityOnce();
  }

  // Emit final activity state
    activityEntry.status = completed ? 'completed' : 'failed';
    activityEntry.endedAt = Date.now();
    activityEntry.worktreeReview = worktreeReview;
    const reviewNotice = worktreeReview
      ? worktreeReview.status === 'pending'
        ? `\n[${worktreeReview.filesChanged.length} isolated file(s) await explicit review before merge]`
        : `\n[isolated worktree requires manual action: ${worktreeReview.reason || worktreeReview.status}]`
      : '';
    activityEntry.resultPreview = `${lastResult}${reviewNotice}`.slice(0, 500);
    upsertSubagentActivity({ ...activityEntry });

    // Capture the final transcript so a later run can resume from here (Fix 4).
    // Note: apiMessages may have been reassigned by stagedCompact — the compacted
    // version is exactly the right thing to resume from. Capped for storage
    // (leading system messages + tail) so handles don't retain every tool result.
    // Caveat: assistant messages never carry tool_calls arrays (pre-existing
    // live-loop shape), so a resumed transcript replays tool results by
    // tool_call_id without their declaring assistant call — same shape the
    // loop already sends each turn.
    return {
      result: lastResult,
      stepsUsed,
      completed,
      filesRead: Array.from(filesRead),
      transcript: capTranscript(apiMessages),
      worktreeReview,
    };
  }

/**
 * Run a subagent in the background. Returns a handle immediately.
 * The parent can poll via check_subagent / list_subagents.
 */
export function runSubagentBackground(params: SubagentParams): BackgroundSubagentHandle {
  const subagentId = generateSubagentId();
  const depth = params.depth ?? 0;
  const handle: BackgroundSubagentHandle = {
    subagentId,
    agentName: params.agentName,
    description: params.description,
    status: 'running',
    startedAt: Date.now(),
    depth,
    workspaceRoot: params.workspaceRoot,
    sessionId: params.parentSessionId ?? params.sessionId,
    parentSubagentId: params.parentSubagentId,
    agentRole: params.agentRole,
    childIds: [],
  };
  registerBackgroundSubagent(handle);

  // Register this child on the parent's childIds list (agent graph)
  if (params.parentSubagentId) {
    const parent = getBackgroundSubagent(params.parentSubagentId);
    if (parent) {
      if (!parent.childIds) parent.childIds = [];
      parent.childIds.push(subagentId);
    }
  }

  // Fire and forget — update the handle when done
  runSubagent(params)
    .then((result) => {
      updateBackgroundSubagent(subagentId, 'completed', result);
    })
    .catch((err) => {
      updateBackgroundSubagent(subagentId, 'failed', {
        result: `Error: ${err instanceof Error ? err.message : String(err)}`,
        stepsUsed: 0,
        completed: false,
      });
    });

  return handle;
}

/**
 * Run multiple subagents in parallel. Each gets its own derived session ID
 * so they don't serialize on each other's mutex. Results are returned in
 * the same order as the input tasks.
 */
export async function runBatchSubagents(
  tasks: Array<Omit<SubagentParams, 'depth'>>,
  parentDepth: number = 0,
): Promise<SubagentResult[]> {
  const childDepth = parentDepth + 1;

  // Check depth limit
  if (childDepth > MAX_SUBAGENT_DEPTH) {
    return tasks.map(() => ({
      result: `Error: Maximum subagent depth (${MAX_SUBAGENT_DEPTH}) reached. Cannot spawn nested subagents.`,
      stepsUsed: 0,
      completed: false,
    }));
  }

  // Check session capacity. Over-capacity tasks fail loudly with an error —
  // never a bare '__PENDING__' sentinel parents could mistake for real output.
  const sessionId = tasks[0]?.sessionId ?? 'default';
  const available = getMaxSubagentsPerSession() - getSessionSubagentCount(sessionId);
  if (available < tasks.length) {
    return tasks.map(() => ({
      result: `Error: Subagent spawn limit reached (${getMaxSubagentsPerSession()} per session). Complete remaining work directly.`,
      stepsUsed: 0,
      completed: false,
    }));
  }

  // Dispatch all in parallel — each with its own derived session ID so they
  // don't serialize on the mutex, but tagged with the PARENT session id so the
  // Subagents panel (filtered by the active session) shows every member.
  // Promise.allSettled guarantees one subagent throwing can't hide its siblings:
  // a rejection is converted to a normal failed result instead of rejecting the
  // whole batch.
  const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const parentSessionId = sessionId;
  const settled = await Promise.allSettled(
    tasks.map((task, i) => {
      const childSessionId = `${task.sessionId ?? 'default'}-sub-${i}`;
      return runSubagent({ ...task, sessionId: childSessionId, parentSessionId, depth: childDepth, batchId });
    }),
  );

  return settled.map((outcome) => {
    if (outcome.status === 'fulfilled') return outcome.value;
    const err = outcome.reason;
    return {
      result: `Error: ${err instanceof Error ? err.message : String(err)}`,
      stepsUsed: 0,
      completed: false,
    };
  });
}

function getFilteredTools(agentDef: AgentDefinition, depth: number = 0): Set<string> {
  const allowed = agentDef.allowedTools === 'all'
    ? CODING_TOOLS.map((t) => t.name)
    : agentDef.allowedTools;
  let filtered = allowed.filter((n) => !SUBAGENT_RESTRICTED_TOOLS.has(n));

  // Remove disallowedTools (Claude Code parity)
  if (agentDef.disallowedTools && agentDef.disallowedTools.length > 0) {
    const deny = new Set(agentDef.disallowedTools);
    filtered = filtered.filter((n) => !deny.has(n));
  }

  // At max depth, remove task and batch_task so the subagent can't nest further
  if (depth >= MAX_SUBAGENT_DEPTH) {
    filtered = filtered.filter((n) => n !== 'task' && n !== 'batch_task');
  }

  // Always grant the completion signal. Several agent definitions (explore,
  // explorer, architect, general) omit attempt_completion from allowedTools
  // even though their prompts require it; without this a subagent has no way
  // to end its run except exhausting maxSteps.
  const result = new Set(filtered);
  for (const required of SUBAGENT_REQUIRED_TOOLS) {
    if (CODING_TOOLS.some((t) => t.name === required)) result.add(required);
  }

  return result;
}

function loopDetectionKey(entry: { toolName: string; primaryArg: string; searchHash: string }): string {
  return entry.searchHash && (entry.toolName === 'edit_file' || entry.toolName === 'write_file')
    ? `${entry.toolName}::${entry.primaryArg}::${entry.searchHash}`
    : `${entry.toolName}::${entry.primaryArg}`;
}

function buildMessages(
  systemPrompt: string,
  description: string,
): { role: string; content: string }[] {
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: description },
  ];
}

/**
 * Build the initial apiMessages for a subagent run.
 *
 * When the parent passes `resumeFrom` (a prior background subagent ID) or a
 * raw `resumeTranscript`, the conversation is seeded from the prior run's
 * transcript: the old system prompt is replaced with the current one, the
 * conversation history (including compaction summaries) is preserved, and the
 * new instructions arrive as a fresh user turn. Falls back to a clean start
 * (with a note) when the requested transcript is unavailable.
 */
function buildInitialMessages(opts: {
  systemPrompt: string;
  description: string;
  parentContextBlock: string;
  brainContextBlock: string;
  resumeFrom?: string;
  resumeTranscript?: SubagentMessage[];
}): SubagentMessage[] {
  const fullDescription = opts.description + opts.parentContextBlock + opts.brainContextBlock;

  // Priority: explicit transcript > background registry lookup by ID.
  let prior = opts.resumeTranscript;
  let resumeNote = '';
  if (!prior && opts.resumeFrom) {
    const handle = getBackgroundSubagent(opts.resumeFrom);
    prior = handle?.result?.transcript;
    if (!prior || prior.length === 0) {
      resumeNote = `\n\n[NOTE: resume_from "${opts.resumeFrom}" has no recoverable transcript (it may have been cleaned up or never completed) — starting fresh.]`;
    }
  }

  if (!prior || prior.length === 0) {
    return buildMessages(opts.systemPrompt, fullDescription + resumeNote);
  }

  // Replace the prior system prompt with the current one (the agent definition
  // or depth/effort injections may differ); keep the rest of the history. The
  // prior run's per-step budget reminders ("[SYSTEM: You have N of M steps
  // remaining]") are stale — the resumed run pushes its own each step — so
  // drop them to avoid contradicting budgets in the model's context.
  const history = (prior[0]?.role === 'system' ? prior.slice(1) : prior).filter(
    (m) => !(m.role === 'system' && /You have \d+ of \d+ steps remaining/.test(m.content)),
  );
  return [
    { role: 'system', content: opts.systemPrompt },
    ...history,
    {
      role: 'user',
      content:
        `[RESUMING PREVIOUS SUBAGENT RUN — continue from where you left off. Do not redo work already shown above.]\n\n` +
        fullDescription,
    },
  ];
}

function buildDefaultSubagentPrompt(agentDef: AgentDefinition): string {
  const toolList = agentDef.allowedTools === 'all'
    ? 'all available tools'
    : agentDef.allowedTools.join(', ');
  return `You are "${agentDef.displayName}" — ${agentDef.description}.

Available tools: ${toolList}

Work autonomously and call attempt_completion when done. Keep responses concise and focused.`;
}

function isCompletionText(text: string): boolean {
  return COMPLETION_PATTERNS.some((p) => p.test(text));
}

// ─── Auto-compaction (full-replace + staged pipeline) ───
// Core full-replace logic lives in ./compaction.ts. Re-exported for stable API.

export {
  COMPACTION_TRIGGER_RATIO,
  MIN_COMPACTION_MESSAGES,
  shouldCompact,
  compactMessages,
  fullReplaceCompact,
  estimateConversationTokens,
  compactToolResultForHistory,
  isHealthyCompactionSummary,
  buildHeuristicCompactionSummary,
};

/** Heuristic activity summary used by stagedCompact Tier 3. */
function buildCompactionSummary(messages: { role: string; content: string }[]): string {
  const fileOps: string[] = [];
  const decisions: string[] = [];

  for (const m of messages) {
    const c = m.content || '';
    if (m.role === 'tool') {
      if (c.includes('Updated ') || c.includes('Created ') || c.includes('Deleted ') || c.includes('Renamed ')) {
        fileOps.push(c.split('\n')[0]);
      }
    } else if (m.role === 'assistant') {
      const sentences = c.split(/[.!?\n]+/).filter((s) => s.trim().length > 20);
      if (sentences.length > 0) {
        decisions.push(sentences.slice(0, 2).join('. '));
      }
    }
  }

  const parts: string[] = [];
  if (fileOps.length > 0) {
    parts.push(`File operations (${fileOps.length}): ${fileOps.slice(0, 10).join('; ')}`);
  }
  if (decisions.length > 0) {
    parts.push(`Decisions: ${decisions.slice(0, 3).join(' | ')}`);
  }

  return parts.length > 0
    ? parts.join('\n\n')
    : `(${messages.length} messages were compacted)`;
}

// ─── Staged compaction pipeline (4.5) ───
// Replaces the lossy sliding-window approach with a 4-tier pipeline that
// preserves plan state, verification results, todos, and decisions.
// Modeled after opencode's compaction.ts (PRUNE_MINIMUM=20k, PROTECT=40k,
// TOOL_OUTPUT_MAX=2k, TAIL_TURNS=2) but extended with structured state.

const TOOL_RESULT_SNIP_THRESHOLD = 3000; // Tier 1: chars before snipping
const MICROCOMPACT_RATIO = 0.60;         // Tier 2: budget ratio to trigger
const STRUCTURED_SUMMARY_RATIO = 0.80;   // Tier 3: budget ratio to trigger
const HARD_WINDOW_RATIO = 0.95;          // Tier 4: budget ratio (last resort)

export interface CompactionState {
  /** Current plan/todos that MUST survive compaction. */
  planState?: string;
  /** Verification results (pass/fail) that MUST survive compaction. */
  verificationResults?: string[];
  /** Files touched this run. */
  editedFiles?: string[];
  /** Key decisions made. */
  decisions?: string[];
  /** Open errors not yet resolved. */
  openErrors?: string[];
}

/**
 * Tier 1 — Snip: replace large tool results with 1-line summaries.
 * The model can re-read files if it needs the full content.
 */
export function snipToolResults(
  messages: { role: string; content: string; tool_call_id?: string }[],
): { role: string; content: string; tool_call_id?: string }[] {
  return messages.map((m) => {
    if (m.role !== 'tool' || m.content.length <= TOOL_RESULT_SNIP_THRESHOLD) return m;
    const firstLine = m.content.split('\n')[0].slice(0, 200);
    const lines = m.content.split('\n').length;
    return {
      ...m,
      content: `[Snipped: ${m.content.length} chars / ~${lines} lines] ${firstLine}...`,
    };
  });
}

/**
 * Tier 2 — Microcompact: collapse consecutive read/search tool results
 * into a single "Read N files: [list]" summary.
 */
export function microcompactReads(
  messages: { role: string; content: string; tool_call_id?: string }[],
): { role: string; content: string; tool_call_id?: string }[] {
  const result: typeof messages = [];
  let consecutiveReads: string[] = [];

  const flushReads = () => {
    if (consecutiveReads.length > 1) {
      result.push({
        role: 'tool',
        content: `[Microcompacted: ${consecutiveReads.length} read/search results] Files: ${consecutiveReads.join(', ')}`,
        tool_call_id: `micro-${Date.now()}`,
      });
    } else if (consecutiveReads.length === 1) {
      // Single read — keep as-is (already in result from the loop below).
    }
    consecutiveReads = [];
  };

  for (const m of messages) {
    // Detect if this is a read-only tool result by checking if the previous
    // assistant message called a read tool. We use a heuristic: tool results
    // that start with file content patterns or "Skipped:" are reads.
    const isReadResult = m.role === 'tool' && (
      m.content.startsWith('Skipped:') ||
      m.content.startsWith('1|') ||
      m.content.startsWith('// ') ||
      m.content.startsWith('import ') ||
      m.content.startsWith('export ') ||
      m.content.startsWith('const ') ||
      m.content.startsWith('function ') ||
      m.content.startsWith('#') ||
      m.content.startsWith('<') ||
      m.content.startsWith('{') ||
      m.content.includes('Total files:') ||
      m.content.includes('matches found')
    );

    if (isReadResult && m.content.length > 200) {
      const pathMatch = m.content.match(/^(?:Skipped: You already read |Reading )"?([^"\n]+)/);
      consecutiveReads.push(pathMatch?.[1] || `read-${consecutiveReads.length}`);
      if (consecutiveReads.length === 1) {
        // Keep the first read in case we don't get a consecutive run.
        result.push(m);
      }
    } else {
      flushReads();
      result.push(m);
    }
  }
  flushReads();
  return result;
}

/**
 * Tier 3 — Structured summary: build a compaction summary that explicitly
 * preserves plan state, verification results, todos, decisions, and errors.
 * This is the key improvement over the lossy sliding window.
 */
export function buildStructuredSummary(
  messages: { role: string; content: string }[],
  state: CompactionState,
): string {
  const parts: string[] = [];

  // Always preserve plan/todos.
  if (state.planState) {
    parts.push(`## Plan\n${state.planState}`);
  }

  // Preserve verification results.
  if (state.verificationResults && state.verificationResults.length > 0) {
    parts.push(`## Verification\n${state.verificationResults.join('\n')}`);
  }

  // Preserve edited files.
  if (state.editedFiles && state.editedFiles.length > 0) {
    parts.push(`## Files Touched\n${state.editedFiles.map(f => `- ${f}`).join('\n')}`);
  }

  // Preserve decisions.
  if (state.decisions && state.decisions.length > 0) {
    parts.push(`## Decisions\n${state.decisions.map(d => `- ${d}`).join('\n')}`);
  }

  // Preserve open errors.
  if (state.openErrors && state.openErrors.length > 0) {
    parts.push(`## Open Errors\n${state.openErrors.map(e => `- ${e}`).join('\n')}`);
  }

  // Extract file operations and key decisions from the messages being compacted.
  const heuristic = buildCompactionSummary(messages);
  if (heuristic && !heuristic.startsWith('(')) {
    parts.push(`## Activity Summary\n${heuristic}`);
  }

  return parts.join('\n\n');
}

/**
 * Staged compaction: apply tiers 1-4 based on context pressure.
 * Returns compacted messages. Call this instead of slidingWindowCompactMessages
 * when you want to preserve structured state across compaction.
 */
export function stagedCompact(
  messages: { role: string; content: string; tool_call_id?: string }[],
  effectiveCtx: number,
  state: CompactionState,
): { role: string; content: string; tool_call_id?: string }[] {
  const totalTokens = estimateTokenCount(JSON.stringify(messages));
  const ratio = totalTokens / effectiveCtx;

  // Tier 1: Always snip large tool results (cheap, no information loss for the model).
  let result = snipToolResults(messages);

  if (ratio < MICROCOMPACT_RATIO) return result;

  // Tier 2: Collapse consecutive reads.
  result = microcompactReads(result);
  const afterTier2 = estimateTokenCount(JSON.stringify(result));
  if (afterTier2 / effectiveCtx < STRUCTURED_SUMMARY_RATIO) return result;

  // Tier 3: Structured summary of middle messages.
  // Preserve system messages, first user message, and last 2 turns.
  const systemMessages = result.filter((m) => m.role === 'system');
  const nonSystem = result.filter((m) => m.role !== 'system');
  const firstUserIdx = nonSystem.findIndex((m) => m.role === 'user');
  const firstUser = firstUserIdx >= 0 ? [nonSystem[firstUserIdx]] : [];

  const preservedTail: typeof nonSystem = [];
  let toolTurnCount = 0;
  for (let i = nonSystem.length - 1; i >= 0 && toolTurnCount < 2; i--) {
    preservedTail.unshift(nonSystem[i]);
    if (nonSystem[i].role === 'assistant' && nonSystem[i].content) toolTurnCount++;
  }

  const firstIdx = firstUserIdx >= 0 ? firstUserIdx + 1 : 0;
  const lastIdx = nonSystem.length - preservedTail.length;
  const middle = nonSystem.slice(firstIdx, lastIdx);

  if (middle.length > 0) {
    const summary = buildStructuredSummary(middle, state);
    const compactedMiddle = {
      role: 'system' as const,
      content: `[CONTEXT COMPACTION — Tier 3 structured summary]\n\n${summary}`,
    };
    result = [...systemMessages, ...firstUser, compactedMiddle, ...preservedTail];
  }

  const afterTier3 = estimateTokenCount(JSON.stringify(result));
  if (afterTier3 / effectiveCtx < HARD_WINDOW_RATIO) return result;

  // Tier 4: Hard sliding window (last resort).
  return slidingWindowCompactMessages(result);
}

// ─── Sliding-window compaction ───

export interface SlidingWindowCompactOptions {
  /** Number of recent turns to retain. */
  turnWindow?: number;
  /** Number of recent tool result messages to retain in full. */
  toolWindow?: number;
}

/**
 * Deterministic sliding-window compaction.
 *
 * Preserves:
 *   - the main system prompt + the latest [WORKING MEMORY] system message
 *   - the last `turnWindow` non-system turns (a turn starts with a user/assistant
 *     message and includes any contiguous tool messages that follow it)
 *   - the full content of the last `toolWindow` tool result messages
 *
 * Older tool results inside the kept window are replaced with a short placeholder.
 * This gives the model the recent context it needs without letting long tool
 * outputs dominate the context window.
 */
export function slidingWindowCompactMessages(
  messages: { role: string; content: string; tool_call_id?: string }[],
  options: SlidingWindowCompactOptions = {},
): { role: string; content: string; tool_call_id?: string }[] {
  const { turnWindow = 10, toolWindow = 3 } = options;

  const allSystemMessages = messages.filter((m) => m.role === 'system');
  // Preserve only the main system prompt (first non-[WORKING MEMORY] system message)
  // and the latest [WORKING MEMORY] system message. Older [WORKING MEMORY] blocks
  // contain stale step data and waste context budget.
  const mainSystemPrompt = allSystemMessages.find(
    (m) => !m.content.startsWith('[WORKING MEMORY]'),
  );
  const lastWorkingMemory = [...allSystemMessages].reverse().find(
    (m) => m.content.startsWith('[WORKING MEMORY]'),
  );
  const systemMessages = [
    ...(mainSystemPrompt ? [mainSystemPrompt] : []),
    ...(lastWorkingMemory ? [lastWorkingMemory] : []),
  ];

  const nonSystem = messages.filter((m) => m.role !== 'system');

  if (nonSystem.length === 0) return [...systemMessages];

  // Split non-system messages into turns. A turn starts at a user message and
  // includes the assistant message and any tool results that follow, up to the
  // next user message. If the conversation starts with an assistant/tool
  // message, that forms the first turn.
  const turns: Array<Array<{ role: string; content: string; tool_call_id?: string }>> = [];
  let currentTurn: Array<{ role: string; content: string; tool_call_id?: string }> = [];
  for (const m of nonSystem) {
    if (m.role === 'user') {
      if (currentTurn.length > 0) {
        turns.push(currentTurn);
      }
      currentTurn = [m];
    } else {
      if (currentTurn.length === 0 && turns.length === 0) {
        // Leading assistant/tool without a preceding user.
        currentTurn = [m];
      } else {
        currentTurn.push(m);
      }
    }
  }
  if (currentTurn.length > 0) {
    turns.push(currentTurn);
  }

  const keptTurns = turns.slice(-turnWindow);

  // Collect tool messages inside the kept window and decide which to summarize.
  const keptTools: Array<{ index: number; message: { role: string; content: string; tool_call_id?: string } }> = [];
  for (let i = 0; i < keptTurns.length; i++) {
    for (const m of keptTurns[i]) {
      if (m.role === 'tool') {
        keptTools.push({ index: i, message: m });
      }
    }
  }

  const toolsToKeepFull = new Set(
    keptTools.slice(-toolWindow).map(({ message }) => message.tool_call_id ?? message.content),
  );

  const compactedTurns = keptTurns.map((turn) =>
    turn.map((m) => {
      if (m.role !== 'tool') return m;
      const key = m.tool_call_id ?? m.content;
      if (toolsToKeepFull.has(key)) return m;
      return {
        ...m,
        content: '[Earlier tool result omitted to save context window]',
      };
    }),
  );

  return [...systemMessages, ...compactedTurns.flat()];
}
