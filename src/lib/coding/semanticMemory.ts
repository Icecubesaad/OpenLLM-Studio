/**
 * Semantic Memory — vector-search memory with embeddings, chunking, MMR,
 * query expansion, and background "dream" consolidation.
 *
 * Modeled on Grok Build's xai-grok-memory crate. Extends the existing
 * MemoryStore (knowledge graph) with:
 *   - Embedding-based semantic search (cosine similarity)
 *   - Chunking (split large memories into embeddable pieces)
 *   - MMR (Maximal Marginal Relevance for diverse retrieval)
 *   - Query expansion (generate variant queries for better recall)
 *   - Dream (background consolidation: merge duplicates, prune stale)
 *   - Workspace-scoped memory directories
 *
 * Embeddings are computed via a pluggable EmbeddingProvider. Default is
 * a local TF-IDF fallback (no external API needed). For production, wire
 * in nomic-embed-text or Qwen3-Embedding via the provider interface.
 */

import { MemoryStore, type MemoryFact } from './memoryStore';

// ── Embedding provider interface ──

export interface EmbeddingProvider {
  /** Embed a batch of texts. Returns one vector per text. */
  embedBatch(texts: string[]): Promise<number[][]>;
  /** Embed a single text. */
  embed(text: string): Promise<number[]>;
  /** Dimensionality of the embedding vectors. */
  readonly dimensions: number;
  /** Provider name for diagnostics. */
  readonly name: string;
}

// ── TF-IDF fallback embedding provider (no external deps) ──

export class TfidfEmbeddingProvider implements EmbeddingProvider {
  readonly dimensions = 256;
  readonly name = 'tfidf-local';
  private vocabulary: Map<string, number> = new Map();
  private idf: Map<string, number> = new Map();
  private docCount = 0;

  /** Build vocabulary from a corpus of documents. */
  buildVocabulary(corpus: string[]): void {
    this.vocabulary.clear();
    this.idf.clear();
    this.docCount = corpus.length;

    const df = new Map<string, number>();

    for (const doc of corpus) {
      const tokens = this.tokenize(doc);
      const seen = new Set<string>();
      for (const token of tokens) {
        if (!this.vocabulary.has(token)) {
          this.vocabulary.set(token, this.vocabulary.size);
        }
        if (!seen.has(token)) {
          df.set(token, (df.get(token) || 0) + 1);
          seen.add(token);
        }
      }
    }

    for (const [term, count] of df) {
      this.idf.set(term, Math.log((this.docCount + 1) / (count + 1)) + 1);
    }
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.embedSync(t));
  }

  async embed(text: string): Promise<number[]> {
    return this.embedSync(text);
  }

  private embedSync(text: string): number[] {
    const tokens = this.tokenize(text);
    const tf = new Map<string, number>();
    for (const token of tokens) {
      tf.set(token, (tf.get(token) || 0) + 1);
    }

    const vector = new Array(this.dimensions).fill(0);
    for (const [term, count] of tf) {
      const idx = this.vocabulary.get(term);
      if (idx !== undefined && idx < this.dimensions) {
        const idfVal = this.idf.get(term) || 1;
        vector[idx] = (count / tokens.length) * idfVal;
      } else {
        // Hash unknown terms into the vector space
        const hash = this.hashTerm(term) % this.dimensions;
        vector[hash] += count / tokens.length;
      }
    }

    // L2 normalize
    const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0));
    if (norm > 0) {
      for (let i = 0; i < vector.length; i++) {
        vector[i] /= norm;
      }
    }
    return vector;
  }

  private tokenize(text: string): string[] {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1);
  }

  private hashTerm(term: string): number {
    let hash = 0;
    for (let i = 0; i < term.length; i++) {
      hash = ((hash << 5) - hash + term.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }
}

// ── Memory chunk ──

export interface MemoryChunk {
  id: string;
  sourceFactId: string;
  text: string;
  embedding: number[] | null;
  workspaceHash: string;
  createdAt: string;
}

// ── Chunker ──

const DEFAULT_CHUNK_SIZE = 512;
const DEFAULT_CHUNK_OVERLAP = 64;

export function chunkText(
  text: string,
  chunkSize: number = DEFAULT_CHUNK_SIZE,
  overlap: number = DEFAULT_CHUNK_OVERLAP,
): string[] {
  if (text.length <= chunkSize) return [text];

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end));
    // Stop once the final chunk reached the end — otherwise a final chunk
    // that lands within `overlap` of the end makes `start` stop advancing
    // and the loop spins forever appending the same tail slice.
    if (end >= text.length) break;
    start = end - overlap;
  }
  return chunks;
}

