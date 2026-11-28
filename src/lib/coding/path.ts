/**
 * Browser-safe path utilities that mirror the tiny subset of Node's `path`
 * module the agent code actually uses. This avoids bundling `node:path`
 * into the browser build, where it throws at runtime.
 */

export const sep = '/';

function normalizeSegment(segment: string): string {
  return segment.replace(/\\/g, '/');
}

export function normalize(path: string): string {
  return normalizeSegment(path).replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
}

export function isAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]|^\//.test(path);
}

export function join(...parts: string[]): string {
  const joined = parts
    .map((p) => (p ? normalizeSegment(p) : ''))
    .filter(Boolean)
    .join('/');
  const result = normalize(joined);
  // Preserve leading slash if the first part was absolute.
  if (parts[0] && (parts[0].startsWith('/') || parts[0].startsWith('\\'))) {
    return result.startsWith('/') ? result : '/' + result;
  }
  return result;
}

export function dirname(path: string): string {
  const normalized = normalizeSegment(path).replace(/\/$/, '');
  const idx = normalized.lastIndexOf('/');
  if (idx <= 0) return normalized.startsWith('/') ? '/' : '.';
  return normalized.slice(0, idx) || '/';
}

export function basename(path: string, ext?: string): string {
  const normalized = normalizeSegment(path).replace(/\/$/, '');
  const idx = normalized.lastIndexOf('/');
  const name = idx === -1 ? normalized : normalized.slice(idx + 1);
  if (ext && name.endsWith(ext)) {
    return name.slice(0, -ext.length);
  }
  return name;
}

export function extname(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

export function relative(from: string, to: string): string {
  const fromNorm = normalize(from).replace(/^\//, '').split('/').filter(Boolean);
  const toNorm = normalize(to).replace(/^\//, '').split('/').filter(Boolean);

  let common = 0;
  while (
    common < fromNorm.length &&
    common < toNorm.length &&
    fromNorm[common] === toNorm[common]
  ) {
    common++;
  }

  const up = fromNorm.length - common;
  const down = toNorm.slice(common);
  return [...Array(up).fill('..'), ...down].join('/') || '.';
}

export function resolve(...parts: string[]): string {
  let resolved = '';
  for (const part of parts) {
    if (!part) continue;
    const norm = normalizeSegment(part);
    if (norm.startsWith('/') || /^[A-Za-z]:[\\/]/.test(part)) {
      resolved = norm;
    } else {
      resolved = resolved ? resolved + '/' + norm : norm;
    }
  }
  return normalize(resolved);
}

export function isNode(): boolean {
  try {
    return (
      typeof process !== 'undefined' &&
      typeof process.versions !== 'undefined' &&
      typeof process.versions.node === 'string'
    );
  } catch {
    return false;
  }
}
