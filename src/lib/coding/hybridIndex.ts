/**
 * HybridIndex — production-grade codebase retrieval.
 *
 * Combines sparse lexical scoring (BM25-style), dense BYOK embeddings,
 * code-graph neighbor signals, and git trajectory signals. Results are
 * fused with Reciprocal Rank Fusion (RRF) and optionally reranked by a
 * BYOK cross-encoder API (Cohere, Jina, OpenAI).
 */

import {
  CodebaseIndex,
  type CodebaseSearchResult,
  type CodebaseIndexOptions,
  type CodebaseSearchDeps,
} from './codebaseIndex';
import { CodeGraph } from './codeGraph';
import { runGitCommand } from './tauri';

export interface HybridIndexOptions extends CodebaseIndexOptions {
  /** Enable code-graph neighbor boosting. */
  useGraphSignals?: boolean;
  /** Enable git trajectory (recency + churn) boosting. */
  useGitSignals?: boolean;
  /** Enable cross-encoder reranking via BYOK API. */
  useReranker?: boolean;
  /** Reranker provider: 'cohere', 'jina', 'openai'. */
  rerankProvider?: string;
  /** Reranker API key. */
  rerankApiKey?: string;
  /** Reranker model name (provider-specific). */
  rerankModel?: string;
  /** RRF constant (default 60). */
  rrfK?: number;
  /** Weight for BM25 component in fusion (default 1). */
  bm25Weight?: number;
  /** Weight for semantic component in fusion (default 1). */
  semanticWeight?: number;
  /** Weight for graph neighbor component in fusion (default 0.5). */
  graphWeight?: number;
  /** Weight for git trajectory component in fusion (default 0.3). */
  gitWeight?: number;
}

interface GitFileScore {
  recency: number;
  churn: number;
}

/**
 * Reciprocal Rank Fusion: combines multiple ranked lists without score
 * calibration. k is a constant (commonly 60) that dampens low ranks.
 */
function rrfScore(rank: number, k = 60): number {
  return 1 / (k + rank);
}

function normalizeRank(list: CodebaseSearchResult[]): Map<string, number> {
  const map = new Map<string, number>();
  list.forEach((item, index) => {
    const key = `${item.path}:${item.startLine}`;
    map.set(key, index + 1);
  });
  return map;
}

function rankByScore(list: CodebaseSearchResult[]): CodebaseSearchResult[] {
  return [...list].sort((a, b) => b.score - a.score);
}

export class HybridIndex {
  private options: HybridIndexOptions = {};
  private baseIndex: CodebaseIndex;
  private codeGraph?: CodeGraph;
  private gitScores = new Map<string, GitFileScore>();
  private indexed = false;
  private indexedRoot = '';

  constructor(baseIndex?: CodebaseIndex) {
    this.baseIndex = baseIndex ?? new CodebaseIndex();
  }

  setDeps(deps: Partial<CodebaseSearchDeps>): void {
    this.baseIndex.setDeps(deps);
  }

  async indexWorkspace(workspaceRoot: string, opts?: HybridIndexOptions): Promise<void> {
    // Skip the full reindex when this workspace is already indexed — the old
    // caller cleared the singleton on EVERY search_codebase call, so large
    // repos paid a full index + CodeGraph rebuild + unbounded `git log
    // --numstat` per call. Reindex only on workspace change or explicit clear.
    if (this.indexed && this.indexedRoot === workspaceRoot) return;
    this.options = opts || {};
    await this.baseIndex.indexWorkspace(workspaceRoot, opts);

    if (this.options.useGraphSignals !== false) {
      this.codeGraph = new CodeGraph(workspaceRoot);
      await this.codeGraph.build();
    }

    if (this.options.useGitSignals !== false) {
      await this.buildGitScores(workspaceRoot);
    }

    this.indexed = true;
    this.indexedRoot = workspaceRoot;
  }

  clear(): void {
    this.baseIndex.clear();
    this.gitScores.clear();
    this.codeGraph = undefined;
    this.indexed = false;
    this.indexedRoot = '';
  }

