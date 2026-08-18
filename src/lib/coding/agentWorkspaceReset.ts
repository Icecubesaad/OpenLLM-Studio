/**
 * Wipe durable agent artifacts that live inside a project folder.
 * These survive SQLite "delete project" and make re-import look haunted.
 */

import { deleteWorkspacePath } from './tauri';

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

  const candidates = [...AGENT_ROOT_STATE_FILES, AGENT_STATE_DIR];

  for (const path of candidates) {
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

  return { removed, failed };
}
