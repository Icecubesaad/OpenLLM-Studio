/**
 * Wipe durable agent artifacts that live inside a project folder.
 * These survive SQLite "delete project" and make re-import look haunted.
 */

import { deleteWorkspacePath, listWorkspaceFiles } from './tauri';

/** Root-level plan/todo docs the agent (or Plan panel) reloads automatically. */
export const AGENT_ROOT_STATE_FILES = [
  'plan.md',
  'PLAN.md',
  'TODO.md',
  'todo.md',
  'task.md',
  'TASK.md',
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

/**
 * Best-effort delete of agent state files/dirs. Missing paths are ignored.
 * Does not touch application source code outside these known artifacts.
 */
export async function resetAgentWorkspaceState(
  workspaceRoot: string,
): Promise<AgentWorkspaceResetResult> {
  const removed: string[] = [];
  const failed: Array<{ path: string; error: string }> = [];

  for (const path of AGENT_ROOT_STATE_FILES) {
    try {
      await deleteWorkspacePath(path, workspaceRoot);
      removed.push(path);
    } catch (err) {
      if (isMissingPathError(err)) continue;
      failed.push({
        path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Scoped .openllm reset: delete only allowlisted agent-owned entries, never
  // the whole directory. Unknown contents survive the reset.
  try {
    const entries = await listWorkspaceFiles(AGENT_STATE_DIR, workspaceRoot);
    for (const entry of entries) {
      const name = entry.path.split('/').pop() ?? entry.path;
      if (!AGENT_STATE_ALLOWLIST.has(name)) continue;
      try {
        await deleteWorkspacePath(entry.path, workspaceRoot);
        removed.push(entry.path);
      } catch (err) {
        if (isMissingPathError(err)) continue;
        failed.push({
          path: entry.path,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } catch (err) {
    if (!isMissingPathError(err)) {
      failed.push({
        path: AGENT_STATE_DIR,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { removed, failed };
}
