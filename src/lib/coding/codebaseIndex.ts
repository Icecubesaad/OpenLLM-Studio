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
import * as codingTauri from './tauri';

export interface CodebaseFileEntry {
  path: string;
  symbols: string[];
}

export interface CodebaseSymbolIndex {
  workspaceRoot: string;
  files: CodebaseFileEntry[];
  generatedAt: string;
}

export interface IndexBuilderDeps {
  globSearch: (workspaceRoot: string, pattern: string, limit?: number) => Promise<GlobMatch[]>;
  lspDocumentSymbols: (workspaceRoot: string, filePath: string) => Promise<LspSymbolItem[]>;
}

/** In-memory cache keyed by workspace root. */
const symbolIndexCache = new Map<string, CodebaseSymbolIndex>();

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
 * Build (or rebuild) the codebase symbol index for a workspace.
 *
 * The `deps` parameter makes filesystem/LSP calls injectable for tests.
 */
export async function buildCodebaseIndex(
  workspaceRoot: string,
  deps: IndexBuilderDeps,
  options: { maxFiles?: number; maxSymbolsPerFile?: number } = {},
): Promise<CodebaseSymbolIndex> {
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

  const index: CodebaseSymbolIndex = {
    workspaceRoot,
    files,
    generatedAt: new Date().toISOString(),
  };

  symbolIndexCache.set(workspaceRoot, index);
  return index;
}

/** Return a cached symbol index if present and not stale. */
export function getCachedCodebaseIndex(workspaceRoot: string): CodebaseSymbolIndex | undefined {
  return symbolIndexCache.get(workspaceRoot);
}

/** Clear symbol index cache for a workspace, or all caches if no workspace is given. */
export function clearCodebaseIndexCache(workspaceRoot?: string): void {
  if (workspaceRoot) {
    symbolIndexCache.delete(workspaceRoot);
  } else {
    symbolIndexCache.clear();
  }
}

/**
 * Get or build the symbol index for a workspace.
 *
 * If a cached index exists, it is returned unless `force` is true. This keeps
 * the first prompt build fast while still allowing explicit refresh.
 */
export async function getOrBuildCodebaseIndex(
  workspaceRoot: string,
  deps: IndexBuilderDeps,
  options?: { force?: boolean; maxFiles?: number; maxSymbolsPerFile?: number },
): Promise<CodebaseSymbolIndex> {
  const cached = getCachedCodebaseIndex(workspaceRoot);
  if (cached && !options?.force) return cached;
  return buildCodebaseIndex(workspaceRoot, deps, options);
}

/**
 * Format a codebase symbol index as a compact prompt block.
 *
 * Output shape:
 *   [CODEBASE MAP]
 *   src/lib/coding/agentState.ts — phase labels, no gating
 *   src/lib/coding/tools.ts — write_file, edit_file, apply_patch
 *
 * If the index is empty, an empty string is returned so the prompt stays clean.
 */
export function formatCodebaseMap(index: CodebaseSymbolIndex | undefined | null): string {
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

// ─── Semantic / keyword codebase search ───────────────────────────────────

export interface CodebaseChunk {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  embedding?: number[];
}

export interface CodebaseSearchResult {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  score: number;
}

export interface CodebaseIndexOptions {
  apiKey?: string;
  provider?: string;
  model?: string;
  maxFiles?: number;
  maxChunksPerFile?: number;
  chunkSize?: number;
}

export interface CodebaseSearchDeps {
  globSearch: (workspaceRoot: string, pattern: string, limit?: number) => Promise<GlobMatch[]>;
  readWorkspaceFile: (path: string, workspaceRoot: string) => Promise<string>;
}

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rs', '.go', '.java', '.kt', '.cs',
  '.cpp', '.cc', '.cxx', '.c', '.h', '.hpp',
  '.md', '.mdx', '.json', '.yaml', '.yml', '.toml',
  '.css', '.scss', '.sass', '.less', '.html', '.svg',
  '.sql', '.sh', '.bash', '.zsh', '.ps1', '.fish',
]);

const SEARCH_SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'target',
  '__pycache__', '.venv', 'venv', 'coverage',
  '.next', '.nuxt', '.svelte-kit', '.vercel', '.netlify',
]);

