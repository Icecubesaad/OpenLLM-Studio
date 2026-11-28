/**
 * Canonical workspace-path normalization, shared by the store, AgentTab and
 * SessionSidebar.
 *
 * History: three separate normalizers disagreed (the store lowercased only
 * the drive letter, the agent surfaces lowercase the whole Windows path,
 * the Rust backend lowercases the whole Windows path). Mixed-case or
 * `\\?\`-prefixed (OneDrive long-path) roots produced two DB rows and
 * duplicate sidebar entries for the same folder. Everything funnels through
 * this one function now:
 * - strip `\\?\` (and the slash-converted `//?/`) extended-length prefixes
 * - convert backslashes to forward slashes
 * - strip trailing slashes (a bare drive root `c:/` and `/` are kept)
 * - Windows drive-letter paths are case-folded; POSIX case is preserved
 *   (Linux folders genuinely differ by case)
 */
export function normalizeWorkspacePath(path: string | null | undefined): string | null {
  if (path == null || typeof path !== 'string') return null;
  let normalized = path.trim().replace(/^\\\\\?\\/, '');
  if (!normalized) return null;
  normalized = normalized.replace(/\\/g, '/').replace(/^\/\/\?\//, '');
  const isPosixRoot = normalized === '/';
  const isDriveRoot = /^[A-Za-z]:\/$/.test(normalized);
  if (!isPosixRoot && !isDriveRoot) normalized = normalized.replace(/\/+$/, '');
  if (/^[A-Za-z]:\//.test(normalized)) normalized = normalized.toLowerCase();
  return normalized || null;
}

/** Canonical map/compare key for a workspace root (idempotent). */
export function workspacePathKey(path: string | null | undefined): string | null {
  return normalizeWorkspacePath(path);
}
