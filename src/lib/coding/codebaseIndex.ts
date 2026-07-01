/**
 * Lightweight codebase index for smarter exploration.
 *
 * Builds a compact map of source files and their top-level symbols once per
 * workspace, caches it in memory, and injects it into the system prompt. The
 * goal is to cut down the "read 9 files before acting" pattern by giving the
 * model a searchable overview of where things live.
 */

import type { LspSymbolItem } from './tauri';
import type { GlobMatch } from './tauri';

export interface CodebaseFileEntry {
  path: string;
  symbols: string[];
}

export interface CodebaseIndex {
  workspaceRoot: string;
  files: CodebaseFileEntry[];
  generatedAt: string;
}

export interface IndexBuilderDeps {
  globSearch: (workspaceRoot: string, pattern: string, limit?: number) => Promise<GlobMatch[]>;
  lspDocumentSymbols: (workspaceRoot: string, filePath: string) => Promise<LspSymbolItem[]>;
}

/** In-memory cache keyed by workspace root. */
const indexCache = new Map<string, CodebaseIndex>();

const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx',
  '.py', '.rs', '.go',
  '.java', '.kt', '.cs',
  '.cpp', '.cc', '.cxx', '.c', '.h', '.hpp',
]);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
]);

const DEFAULT_MAX_FILES = 40;
const DEFAULT_MAX_SYMBOLS_PER_FILE = 10;

function isSourceFile(path: string): boolean {
  const lower = path.toLowerCase();
  const extIndex = lower.lastIndexOf('.');
  if (extIndex === -1) return false;
  const ext = lower.slice(extIndex);
  return SOURCE_EXTENSIONS.has(ext);
}

function shouldSkipPath(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts.some((p) => SKIP_DIRS.has(p));
}

function pickSymbolName(symbol: LspSymbolItem): string | null {
  const name = symbol.name?.trim();
  if (!name) return null;
  // Avoid noisy anonymous/default exports swallowing the map.
  if (name === '<default>' || name === 'default') return null;
  return name;
}

/**
 * Build (or rebuild) the codebase index for a workspace.
 *
 * The `deps` parameter makes filesystem/LSP calls injectable for tests.
 */
export async function buildCodebaseIndex(
  workspaceRoot: string,
  deps: IndexBuilderDeps,
  options: { maxFiles?: number; maxSymbolsPerFile?: number } = {},
): Promise<CodebaseIndex> {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxSymbolsPerFile = options.maxSymbolsPerFile ?? DEFAULT_MAX_SYMBOLS_PER_FILE;

  // Search common source extensions in parallel. Using separate patterns is
  // more portable than brace expansion, which every glob backend may not support.
  const patterns = [
    '**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx',
    '**/*.py', '**/*.rs', '**/*.go',
    '**/*.java', '**/*.kt', '**/*.cs',
    '**/*.cpp', '**/*.cc', '**/*.cxx', '**/*.c', '**/*.h', '**/*.hpp',
  ];

  const allMatchesArrays = await Promise.all(
    patterns.map((p) =>
      deps.globSearch(workspaceRoot, p, maxFiles).catch(() => [] as GlobMatch[])
    ),
  );

  const seen = new Set<string>();
  const files: CodebaseFileEntry[] = [];

  for (const matches of allMatchesArrays) {
    for (const match of matches) {
      if (files.length >= maxFiles) break;
      if (match.is_dir) continue;
      const path = match.path.replace(/\\/g, '/');
      if (seen.has(path)) continue;
      if (!isSourceFile(path)) continue;
      if (shouldSkipPath(path)) continue;
      seen.add(path);

      try {
        const symbols = await deps.lspDocumentSymbols(workspaceRoot, match.path);
        const names = symbols
          .map(pickSymbolName)
          .filter((n): n is string => n !== null)
          .slice(0, maxSymbolsPerFile);
        files.push({ path, symbols: names });
      } catch {
        // If LSP can't parse a file, still include it so the map is useful.
        files.push({ path, symbols: [] });
      }
    }
    if (files.length >= maxFiles) break;
  }

  const index: CodebaseIndex = {
    workspaceRoot,
    files,
    generatedAt: new Date().toISOString(),
  };

  indexCache.set(workspaceRoot, index);
  return index;
}

/** Return a cached index if present and not stale. */
export function getCachedCodebaseIndex(workspaceRoot: string): CodebaseIndex | undefined {
  return indexCache.get(workspaceRoot);
}

/** Clear cache for a workspace, or all caches if no workspace is given. */
export function clearCodebaseIndexCache(workspaceRoot?: string): void {
  if (workspaceRoot) {
    indexCache.delete(workspaceRoot);
  } else {
    indexCache.clear();
  }
}

/**
 * Get or build the index for a workspace.
 *
 * If a cached index exists, it is returned unless `force` is true. This keeps
 * the first prompt build fast while still allowing explicit refresh.
 */
export async function getOrBuildCodebaseIndex(
  workspaceRoot: string,
  deps: IndexBuilderDeps,
  options?: { force?: boolean; maxFiles?: number; maxSymbolsPerFile?: number },
): Promise<CodebaseIndex> {
  const cached = getCachedCodebaseIndex(workspaceRoot);
  if (cached && !options?.force) return cached;
  return buildCodebaseIndex(workspaceRoot, deps, options);
}

/**
 * Format a codebase index as a compact prompt block.
 *
 * Output shape:
 *   [CODEBASE MAP]
 *   src/lib/coding/agentState.ts — phase labels, no gating
 *   src/lib/coding/tools.ts — write_file, edit_file, apply_patch
 *
 * If the index is empty, an empty string is returned so the prompt stays clean.
 */
export function formatCodebaseMap(index: CodebaseIndex | undefined | null): string {
  if (!index || index.files.length === 0) return '';

  const lines: string[] = ['[CODEBASE MAP]'];
  for (const file of index.files) {
    const suffix = file.symbols.length
      ? ` — ${file.symbols.join(', ')}`
      : '';
    lines.push(`${file.path}${suffix}`);
  }
  lines.push(
    '',
    'Use this map to find relevant files. Read 1-2 files, make a change, then verify. Avoid reading more than 3 files before acting.',
  );
  return lines.join('\n');
}