const SEARCH_PATTERNS = [
  '**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs',
  '**/*.py', '**/*.rs', '**/*.go', '**/*.java', '**/*.kt', '**/*.cs',
  '**/*.cpp', '**/*.cc', '**/*.cxx', '**/*.c', '**/*.h', '**/*.hpp',
  '**/*.md', '**/*.mdx', '**/*.json', '**/*.yaml', '**/*.yml', '**/*.toml',
  '**/*.css', '**/*.scss', '**/*.sass', '**/*.less', '**/*.html', '**/*.svg',
  '**/*.sql', '**/*.sh', '**/*.bash', '**/*.zsh', '**/*.ps1', '**/*.fish',
];

function isTextFile(path: string): boolean {
  const lower = path.toLowerCase();
  const extIndex = lower.lastIndexOf('.');
  if (extIndex === -1) return false;
  return TEXT_EXTENSIONS.has(lower.slice(extIndex));
}

function shouldSkipSearchPath(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts.some((p) => SEARCH_SKIP_DIRS.has(p));
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

/**
 * Try to split source text into logical chunks by top-level declarations.
 * Falls back to overlapping fixed-size chunks when no boundaries are found.
 */
export function chunkCode(path: string, text: string, chunkSize = 50): CodebaseChunk[] {
  const lines = text.split('\n');
  const ext = (path.split('.').pop() || '').toLowerCase();
  const chunks: CodebaseChunk[] = [];

  // Language-aware boundary patterns for common declarations.
  const boundaryPatterns: RegExp[] = [];
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(ext)) {
    boundaryPatterns.push(
      /^\s*(export\s+)?(async\s+)?function\s+\w+/,
      /^\s*(export\s+)?(const|let|var)\s+\w+\s*[:=]/,
      /^\s*(export\s+)?(default\s+)?(class|interface|type|enum)\s+\w+/,
      /^\s*(describe|it|test|beforeEach|afterEach|beforeAll|afterAll)\s*[\(\`]/,
    );
  } else if (['py'].includes(ext)) {
    boundaryPatterns.push(
      /^\s*(async\s+)?def\s+\w+/,
      /^\s*class\s+\w+/,
    );
  } else if (['rs'].includes(ext)) {
    boundaryPatterns.push(
      /^\s*(pub\s+)?(async\s+)?(fn|trait|impl|struct|enum)\s+\w+/,
    );
  } else if (['go'].includes(ext)) {
    boundaryPatterns.push(
      /^\s*func\s+(\([^)]+\)\s+)?\w+/,
      /^\s*type\s+\w+/,
    );
  } else if (['java', 'kt', 'cs'].includes(ext)) {
    boundaryPatterns.push(
      /^\s*(public|private|protected|internal|static|final|\s+)*\w+[\s<].*[\(\{]/,
      /^\s*(class|interface|enum|record)\s+\w+/,
    );
  } else if (['cpp', 'cc', 'cxx', 'c', 'h', 'hpp'].includes(ext)) {
    boundaryPatterns.push(
      /^\s*(\w+[\s*:]+\s*)+\w+\s*\(/,
      /^\s*(class|struct|enum|namespace)\s+\w+/,
    );
  } else if (['md', 'mdx'].includes(ext)) {
    boundaryPatterns.push(/^\s*#{1,3}\s+/);
  }

  // Find boundary line indices.
  const boundaries: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (const pattern of boundaryPatterns) {
      if (pattern.test(lines[i])) {
        boundaries.push(i);
        break;
      }
    }
  }

  if (boundaries.length >= 2) {
    for (let i = 0; i < boundaries.length; i++) {
      const start = boundaries[i];
      const end = i + 1 < boundaries.length ? boundaries[i + 1] : lines.length;
      // Skip trivial one-liners unless they are the only chunk.
      if (end - start < 2 && boundaries.length > 2) continue;
      chunks.push({
        path,
        startLine: start + 1,
        endLine: end,
        text: lines.slice(start, end).join('\n'),
      });
    }
  }

  // Always include fixed sliding chunks as a fallback/supplement so no text is missed.
  const overlap = Math.floor(chunkSize / 2);
  for (let start = 0; start < lines.length; start += overlap) {
    const end = Math.min(start + chunkSize, lines.length);
    const chunkText = lines.slice(start, end).join('\n');
    // If this range is already well-covered by a declaration chunk, skip it.
    const alreadyCovered = chunks.some(
      (c) => c.startLine <= start + 1 && c.endLine >= end &&
        (end - start) <= (c.endLine - c.startLine + 1),
    );
    if (!alreadyCovered) {
      chunks.push({
        path,
        startLine: start + 1,
        endLine: end,
        text: chunkText,
      });
    }
    if (end === lines.length) break;
  }

  return chunks;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) || 0) + 1);
  }
  return tf;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function buildEmbeddingEndpoint(provider?: string): string | null {
  const p = (provider || '').toLowerCase();
  if (p.includes('openai')) return 'https://api.openai.com/v1/embeddings';
  if (p.includes('openrouter')) return 'https://openrouter.ai/api/v1/embeddings';
  if (p.includes('together')) return 'https://api.together.xyz/v1/embeddings';
  return null;
}

/**
 * Generate embeddings for a batch of texts using a BYOK provider.
 * Returns null when no key/provider is available or the call fails.
 */
async function fetchEmbeddings(
  texts: string[],
  opts: Pick<CodebaseIndexOptions, 'apiKey' | 'provider' | 'model'>,
): Promise<number[][] | null> {
  const apiKey = opts.apiKey?.trim();
  if (!apiKey) return null;

  const endpoint = buildEmbeddingEndpoint(opts.provider);
  if (!endpoint) return null;

  const model = opts.model || 'text-embedding-3-small';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: texts }),
    });
    if (!response.ok) return null;
    const json = await response.json() as { data?: { embedding: number[] }[] };
    const data = json.data || [];
    if (data.length !== texts.length) return null;
    return data.map((d) => d.embedding);
  } catch {
    return null;
  }
}

/**
 * Semantic + keyword codebase index.
 *
 * Builds an in-memory index of text chunks, optionally backed by BYOK
 * embeddings. When embeddings are unavailable, search falls back to a
 * lightweight keyword/BM25-style scorer.
 */
export class CodebaseIndex {
  private chunks: CodebaseChunk[] = [];
  private workspaceRoot = '';
  private options: CodebaseIndexOptions = {};
  private idf = new Map<string, number>();
  private documentFrequency = new Map<string, number>();
  private indexed = false;
  private deps: CodebaseSearchDeps = {
    globSearch: codingTauri.globSearch,
    readWorkspaceFile: codingTauri.readWorkspaceFile,
  };

  setDeps(deps: Partial<CodebaseSearchDeps>): void {
    this.deps = { ...this.deps, ...deps };
  }

  async indexWorkspace(
    workspaceRoot: string,
    opts?: CodebaseIndexOptions,
  ): Promise<void> {
    this.workspaceRoot = workspaceRoot;
    this.options = opts || {};
    this.clear();

    const maxFiles = opts?.maxFiles ?? 200;
    const chunkSize = opts?.chunkSize ?? 50;

    const allMatchesArrays = await Promise.all(
      SEARCH_PATTERNS.map((p) =>
        this.deps.globSearch(workspaceRoot, p, maxFiles).catch(() => [] as GlobMatch[])
      ),
    );

    const seen = new Set<string>();
    const filesToRead: { path: string; normalized: string }[] = [];

    for (const matches of allMatchesArrays) {
      for (const match of matches) {
        if (filesToRead.length >= maxFiles) break;
        if (match.is_dir) continue;
        const normalized = normalizePath(match.path);
        if (seen.has(normalized)) continue;
        if (!isTextFile(normalized)) continue;
        if (shouldSkipSearchPath(normalized)) continue;
        seen.add(normalized);
        filesToRead.push({ path: match.path, normalized });
      }
      if (filesToRead.length >= maxFiles) break;
    }

    const fileChunks = await Promise.all(
      filesToRead.map(async ({ path, normalized }) => {
        try {
          const content = await this.deps.readWorkspaceFile(path, workspaceRoot);
          return chunkCode(normalized, content, chunkSize);
        } catch {
          return [] as CodebaseChunk[];
        }
      }),
    );

    this.chunks = fileChunks.flat();
    this.computeKeywordStats();

    if (this.options.apiKey) {
      await this.generateEmbeddings();
    }

    this.indexed = true;
  }

  private computeKeywordStats(): void {
    this.documentFrequency.clear();
    this.idf.clear();

    for (const chunk of this.chunks) {
      const seen = new Set<string>();
      const tokens = tokenize(chunk.text);
      for (const t of tokens) {
        if (!seen.has(t)) {
          seen.add(t);
          this.documentFrequency.set(t, (this.documentFrequency.get(t) || 0) + 1);
        }
      }
    }

    const n = Math.max(1, this.chunks.length);
    for (const [term, df] of this.documentFrequency.entries()) {
      this.idf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
    }
  }

  private async generateEmbeddings(): Promise<void> {
    const batchSize = 32;
    for (let i = 0; i < this.chunks.length; i += batchSize) {
      const batch = this.chunks.slice(i, i + batchSize);
      const embeddings = await fetchEmbeddings(
        batch.map((c) => c.text),
        this.options,
      );
      if (!embeddings) {
        // Stop trying if any batch fails; keyword fallback remains available.
        break;
      }
      for (let j = 0; j < batch.length; j++) {
        batch[j].embedding = embeddings[j];
      }
    }
  }

  private keywordScore(query: string, chunk: CodebaseChunk): number {
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return 0;

    const chunkTokens = tokenize(chunk.text);
    const tf = termFrequency(chunkTokens);

    let score = 0;
    let matched = 0;
    for (const qt of queryTokens) {
      const freq = tf.get(qt) || 0;
      const idf = this.idf.get(qt) || 0;
      if (freq > 0) {
        matched++;
        // BM25-like sublinear TF.
        const tfSat = freq / (1 + freq);
        score += tfSat * idf;
      }
    }

    // Boost chunks that match a higher fraction of query terms.
    score *= (matched / queryTokens.length);

    // Small boost for path matches (e.g. file name contains query words).
    const pathTokens = tokenize(chunk.path);
    for (const qt of queryTokens) {
      if (pathTokens.includes(qt)) score += 0.5;
    }

    return score;
  }

  async search(query: string, limit = 10): Promise<CodebaseSearchResult[]> {
    if (!this.indexed || this.chunks.length === 0) return [];

    const hasEmbeddings = this.chunks.some((c) => c.embedding && c.embedding.length > 0);
    let scored: { chunk: CodebaseChunk; score: number }[] = [];

    if (hasEmbeddings) {
      const queryEmbedding = await fetchEmbeddings([query], this.options);
      if (queryEmbedding && queryEmbedding[0]) {
        const qv = queryEmbedding[0];
        scored = this.chunks.map((chunk) => ({
          chunk,
          score: chunk.embedding ? cosineSimilarity(qv, chunk.embedding) : 0,
        }));
      }
    }

    if (scored.length === 0) {
      // Fall back to keyword scoring.
      scored = this.chunks.map((chunk) => ({
        chunk,
        score: this.keywordScore(query, chunk),
      }));
    }

    scored.sort((a, b) => b.score - a.score);

    return scored.slice(0, limit).map(({ chunk, score }) => ({
      path: chunk.path,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      text: chunk.text,
      score,
    }));
  }

  /** BM25-style keyword search only. */
  async keywordSearch(query: string, limit = 10): Promise<CodebaseSearchResult[]> {
    if (!this.indexed || this.chunks.length === 0) return [];
    const scored = this.chunks.map((chunk) => ({
      chunk,
      score: this.keywordScore(query, chunk),
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ chunk, score }) => ({
      path: chunk.path,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      text: chunk.text,
      score,
    }));
  }

  /** Dense embedding search only. Returns empty if no embeddings are loaded. */
  async semanticSearch(query: string, limit = 10): Promise<CodebaseSearchResult[]> {
    if (!this.indexed || this.chunks.length === 0) return [];
    const hasEmbeddings = this.chunks.some((c) => c.embedding && c.embedding.length > 0);
    if (!hasEmbeddings) return [];

    const queryEmbedding = await fetchEmbeddings([query], this.options);
    if (!queryEmbedding || !queryEmbedding[0]) return [];
    const qv = queryEmbedding[0];

    const scored = this.chunks.map((chunk) => ({
      chunk,
      score: chunk.embedding ? cosineSimilarity(qv, chunk.embedding) : 0,
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ chunk, score }) => ({
      path: chunk.path,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      text: chunk.text,
      score,
    }));
  }

  clear(): void {
    this.chunks = [];
    this.documentFrequency.clear();
    this.idf.clear();
    this.indexed = false;
  }

  get isIndexed(): boolean {
    return this.indexed;
  }

  get chunkCount(): number {
    return this.chunks.length;
  }
}

/** Module-level singleton index. */
const globalSearchIndex = new CodebaseIndex();

/**
 * Lazily build or refresh the semantic/keyword index for a workspace, then
 * search it. Reuses the same in-memory index across calls until `clear()` is
 * invoked or the workspace changes.
 */
export async function searchCodebase(
  query: string,
  workspaceRoot: string,
  limit?: number,
  opts?: CodebaseIndexOptions,
): Promise<CodebaseSearchResult[]> {
  if (!globalSearchIndex.isIndexed || globalSearchIndex['workspaceRoot'] !== workspaceRoot) {
    await globalSearchIndex.indexWorkspace(workspaceRoot, opts);
  }
  return globalSearchIndex.search(query, limit);
}

/** Clear the module-level semantic search index. */
export function clearSearchCodebase(): void {
  globalSearchIndex.clear();
}
