/**
 * Wipe durable agent artifacts that live inside a project folder.
 * These survive SQLite "delete project" and make re-import look haunted.
 */

import {
  createWorkspaceDirectory,
  deleteWorkspacePath,
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
} from './tauri';
import type { FileNode } from './types';
import { isPlanMarkdownPath } from './planPaths';
import { hasActiveSubagentForWorkspace, hasPendingSubagentWorktreeReviewForWorkspace } from './subagents';
import { withWorkspaceResetLease } from './workspaceLease';
import { invalidateAgentBrainCache } from './agentBrain';
import { clearAgentPrepCache } from './agentPrepCache';

/** Root-level plan/todo docs the agent (or Plan panel) reloads automatically. */
export const AGENT_ROOT_STATE_FILES = [
  'plan.md',
  'PLAN.md',
  'TODO.md',
  'todo.md',
  'task.md',
  'TASK.md',
  'tasks.md',
  'TASKS.md',
] as const;

/** Agent-owned directory (memory, plans, skills config, permissions, …). */
export const AGENT_STATE_DIR = '.openllm';

/** Subpaths inside `.openllm/` that a reset is allowed to delete. Anything
 *  else in there (future caches, user files) is left alone. */
const AGENT_STATE_ALLOWLIST = new Set([
  'memory.json',
  'memory.md',
  'permissions.json',
  'session-snapshot.json',
  'skills.json',
  'plans',
  'checkpoints',
  'skills',
  'agents',
  'worktrees',
  'cache',
  'replays',
  'db',
]);

export interface AgentWorkspaceResetResult {
  removed: string[];
  failed: Array<{ path: string; error: string }>;
}

interface ResetSnapshot {
  files: Array<{ path: string; content: string }>;
  directories: string[];
  deletePaths: string[];
}

class ResetSnapshotError extends Error {
  constructor(public readonly path: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'ResetSnapshotError';
  }
}

function isMissingPathError(err: unknown): boolean {
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    message.includes('not found') ||
    message.includes('no such file') ||
    message.includes('does not exist') ||
    message.includes('enoent') ||
    message.includes('cannot find')
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizedPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
}

