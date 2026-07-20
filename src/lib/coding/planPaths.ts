/** Workspace-relative directory where plan mode stores plan documents. */
export const OPENLLM_PLANS_DIR = '.openllm/plans';

/** Normalize path separators and trim leading ./ */
function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Whether a path is a plan document.
 * Preferred location: `.openllm/plans/*.md`.
 * Legacy fallback: root/workspace `*plan*.md` / `*todo*.md`.
 */
export function isPlanMarkdownPath(path: string): boolean {
  const normalized = normalizePathKey(path).toLowerCase();
  if (
    normalized === `${OPENLLM_PLANS_DIR}/`.toLowerCase() ||
    normalized.startsWith(`${OPENLLM_PLANS_DIR}/`.toLowerCase())
  ) {
    return normalized.endsWith('.md');
  }
  const basename = normalized.split('/').pop() || '';
  return basename.endsWith('.md') && (basename.includes('plan') || basename.includes('todo'));
}

/** True when the path is under `.openllm/plans/` (the only writable plan location). */
export function isOpenllmPlansPath(path: string): boolean {
  const normalized = normalizePathKey(path).toLowerCase();
  return (
    normalized.startsWith(`${OPENLLM_PLANS_DIR}/`.toLowerCase()) &&
    normalized.endsWith('.md') &&
    !normalized.slice(`${OPENLLM_PLANS_DIR}/`.length).includes('/')
  );
}

/**
 * Rewrite a model-supplied plan write path into `.openllm/plans/<file>.md`.
 * Returns null when the path cannot be treated as a plan document.
 */
export function resolvePlanWritePath(path: string): string | null {
  if (!path || !path.trim()) return null;
  const normalized = normalizePathKey(path.trim());
  const basename = normalized.split('/').pop() || '';
  if (!basename.toLowerCase().endsWith('.md')) return null;

  // Already under plans dir (with or without nested junk) — flatten to basename.
  if (normalized.toLowerCase().includes(`${OPENLLM_PLANS_DIR}/`.toLowerCase())) {
    return `${OPENLLM_PLANS_DIR}/${basename}`;
  }

  // Bare plan.md / *plan*.md / *todo*.md / any .md write in plan mode → plans dir.
  return `${OPENLLM_PLANS_DIR}/${basename}`;
}
