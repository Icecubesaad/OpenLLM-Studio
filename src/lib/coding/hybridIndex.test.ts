import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HybridIndex } from './hybridIndex';
import { CodebaseIndex } from './codebaseIndex';
import { CodeGraph } from './codeGraph';
import { runGitCommand, globSearch, readWorkspaceFile } from './tauri';

vi.mock('./tauri', () => ({
  runGitCommand: vi.fn(),
  globSearch: vi.fn(),
  readWorkspaceFile: vi.fn(),
}));

vi.mock('./codeGraph', () => ({
  CodeGraph: vi.fn(function () {
    return {
      build: vi.fn().mockResolvedValue(undefined),
      findSymbol: vi.fn().mockReturnValue([]),
      blastRadius: vi.fn().mockReturnValue({ symbols: [] }),
    };
  }),
}));

const mockedRunGitCommand = vi.mocked(runGitCommand);
const MockedCodebaseIndex = vi.mocked(CodebaseIndex);

function makeResult(path: string, startLine: number, text: string, score: number) {
  return { path, startLine, text, score, endLine: startLine + 1 };
}

const mockedGlobSearch = vi.mocked(globSearch);
const mockedReadWorkspaceFile = vi.mocked(readWorkspaceFile);

describe('HybridIndex', () => {
  beforeEach(() => {
    // Use clearAllMocks so the CodeGraph constructor mock implementation
    // (set up once by vi.mock) survives resets.
    vi.clearAllMocks();
    mockedRunGitCommand.mockReset().mockResolvedValue('');
    mockedGlobSearch.mockReset().mockResolvedValue([]);
    mockedReadWorkspaceFile.mockReset().mockResolvedValue('');
  });

  it('returns empty results before indexing', async () => {
    const index = new HybridIndex();
    const results = await index.search('query');
    expect(results).toEqual([]);
  });

  it('fuses bm25 and semantic ranked lists with RRF', async () => {
    const baseIndex = new CodebaseIndex();
    vi.spyOn(baseIndex, 'keywordSearch').mockResolvedValue([
      makeResult('src/a.ts', 1, 'alpha', 0.9),
      makeResult('src/b.ts', 1, 'beta', 0.5),
    ]);
    vi.spyOn(baseIndex, 'semanticSearch').mockResolvedValue([
      makeResult('src/b.ts', 1, 'beta', 0.8),
      makeResult('src/c.ts', 1, 'gamma', 0.7),
    ]);

    const index = new HybridIndex(baseIndex);
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });
    const results = await index.search('query', 3);

    const paths = results.map((r) => r.path);
    expect(paths).toContain('src/a.ts');
    expect(paths).toContain('src/b.ts');
    expect(paths).toContain('src/c.ts');
    expect(results[0].score).toBeGreaterThan(0);
  });

  it('builds a code graph when graph signals are enabled', async () => {
    const baseIndex = new CodebaseIndex();
    vi.spyOn(baseIndex, 'keywordSearch').mockResolvedValue([
      makeResult('src/a.ts', 1, 'alpha', 0.5),
    ]);
    vi.spyOn(baseIndex, 'semanticSearch').mockResolvedValue([
      makeResult('src/a.ts', 1, 'alpha', 0.5),
    ]);

    const index = new HybridIndex(baseIndex);
    await expect(index.indexWorkspace('/ws', { useGraphSignals: true, useGitSignals: false })).resolves.toBeUndefined();
    const results = await index.search('query', 1);

    expect(results[0].path).toBe('src/a.ts');
    expect(results[0].score).toBeGreaterThan(0);
  });

  it('boosts results with git trajectory signals', async () => {
    mockedRunGitCommand
      .mockResolvedValueOnce('src/a.ts\nsrc/a.ts\n') // recency
      .mockResolvedValueOnce('10\t5\tsrc/a.ts\n'); // churn

    const baseIndex = new CodebaseIndex();
    vi.spyOn(baseIndex, 'keywordSearch').mockResolvedValue([
      makeResult('src/a.ts', 1, 'alpha', 0.5),
    ]);
    vi.spyOn(baseIndex, 'semanticSearch').mockResolvedValue([
      makeResult('src/a.ts', 1, 'alpha', 0.5),
    ]);

    const index = new HybridIndex(baseIndex);
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: true });
    const results = await index.search('query', 1);

    expect(results[0].path).toBe('src/a.ts');
    expect(results[0].score).toBeGreaterThan(0);
    expect(mockedRunGitCommand).toHaveBeenNthCalledWith(1, '/ws', [
      'log', '--max-count=500', '--since=90 days ago', '--name-only', '--pretty=format:',
    ]);
    expect(mockedRunGitCommand).toHaveBeenNthCalledWith(2, '/ws', [
      'log', '--max-count=500', '--numstat', '--pretty=format:',
    ]);
  });

  it('falls back to fused order when reranker is enabled but no API key', async () => {
    const baseIndex = new CodebaseIndex();
    vi.spyOn(baseIndex, 'keywordSearch').mockResolvedValue([
      makeResult('src/a.ts', 1, 'alpha', 0.9),
    ]);
    vi.spyOn(baseIndex, 'semanticSearch').mockResolvedValue([
      makeResult('src/b.ts', 1, 'beta', 0.8),
    ]);

    const index = new HybridIndex(baseIndex);
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false, useReranker: true });
    const results = await index.search('query', 2);

    expect(results.length).toBeLessThanOrEqual(2);
    expect(results[0].score).toBeGreaterThan(0);
  });

  it('reindexes a same-root workspace after invalidation', async () => {
    const baseIndex = new CodebaseIndex();
    const indexWorkspace = vi.spyOn(baseIndex, 'indexWorkspace');
    const keywordSearch = vi.spyOn(baseIndex, 'keywordSearch');
    const semanticSearch = vi.spyOn(baseIndex, 'semanticSearch');
    keywordSearch.mockResolvedValue([makeResult('src/old.ts', 1, 'old', 0.9)]);
    semanticSearch.mockResolvedValue([]);

    const index = new HybridIndex(baseIndex);
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });
    expect((await index.search('query', 1))[0].path).toBe('src/old.ts');

    keywordSearch.mockResolvedValue([makeResult('src/new.ts', 1, 'new', 0.9)]);
    index.invalidate('/ws');
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });

    expect(indexWorkspace).toHaveBeenCalledTimes(2);
    expect((await index.search('query', 1))[0].path).toBe('src/new.ts');
  });

  it('coalesces concurrent requests for the same index build', async () => {
    const baseIndex = new CodebaseIndex();
    const indexWorkspace = vi.spyOn(baseIndex, 'indexWorkspace').mockResolvedValue(undefined);
    const index = new HybridIndex(baseIndex);
    const options = { useGraphSignals: false, useGitSignals: false };

    await Promise.all([
      index.indexWorkspace('/ws', options),
      index.indexWorkspace('/ws', options),
    ]);

    expect(indexWorkspace).toHaveBeenCalledTimes(1);
  });

  it('does not publish an index invalidated while it is rebuilding', async () => {
    const baseIndex = new CodebaseIndex();
    let releaseIndex!: () => void;
    let indexStarted!: () => void;
    const indexReady = new Promise<void>((resolve) => { releaseIndex = resolve; });
    const started = new Promise<void>((resolve) => { indexStarted = resolve; });
    const indexWorkspace = vi.spyOn(baseIndex, 'indexWorkspace').mockImplementation(async () => {
      indexStarted();
      await indexReady;
    });

    const index = new HybridIndex(baseIndex);
    const indexing = index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });
    await started;
    index.invalidate('/ws');
    releaseIndex();
    await indexing;

    expect(indexWorkspace).toHaveBeenCalledTimes(1);
    expect(await index.search('query')).toEqual([]);
  });

  it('reindexes a same-root workspace when options change', async () => {
    const baseIndex = new CodebaseIndex();
    const indexWorkspace = vi.spyOn(baseIndex, 'indexWorkspace');
    const index = new HybridIndex(baseIndex);

    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: true });

    expect(indexWorkspace).toHaveBeenCalledTimes(2);
    expect(indexWorkspace).toHaveBeenLastCalledWith('/ws', {
      useGraphSignals: false,
      useGitSignals: true,
    });
  });

  it('only invalidates the matching workspace and normalizes root separators', async () => {
    const baseIndex = new CodebaseIndex();
    const indexWorkspace = vi.spyOn(baseIndex, 'indexWorkspace');
    const index = new HybridIndex(baseIndex);
    const options = { useGraphSignals: false, useGitSignals: false };

    await index.indexWorkspace('/ws/', options);
    index.invalidate('/other');
    await index.indexWorkspace('/ws', options);
    expect(indexWorkspace).toHaveBeenCalledTimes(1);

    index.invalidate('/ws');
    await index.indexWorkspace('/ws', options);
    expect(indexWorkspace).toHaveBeenCalledTimes(2);
  });

  it('clears disabled signal state when same-root options change', async () => {
    const baseIndex = new CodebaseIndex();
    const indexWorkspace = vi.spyOn(baseIndex, 'indexWorkspace');
    const index = new HybridIndex(baseIndex);

    await index.indexWorkspace('/ws', { useGraphSignals: true, useGitSignals: false });
    await index.indexWorkspace('/ws', { useGraphSignals: false, useGitSignals: false });

    expect(indexWorkspace).toHaveBeenCalledTimes(2);
    expect(CodeGraph).toHaveBeenCalledTimes(1);
  });
});