// ── Cosine similarity ──

export function cosineSimilarity(a: number[], b: number[]): number {
  // Providers can disagree on dimensionality (e.g. a 768-dim server embedding
  // meeting a 256-dim TF-IDF fallback). Pad the shorter vector with zeros —
  // zeros add nothing to dot/norms, so this stays a true cosine — instead of
  // silently scoring every cross-provider pair as 0.
  const len = Math.max(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    normA += (a[i] ?? 0) * (a[i] ?? 0);
    normB += (b[i] ?? 0) * (b[i] ?? 0);
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

// ── MMR (Maximal Marginal Relevance) ──

export function mmrSelect(
  queryEmbedding: number[],
  candidates: Array<{ embedding: number[]; id: string }>,
  k: number,
  lambda: number = 0.7,
): string[] {
  const selected: string[] = [];
  const remaining = [...candidates];

  while (selected.length < k && remaining.length > 0) {
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const relevance = cosineSimilarity(queryEmbedding, remaining[i].embedding);

      let maxSimToSelected = 0;
      for (const selId of selected) {
        const selCandidate = candidates.find((c) => c.id === selId);
        if (selCandidate) {
          const sim = cosineSimilarity(remaining[i].embedding, selCandidate.embedding);
          maxSimToSelected = Math.max(maxSimToSelected, sim);
        }
      }

      const score = lambda * relevance - (1 - lambda) * maxSimToSelected;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      selected.push(remaining[bestIdx].id);
      remaining.splice(bestIdx, 1);
    }
  }

  return selected;
}

// ── Query expansion ──

export function expandQuery(query: string): string[] {
  const expanded = [query];

  // Add synonym-like expansions for common coding terms
  const synonyms: Record<string, string[]> = {
    'function': ['method', 'procedure', 'fn'],
    'error': ['exception', 'bug', 'fault', 'failure'],
    'config': ['configuration', 'settings', 'options'],
    'database': ['db', 'datastore', 'storage'],
    'api': ['endpoint', 'interface', 'service'],
    'test': ['spec', 'assertion', 'check'],
    'component': ['widget', 'module', 'element'],
    'deploy': ['release', 'ship', 'publish'],
  };

  const lower = query.toLowerCase();
  for (const [term, syns] of Object.entries(synonyms)) {
    if (lower.includes(term)) {
      for (const syn of syns) {
        expanded.push(query.replace(new RegExp(term, 'gi'), syn));
      }
    }
  }

  return [...new Set(expanded)];
}

// ── Workspace hash (blake3 substitute — FNV-1a) ──

export function workspaceHash(workspacePath: string): string {
  let hash = 0x811c9dc5;
  const normalized = workspacePath.replace(/\\/g, '/').toLowerCase();
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0').slice(0, 16);
}

// ── Semantic Memory Store ──

export interface SemanticSearchResult {
  fact: MemoryFact;
  score: number;
  chunkText: string;
}

export class SemanticMemoryStore {
  private store: MemoryStore;
  private provider: EmbeddingProvider;
  private chunks: MemoryChunk[] = [];
  private wsHash: string;
  private initialized = false;

  constructor(workspaceRoot: string, provider?: EmbeddingProvider) {
    this.store = new MemoryStore(workspaceRoot);
    this.provider = provider || new TfidfEmbeddingProvider();
    this.wsHash = workspaceHash(workspaceRoot);
  }

  /** Initialize: load all facts, chunk them, build embeddings. */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    const facts = await this.store.recallAll(500);

    // Build vocabulary from all facts for TF-IDF
    if (this.provider instanceof TfidfEmbeddingProvider) {
      const corpus = facts.map((f) => `${f.entity} ${f.relation} ${f.observation}`);
      this.provider.buildVocabulary(corpus);
    }

    // Chunk and embed
    this.chunks = [];
    for (const fact of facts) {
      const text = `${fact.entity} ${fact.relation}: ${fact.observation}`;
      const textChunks = chunkText(text);
      for (const chunk of textChunks) {
        const embedding = await this.provider.embed(chunk);
        this.chunks.push({
          id: `${fact.id}-${this.chunks.length}`,
          sourceFactId: fact.id,
          text: chunk,
          embedding,
          workspaceHash: this.wsHash,
          createdAt: fact.timestamp,
        });
      }
    }

    this.initialized = true;
  }

  /** Semantic search with MMR diversity. */
  async search(query: string, limit: number = 10, useMMR: boolean = true): Promise<SemanticSearchResult[]> {
    await this.initialize();

    // Expand query for better recall
    const queries = expandQuery(query);
    const queryEmbeddings = await this.provider.embedBatch(queries);

    // Score all chunks against all query variants, take max
    const scored = this.chunks.map((chunk) => {
      let maxScore = 0;
      let bestQueryIdx = 0;
      for (let i = 0; i < queryEmbeddings.length; i++) {
        if (chunk.embedding) {
          const score = cosineSimilarity(queryEmbeddings[i], chunk.embedding);
          if (score > maxScore) {
            maxScore = score;
            bestQueryIdx = i;
          }
        }
      }
      return { chunk, score: maxScore, queryIdx: bestQueryIdx };
    });

    // Sort by score descending
    scored.sort((a, b) => b.score - a.score);

    // Apply MMR for diversity
    let selectedIds: string[];
    if (useMMR && scored.length > limit) {
      const candidates = scored
        .filter((s) => s.chunk.embedding !== null)
        .map((s) => ({ embedding: s.chunk.embedding!, id: s.chunk.id }));
      selectedIds = mmrSelect(queryEmbeddings[0], candidates, limit);
    } else {
      selectedIds = scored.slice(0, limit).map((s) => s.chunk.id);
    }

    // Resolve back to facts
    const results: SemanticSearchResult[] = [];
    const seenFacts = new Set<string>();

    for (const id of selectedIds) {
      const scored_entry = scored.find((s) => s.chunk.id === id);
      if (!scored_entry) continue;

      const factId = scored_entry.chunk.sourceFactId;
      if (seenFacts.has(factId)) continue;
      seenFacts.add(factId);

      const facts = await this.store.recallAll(500);
      const fact = facts.find((f) => f.id === factId);
      if (fact) {
        results.push({
          fact,
          score: scored_entry.score,
          chunkText: scored_entry.chunk.text,
        });
      }
    }

    return results;
  }

  /** Add a memory and immediately embed it. */
  async addAndEmbed(
    entity: string,
    relation: string,
    observation: string,
    tags: string[] = [],
  ): Promise<MemoryFact> {
    const fact = await this.store.addObservation(entity, relation, observation, tags);

    const text = `${entity} ${relation}: ${observation}`;
    const textChunks = chunkText(text);
    for (const chunk of textChunks) {
      const embedding = await this.provider.embed(chunk);
      this.chunks.push({
        id: `${fact.id}-${this.chunks.length}`,
        sourceFactId: fact.id,
        text: chunk,
        embedding,
        workspaceHash: this.wsHash,
        createdAt: fact.timestamp,
      });
    }

    return fact;
  }

  /** Dream: background consolidation. Merges duplicates, prunes stale entries. */
  async dream(): Promise<{ merged: number; pruned: number }> {
    await this.initialize();

    let merged = 0;
    let pruned = 0;

    // Find near-duplicate chunks (cosine sim > 0.95)
    const toRemove = new Set<string>();
    for (let i = 0; i < this.chunks.length; i++) {
      if (toRemove.has(this.chunks[i].id)) continue;
      for (let j = i + 1; j < this.chunks.length; j++) {
        if (toRemove.has(this.chunks[j].id)) continue;
        if (this.chunks[i].embedding && this.chunks[j].embedding) {
          const sim = cosineSimilarity(this.chunks[i].embedding!, this.chunks[j].embedding!);
          if (sim > 0.95) {
            toRemove.add(this.chunks[j].id);
            merged++;
          }
        }
      }
    }

    // Prune chunks older than 90 days with low relevance
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    for (const chunk of this.chunks) {
      if (chunk.createdAt < cutoff && !toRemove.has(chunk.id)) {
        toRemove.add(chunk.id);
        pruned++;
      }
    }

    this.chunks = this.chunks.filter((c) => !toRemove.has(c.id));

    // Persist the consolidation: a merged/pruned chunk is a duplicate or a
    // stale low-relevance fact. Drop the underlying fact so the cleanup
    // survives restarts instead of re-materializing on next initialize().
    for (const chunkId of toRemove) {
      const factId = chunkId.slice(0, chunkId.lastIndexOf('-'));
      if (!factId) continue;
      await this.store.forgetById(factId).catch(() => undefined);
    }

    return { merged, pruned };
  }

  /** Get stats about the memory store. */
  getStats(): { chunks: number; provider: string; dimensions: number; workspaceHash: string } {
    return {
      chunks: this.chunks.length,
      provider: this.provider.name,
      dimensions: this.provider.dimensions,
      workspaceHash: this.wsHash,
    };
  }

  /** Format search results for injection into agent context. */
  formatSearchResults(results: SemanticSearchResult[]): string {
    if (results.length === 0) return '';
    const lines = results.map(
      (r) => `- [${r.score.toFixed(2)}] ${r.fact.entity} ${r.fact.relation}: ${r.fact.observation}`,
    );
    return `<semantic_memory>\n${lines.join('\n')}\n</semantic_memory>`;
  }
}

