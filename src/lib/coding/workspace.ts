const STORAGE_KEY = 'openllm-recent-projects';
const MAX_PROJECTS = 10;

/** Normalize separators while only folding case for Windows-style roots. */
export function normalizeWorkspacePath(path: string | null | undefined): string | null {
  if (path == null || typeof path !== 'string') return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  const windowsPath = /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//');
  return (windowsPath ? normalized.toLowerCase() : normalized) || null;
}

function sameWorkspacePath(a: string, b: string): boolean {
  const na = normalizeWorkspacePath(a);
  const nb = normalizeWorkspacePath(b);
  return !!na && !!nb && na === nb;
}

export function getRecentProjects(): string[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  } catch {
    return [];
  }
}

export function addRecentProject(path: string): void {
  if (!path || !path.trim()) return;
  const projects = getRecentProjects().filter((p) => !sameWorkspacePath(p, path));
  projects.unshift(path);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(projects.slice(0, MAX_PROJECTS)));
}

/**
 * Remove a recent project. Windows paths are matched case-insensitively;
 * POSIX paths retain case because `/work/Foo` and `/work/foo` can differ.
 */
export function removeRecentProject(path: string): void {
  const projects = getRecentProjects().filter((p) => !sameWorkspacePath(p, path));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
}

/** Clear every recent-project entry (used by full app wipe / tests). */
export function clearRecentProjects(): void {
  localStorage.removeItem(STORAGE_KEY);
}