/** Convert backend absolute paths to safe workspace-relative paths. */
function relativeWorkspacePath(path: string, workspaceRoot: string): string {
  const candidate = normalizedPath(path);
  const root = normalizedPath(workspaceRoot);
  const candidateLower = candidate.toLowerCase();
  const rootLower = root.toLowerCase();
  if (candidateLower === rootLower) return '';
  if (candidateLower.startsWith(`${rootLower}/`)) {
    return candidate.slice(root.length + 1);
  }
  if (candidate.startsWith('/') || /^[A-Za-z]:\//.test(candidate)) {
    throw new Error(`Reset path is outside the workspace: ${path}`);
  }
  return candidate.replace(/^\.\//, '');
}

async function snapshotFile(
  path: string,
  workspaceRoot: string,
  snapshot: ResetSnapshot,
): Promise<void> {
  try {
    const relative = relativeWorkspacePath(path, workspaceRoot);
    snapshot.files.push({ path: relative, content: await readWorkspaceFile(path, workspaceRoot) });
    snapshot.deletePaths.push(relative);
  } catch (err) {
    if (isMissingPathError(err)) return;
    throw new ResetSnapshotError(path, err);
  }
}

async function snapshotDirectory(
  path: string,
  workspaceRoot: string,
  snapshot: ResetSnapshot,
): Promise<void> {
  const relative = relativeWorkspacePath(path, workspaceRoot);
  snapshot.directories.push(relative);
  let entries: FileNode[];
  try {
    // Reset is the one caller that needs hidden descendants for a complete
    // rollback. The normal file explorer keeps its existing hidden-file rule.
    entries = await listWorkspaceFiles(path, workspaceRoot, true);
  } catch (err) {
    if (isMissingPathError(err)) {
      snapshot.directories = snapshot.directories.filter((item) => item !== relative);
      return;
    }
    throw new ResetSnapshotError(path, err);
  }

  for (const entry of entries) {
    if (entry.type === 'directory') {
      await snapshotDirectory(entry.path, workspaceRoot, snapshot);
    } else {
      await snapshotFile(entry.path, workspaceRoot, snapshot);
    }
  }
}

async function buildSnapshot(workspaceRoot: string): Promise<ResetSnapshot> {
  const snapshot: ResetSnapshot = { files: [], directories: [], deletePaths: [] };

  for (const path of AGENT_ROOT_STATE_FILES) {
    await snapshotFile(path, workspaceRoot, snapshot);
  }

  // Older releases accepted any root-level *plan*/*todo* markdown file, so
  // discover those legacy names instead of leaving stale state behind.
  let rootEntries: FileNode[];
  try {
    rootEntries = await listWorkspaceFiles('.', workspaceRoot, true);
  } catch (err) {
    if (isMissingPathError(err)) {
      rootEntries = [];
    } else {
      throw new ResetSnapshotError('.', err);
    }
  }
  const knownRootFiles = new Set(AGENT_ROOT_STATE_FILES.map((path) => path.toLowerCase()));
  for (const entry of rootEntries) {
    if (
      entry.type === 'file' &&
      !knownRootFiles.has(entry.name.toLowerCase()) &&
      (isPlanMarkdownPath(entry.name) || /^(?:tasks|TASKS)\.md$/.test(entry.name))
    ) {
      await snapshotFile(entry.path, workspaceRoot, snapshot);
    }
  }

  let entries: FileNode[];
  try {
    entries = await listWorkspaceFiles(AGENT_STATE_DIR, workspaceRoot, true);
  } catch (err) {
    if (isMissingPathError(err)) return snapshot;
    throw new ResetSnapshotError(AGENT_STATE_DIR, err);
  }

  for (const entry of entries) {
    const name = entry.path.split(/[\\/]/).filter(Boolean).pop() ?? entry.name;
    if (!AGENT_STATE_ALLOWLIST.has(name)) continue;
    if (entry.type === 'directory') {
      await snapshotDirectory(entry.path, workspaceRoot, snapshot);
    } else {
      await snapshotFile(entry.path, workspaceRoot, snapshot);
    }
  }

  // Delete files first, then empty allowlisted directories deepest-first. Do
  // not delete `.openllm` itself: unknown user-owned entries must survive.
  const directories = Array.from(new Set(snapshot.directories))
    .filter((path) => path.length > 0)
    .sort((a, b) => b.length - a.length);
  snapshot.deletePaths = Array.from(new Set([...snapshot.deletePaths, ...directories]));
  return snapshot;
}

async function restoreSnapshot(
  workspaceRoot: string,
  snapshot: ResetSnapshot,
): Promise<Array<{ path: string; error: string }>> {
  const failures: Array<{ path: string; error: string }> = [];
  for (const path of [...snapshot.directories].sort((a, b) => a.length - b.length)) {
    try {
      await createWorkspaceDirectory(path, workspaceRoot);
    } catch (err) {
      if (!isMissingPathError(err)) failures.push({ path, error: errorText(err) });
    }
  }
  for (const file of snapshot.files) {
    try {
      await writeWorkspaceFile(file.path, file.content, workspaceRoot);
    } catch (err) {
      failures.push({ path: file.path, error: errorText(err) });
    }
  }
  return failures;
}

async function resetWorkspaceState(workspaceRoot: string): Promise<AgentWorkspaceResetResult> {
  let snapshot: ResetSnapshot;
  try {
    snapshot = await buildSnapshot(workspaceRoot);
  } catch (err) {
    const path = err instanceof ResetSnapshotError ? err.path : AGENT_STATE_DIR;
    return { removed: [], failed: [{ path, error: errorText(err) }] };
  }

  const removed: string[] = [];
  for (const path of snapshot.deletePaths) {
    try {
      await deleteWorkspacePath(path, workspaceRoot);
      removed.push(path);
    } catch (err) {
      if (isMissingPathError(err)) continue;
      const rollbackFailures = await restoreSnapshot(workspaceRoot, snapshot);
      return {
        removed: [],
        failed: [
          { path, error: errorText(err) },
          ...rollbackFailures.map((failure) => ({
            path: failure.path,
            error: `Rollback failed: ${failure.error}`,
          })),
        ],
      };
    }
  }

  return { removed, failed: [] };
}

/**
 * Delete agent state as a transaction. All selected files are read into an
 * in-memory snapshot before the first delete; a failed delete restores the
 * snapshot and reports any rollback failure. Missing paths are ignored.
 */
export async function resetAgentWorkspaceState(
  workspaceRoot: string,
): Promise<AgentWorkspaceResetResult> {
  if (hasActiveSubagentForWorkspace(workspaceRoot)) {
    return {
      removed: [],
      failed: [{ path: workspaceRoot, error: 'Stop all active agent and subagent runs before resetting agent state.' }],
    };
  }
  if (hasPendingSubagentWorktreeReviewForWorkspace(workspaceRoot)) {
    return {
      removed: [],
      failed: [{ path: workspaceRoot, error: 'Review or discard all pending subagent worktree changes before resetting agent state.' }],
    };
  }

  const result = await withWorkspaceResetLease(workspaceRoot, async () => {
    const reset = await resetWorkspaceState(workspaceRoot);
    if (reset.failed.length === 0) {
      try {
        await invalidateAgentBrainCache(workspaceRoot);
      } catch {
        // Cache invalidation is best-effort; the durable reset result remains
        // authoritative and the next run will construct a fresh brain.
      }
      clearAgentPrepCache(workspaceRoot);
    }
    return reset;
  });

  return result ?? {
    removed: [],
    failed: [{ path: workspaceRoot, error: 'Stop all active agent and subagent runs before resetting agent state.' }],
  };
}