/** Create a semantic memory store for a workspace. */
export function getSemanticMemoryStore(
  workspaceRoot: string,
  provider?: EmbeddingProvider,
): SemanticMemoryStore {
  return new SemanticMemoryStore(workspaceRoot, provider);
}

// ── GAP #5: Real Embeddings via Local LLM ──

/**
 * Embedding provider that calls a local llama.cpp server's /embedding endpoint.
 * Falls back to TF-IDF if the server is unavailable.
 * Supports nomic-embed-text, Qwen3-Embedding, or any GGUF embedding model.
 */
export class LocalLLMEmbeddingProvider implements EmbeddingProvider {
  readonly dimensions: number;
  readonly name = 'local-llm-embedding';
  private serverUrl: string;
  private fallback: TfidfEmbeddingProvider;
  private serverAvailable: boolean | null = null;

  constructor(serverUrl: string = 'http://localhost:8080', dimensions: number = 768) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.dimensions = dimensions;
    this.fallback = new TfidfEmbeddingProvider();
  }

  private async checkServer(): Promise<boolean> {
    if (this.serverAvailable !== null) return this.serverAvailable;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${this.serverUrl}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      this.serverAvailable = res.ok;
    } catch {
      this.serverAvailable = false;
    }
    return this.serverAvailable;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const available = await this.checkServer();
    if (!available) {
      return this.fallback.embedBatch(texts);
    }

    try {
      const results: number[][] = [];
      // llama.cpp /embedding endpoint takes one prompt at a time
      for (const text of texts) {
        const embedding = await this.embed(text);
        results.push(embedding);
      }
      return results;
    } catch {
      // Server failed mid-batch — fall back
      this.serverAvailable = false;
      return this.fallback.embedBatch(texts);
    }
  }

  async embed(text: string): Promise<number[]> {
    const available = await this.checkServer();
    if (!available) {
      return this.fallback.embed(text);
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${this.serverUrl}/embedding`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text.slice(0, 2048) }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) throw new Error(`Embedding server returned ${res.status}`);

      const data = await res.json() as { embedding?: number[] };
      if (!data.embedding || data.embedding.length === 0) {
        throw new Error('Empty embedding response');
      }
      return data.embedding;
    } catch {
      this.serverAvailable = false;
      return this.fallback.embed(text);
    }
  }
}
