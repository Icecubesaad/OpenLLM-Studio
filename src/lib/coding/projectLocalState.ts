/**
 * Browser-side project state that lives outside SQLite (WebView localStorage).
 * Keep this in sync with AgentTab pinned-context keys.
 */

import { normalizeWorkspacePath, removeRecentProject } from './workspace';

export const PROJECT_CONTEXT_KEY = 'openllm.projectContextFiles.v1';
export const LAST_WORKSPACE_KEY = 'openllm-last-workspace-root';

type ProjectContextMap = Record<string, string[]>;

export function loadProjectContextMap(): ProjectContextMap {
  try {
    const raw = localStorage.getItem(PROJECT_CONTEXT_KEY);
    return raw ? (JSON.parse(raw) as ProjectContextMap) : {};
  } catch {
    return {};
  }
}

export function saveProjectContextMap(map: ProjectContextMap): void {
  try {
    localStorage.setItem(PROJECT_CONTEXT_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable */
  }
}

/** Drop pinned context for one project (all casing variants of the root). */
export function clearPinnedContextForProject(root: string): void {
  const normalized = normalizeWorkspacePath(root);
  if (!normalized) return;
  const map = loadProjectContextMap();
  let changed = false;
  for (const key of Object.keys(map)) {
    if (normalizeWorkspacePath(key) === normalized) {
      delete map[key];
      changed = true;
    }
  }
  if (changed) saveProjectContextMap(map);
}

/**
 * Clear every browser-side remnant of a project:
 * recent list, pinned context files, and last-workspace pointer if it matches.
 */
export function forgetProjectLocally(root: string): void {
  removeRecentProject(root);
  clearPinnedContextForProject(root);

  const normalized = normalizeWorkspacePath(root);
  if (!normalized) return;
  try {
    const last = localStorage.getItem(LAST_WORKSPACE_KEY);
    if (last && normalizeWorkspacePath(last) === normalized) {
      localStorage.removeItem(LAST_WORKSPACE_KEY);
    }
  } catch {
    /* ignore */
  }
}
