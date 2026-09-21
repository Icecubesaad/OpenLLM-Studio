import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  chunkText,
  cosineSimilarity,
  expandQuery,
  getSemanticMemoryStore,
  mmrSelect,
  SemanticMemoryStore,
  TfidfEmbeddingProvider,
  workspaceHash,
  type EmbeddingProvider,
} from './semanticMemory';

// MemoryStore persists to localStorage in browser runtimes (jsdom provides it);
// the tauri write path is never hit in these tests.
vi.mock('./tauri', () => ({
  readWorkspaceFile: vi.fn(async () => '{}'),
  writeWorkspaceFile: vi.fn(async () => {}),
}));

describe('TfidfEmbeddingProvider', () => {
  it('produces normalized deterministic vectors', async () => {
    const provider = new TfidfEmbeddingProvider();
    provider.buildVocabulary(['the quick brown fox jumps', 'lazy dog sleeps all day']);
    const a = await provider.embed('the quick fox');
    const b = await provider.embed('the quick fox');
    expect(a).toHaveLength(provider.dimensions);
    expect(a).toEqual(b);

    const norm = Math.sqrt(a.reduce((s, v) => s + v * v, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it('ranks related documents above unrelated ones', async () => {
    const provider = new TfidfEmbeddingProvider();
    provider.buildVocabulary([
      'implement the authentication flow with tokens',
      'database schema for user accounts',
      'pizza toppings and cooking times',
    ]);
    const query = await provider.embed('authentication tokens for login');
    const auth = await provider.embed('token based authentication implementation');
    const pizza = await provider.embed('pizza cooking times toppings');
    expect(cosineSimilarity(query, auth)).toBeGreaterThan(cosineSimilarity(query, pizza));
  });
});

describe('chunkText', () => {
  it('returns the whole text when under the chunk size', () => {
    expect(chunkText('short text', 100, 10)).toEqual(['short text']);
  });

  it('splits long text with overlap', () => {
    const text = 'a'.repeat(1200);
    const chunks = chunkText(text, 512, 64);
    expect(chunks.length).toBeGreaterThan(1);
    // Overlap: consecutive chunks share the tail of the previous one
    const joined = chunks.join('');
    expect(joined.length).toBeGreaterThanOrEqual(1200);
  });
});

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors and 0 for orthogonal ones', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 5);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 5);
  });

  it('zero-pads mismatched lengths and returns 0 for zero vectors', () => {
    // Mismatched dimensions are padded with zeros, not scored as 0 — that
    // zeroed out all cross-provider retrieval (768-dim server vs 256-dim
    // TF-IDF fallback). [1] vs [1,2] shares direction on axis 0.
    expect(cosineSimilarity([1], [1, 2])).toBeCloseTo(1 / Math.sqrt(5));
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('mmrSelect', () => {
  it('selects k diverse candidates', () => {
    const query = [1, 0, 0];
    const candidates = [
      { id: 'a', embedding: [1, 0, 0] },
      { id: 'b', embedding: [1, 0, 0] }, // exact duplicate of a
      { id: 'c', embedding: [0.1, 0.9, 0] }, // diverse
    ];
    // Low lambda favors diversity: after picking a, b is penalized for being
    // identical, so c wins the second slot.
    const selected = mmrSelect(query, candidates, 2, 0.3);
    expect(selected).toHaveLength(2);
    expect(selected).toContain('c');
  });

  it('returns nothing for empty candidates', () => {
    expect(mmrSelect([1, 0], [], 3)).toEqual([]);
  });
});

describe('expandQuery', () => {
  it('returns the original query plus synonym variants', () => {
    const expanded = expandQuery('fix the database error');
    expect(expanded[0]).toBe('fix the database error');
    expect(expanded).toContain('fix the db error');
    expect(expanded).toContain('fix the database bug');
  });

  it('deduplicates identical expansions', () => {
    const expanded = expandQuery('no synonyms here');
    expect(expanded).toEqual(['no synonyms here']);
  });
});

describe('workspaceHash', () => {
  it('is stable and case/separator insensitive', () => {
    expect(workspaceHash('C:/Users/me/project')).toBe(workspaceHash('c:\\users\\me\\project'));
    // FNV-1a 32-bit → 8 hex chars after padding
    expect(workspaceHash('/home/user/proj')).toHaveLength(8);
  });
});

describe('SemanticMemoryStore', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('can add and embed a fact, then search finds it', async () => {
    const store = new SemanticMemoryStore('/ws/test');
    await store.initialize();
    await store.addAndEmbed('AuthService', 'uses', 'JWT tokens for login');
    const results = await store.search('authentication tokens');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].fact.entity).toBe('AuthService');
  });

  it('reports stats with the provider identity', () => {
    const fake: EmbeddingProvider = {
      dimensions: 8,
      name: 'fake',
      embed: async (t) => new Array(8).fill(t.length),
      embedBatch: async (ts) => ts.map((t) => new Array(8).fill(t.length)),
    };
    const store = new SemanticMemoryStore('/ws/stats', fake);
    const stats = store.getStats();
    expect(stats.provider).toBe('fake');
    expect(stats.dimensions).toBe(8);
    expect(stats.workspaceHash).toBe(workspaceHash('/ws/stats'));
  });

  it('formats search results for agent context', async () => {
    const store = getSemanticMemoryStore('/ws/fmt');
    await store.initialize();
    await store.addAndEmbed('Logger', 'logs', 'structured JSON output');
    const results = await store.search('structured logging');
    const formatted = store.formatSearchResults(results);
    expect(formatted).toContain('<semantic_memory>');
    expect(formatted).toContain('Logger');
  });
});