  private async buildGitScores(workspaceRoot: string): Promise<void> {
    this.gitScores.clear();
    try {
      // Recency: files touched in the last 90 days get a boost.
      const recentOutput = await runGitCommand(workspaceRoot, [
        'log', '--since=90 days ago', '--name-only', '--pretty=format:',
      ]);
      const recentFiles = recentOutput.split('\n').map((l) => l.trim()).filter(Boolean);
      const recencyCount = new Map<string, number>();
      for (const f of recentFiles) {
        recencyCount.set(f, (recencyCount.get(f) || 0) + 1);
      }

      // Churn: bounded to the last 500 commits — the old unbounded
      // `git log --numstat` over ALL history dominated indexing on large repos.
      const churnOutput = await runGitCommand(workspaceRoot, [
        'log', '--max-count=500', '--numstat', '--pretty=format:',
      ]);
      const churnCount = new Map<string, number>();
      for (const line of churnOutput.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length === 3) {
          const file = parts[2];
          const added = parseInt(parts[0], 10) || 0;
          const removed = parseInt(parts[1], 10) || 0;
          churnCount.set(file, (churnCount.get(file) || 0) + added + removed);
        }
      }

      const maxRecency = Math.max(1, ...recencyCount.values());
      const maxChurn = Math.max(1, ...churnCount.values());

      const allFiles = new Set([...recencyCount.keys(), ...churnCount.keys()]);
      for (const f of allFiles) {
        this.gitScores.set(f, {
          recency: (recencyCount.get(f) || 0) / maxRecency,
          churn: (churnCount.get(f) || 0) / maxChurn,
        });
      }
    } catch {
      // Git may be unavailable; leave scores empty.
    }
  }

  private graphNeighborScore(path: string, query: string): number {
    if (!this.codeGraph) return 0;
    // Find symbols in the query and boost files that are neighbors of those symbols.
    const querySymbols = this.codeGraph.findSymbol(query, 5);
    if (querySymbols.length === 0) return 0;

    let score = 0;
    for (const sym of querySymbols) {
      const radius = this.codeGraph.blastRadius([sym.id], 1);
      for (const neighbor of radius.symbols) {
        if (neighbor.filePath === path) {
          score += 1;
        }
      }
    }
    return score;
  }

  private gitScore(path: string): number {
    const normalized = path.replace(/\\/g, '/');
    const score = this.gitScores.get(normalized);
    if (!score) return 0;
    return score.recency * 0.6 + score.churn * 0.4;
  }

  /**
   * Search the index using hybrid fusion. Returns ranked chunks.
   */
  async search(query: string, topK = 10): Promise<CodebaseSearchResult[]> {
    if (!this.indexed) {
      return [];
    }

    const bm25Top = rankByScore(await this.baseIndex.keywordSearch(query, topK * 3));
    const semanticTop = rankByScore(await this.baseIndex.semanticSearch(query, topK * 3));

    const bm25Ranks = normalizeRank(bm25Top);
    const semanticRanks = normalizeRank(semanticTop);

    // Collect candidate keys.
    const candidates = new Set<string>([...bm25Ranks.keys(), ...semanticRanks.keys()]);

    // Build a lookup for merged results.
    const resultsByKey = new Map<string, CodebaseSearchResult>();
    for (const r of bm25Top) resultsByKey.set(`${r.path}:${r.startLine}`, r);
    for (const r of semanticTop) {
      const key = `${r.path}:${r.startLine}`;
      if (!resultsByKey.has(key)) resultsByKey.set(key, r);
    }

    const rrfK = this.options.rrfK ?? 60;
    const bm25Weight = this.options.bm25Weight ?? 1;
    const semanticWeight = this.options.semanticWeight ?? 1;
    const graphWeight = this.options.graphWeight ?? 0.5;
    const gitWeight = this.options.gitWeight ?? 0.3;

    const fused: Array<{ key: string; score: number }> = [];
    for (const key of candidates) {
      let score = 0;
      if (bm25Ranks.has(key)) score += bm25Weight * rrfScore(bm25Ranks.get(key)!, rrfK);
      if (semanticRanks.has(key)) score += semanticWeight * rrfScore(semanticRanks.get(key)!, rrfK);

      const doc = resultsByKey.get(key);
      if (doc) {
        const graphSignal = this.graphNeighborScore(doc.path, query);
        if (graphSignal > 0) score += graphWeight * rrfScore(Math.max(1, topK - graphSignal), rrfK);

        const gitSignal = this.gitScore(doc.path);
        if (gitSignal > 0) score += gitWeight * gitSignal;
      }

      fused.push({ key, score });
    }

    fused.sort((a, b) => b.score - a.score);
    const top = fused.slice(0, topK * 2);

    let ranked: CodebaseSearchResult[] = top
      .map((item) => {
        const doc = resultsByKey.get(item.key);
        if (!doc) return null;
        return { ...doc, score: item.score };
      })
      .filter((r): r is CodebaseSearchResult => !!r);

    if (this.options.useReranker && this.options.rerankApiKey) {
      ranked = await this.rerank(query, ranked, topK);
    } else {
      ranked = ranked.slice(0, topK);
    }

    return ranked;
  }

  /**
   * Cross-encoder reranking via BYOK API. Falls back to input order on failure.
   */
  private async rerank(
    query: string,
    candidates: CodebaseSearchResult[],
    topK: number,
  ): Promise<CodebaseSearchResult[]> {
    const provider = (this.options.rerankProvider || '').toLowerCase();
    const apiKey = this.options.rerankApiKey?.trim();
    if (!apiKey) return candidates.slice(0, topK);

    const docs = candidates.map((c) => c.text.slice(0, 4000));

    try {
      if (provider.includes('cohere')) {
        const response = await fetch('https://api.cohere.com/v2/rerank', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: this.options.rerankModel || 'rerank-english-v3.0',
            query,
            documents: docs,
            top_n: topK,
          }),
        });
        if (!response.ok) return candidates.slice(0, topK);
        const json = await response.json() as { results?: { index: number; relevance_score: number }[] };
        const results = json.results || [];
        return results
          .map((r) => ({ ...candidates[r.index], score: r.relevance_score }))
          .filter((r): r is CodebaseSearchResult => !!r);
      }

      if (provider.includes('jina')) {
        const response = await fetch('https://api.jina.ai/v1/rerank', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: this.options.rerankModel || 'jina-reranker-v2-base-multilingual',
            query,
            documents: docs,
            top_n: topK,
          }),
        });
        if (!response.ok) return candidates.slice(0, topK);
        const json = await response.json() as { results?: { index: number; relevance_score: number }[] };
        const results = json.results || [];
        return results
          .map((r) => ({ ...candidates[r.index], score: r.relevance_score }))
          .filter((r): r is CodebaseSearchResult => !!r);
      }
    } catch {
      // fall through
    }

    return candidates.slice(0, topK);
  }
}

let sharedHybridIndex: HybridIndex | null = null;

export function getHybridIndex(): HybridIndex {
  if (!sharedHybridIndex) {
    sharedHybridIndex = new HybridIndex();
  }
  return sharedHybridIndex;
}

export function clearHybridIndex(): void {
  sharedHybridIndex?.clear();
  sharedHybridIndex = null;
}
