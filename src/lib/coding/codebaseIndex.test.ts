import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GlobMatch, LspSymbolItem } from './tauri';
import {
  buildCodebaseIndex,
  getCachedCodebaseIndex,
  clearCodebaseIndexCache,
  getOrBuildCodebaseIndex,
  formatCodebaseMap,
} from './codebaseIndex';

function makeGlob(path: string, isDir = false): GlobMatch {
  return { path, size: 100, is_dir: isDir };
}

function makeSymbol(name: string): LspSymbolItem {
  return { name, kind: 12, detail: null };
}

describe('codebaseIndex', () => {
  beforeEach(() => {
    clearCodebaseIndexCache();
  });

  it('builds an index from source files and symbols', async () => {
    const globSearch = vi.fn().mockResolvedValue([
      makeGlob('src/lib/a.ts'),
      makeGlob('src/lib/b.tsx'),
      makeGlob('README.md'),
      makeGlob('node_modules/x/index.ts'),
      makeGlob('dist/bundle.js'),
    ]);
    const lspDocumentSymbols = vi.fn().mockImplementation((_: string, path: string) => {
      if (path.includes('a.ts')) return Promise.resolve([makeSymbol('foo'), makeSymbol('bar')]);
      if (path.includes('b.tsx')) return Promise.resolve([makeSymbol('Baz')]);
      return Promise.resolve([]);
    });

    const index = await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });

    expect(index.workspaceRoot).toBe('/workspace');
    expect(index.files).toHaveLength(2);
    expect(index.files[0].path).toBe('src/lib/a.ts');
    expect(index.files[0].symbols).toEqual(['foo', 'bar']);
    expect(index.files[1].path).toBe('src/lib/b.tsx');
    expect(index.files[1].symbols).toEqual(['Baz']);
  });

  it('skips duplicate paths and non-source files', async () => {
    const globSearch = vi.fn().mockResolvedValue([
      makeGlob('src/a.ts'),
      makeGlob('src/a.ts'),
      makeGlob('src/styles.css'),
      makeGlob('src/image.png'),
    ]);
    const lspDocumentSymbols = vi.fn().mockResolvedValue([makeSymbol('x')]);

    const index = await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    expect(index.files).toHaveLength(1);
    expect(index.files[0].path).toBe('src/a.ts');
  });

  it('respects maxFiles and maxSymbolsPerFile limits', async () => {
    const files = Array.from({ length: 10 }, (_, i) => makeGlob(`src/f${i}.ts`));
    const globSearch = vi.fn().mockResolvedValue(files);
    const lspDocumentSymbols = vi.fn().mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => makeSymbol(`sym${i}`)),
    );

    const index = await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols }, {
      maxFiles: 3,
      maxSymbolsPerFile: 5,
    });

    expect(index.files).toHaveLength(3);
    expect(index.files[0].symbols).toHaveLength(5);
  });

  it('caches the built index', async () => {
    const globSearch = vi.fn().mockResolvedValue([makeGlob('src/a.ts')]);
    const lspDocumentSymbols = vi.fn().mockResolvedValue([makeSymbol('x')]);

    const index = await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    expect(getCachedCodebaseIndex('/workspace')).toBe(index);
    expect(globSearch).toHaveBeenCalledTimes(16); // one call per extension pattern
  });

  it('returns cached index from getOrBuildCodebaseIndex by default', async () => {
    const globSearch = vi.fn().mockResolvedValue([makeGlob('src/a.ts')]);
    const lspDocumentSymbols = vi.fn().mockResolvedValue([makeSymbol('x')]);

    const first = await getOrBuildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    const second = await getOrBuildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    expect(second).toBe(first);
    expect(globSearch).toHaveBeenCalledTimes(16);
  });

  it('rebuilds when force is true', async () => {
    const globSearch = vi.fn().mockResolvedValue([makeGlob('src/a.ts')]);
    const lspDocumentSymbols = vi.fn().mockResolvedValue([makeSymbol('x')]);

    const first = await getOrBuildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    const second = await getOrBuildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols }, { force: true });
    expect(second).not.toBe(first);
    expect(globSearch).toHaveBeenCalledTimes(32);
  });

  it('clears cache for a specific workspace', async () => {
    const globSearch = vi.fn().mockResolvedValue([makeGlob('src/a.ts')]);
    const lspDocumentSymbols = vi.fn().mockResolvedValue([makeSymbol('x')]);

    await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    clearCodebaseIndexCache('/workspace');
    expect(getCachedCodebaseIndex('/workspace')).toBeUndefined();
  });

  it('formats a compact codebase map', () => {
    const index = {
      workspaceRoot: '/workspace',
      generatedAt: new Date().toISOString(),
      files: [
        { path: 'src/lib/a.ts', symbols: ['foo', 'bar'] },
        { path: 'src/lib/b.tsx', symbols: [] },
      ],
    };
    const map = formatCodebaseMap(index);
    expect(map).toContain('[CODEBASE MAP]');
    expect(map).toContain('src/lib/a.ts — foo, bar');
    expect(map).toContain('src/lib/b.tsx');
    expect(map).toContain('Read 1-2 files');
  });

  it('returns empty string for empty or missing index', () => {
    expect(formatCodebaseMap(undefined)).toBe('');
    expect(formatCodebaseMap({ workspaceRoot: '/w', files: [], generatedAt: '' })).toBe('');
  });

  it('filters out default symbols', async () => {
    const globSearch = vi.fn().mockResolvedValue([makeGlob('src/a.ts')]);
    const lspDocumentSymbols = vi.fn().mockResolvedValue([
      makeSymbol('useful'),
      makeSymbol('default'),
      makeSymbol('<default>'),
    ]);

    const index = await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    expect(index.files[0].symbols).toEqual(['useful']);
  });

  it('handles symbol fetch failures gracefully', async () => {
    const globSearch = vi.fn().mockResolvedValue([makeGlob('src/a.ts')]);
    const lspDocumentSymbols = vi.fn().mockRejectedValue(new Error('lsp down'));

    const index = await buildCodebaseIndex('/workspace', { globSearch, lspDocumentSymbols });
    expect(index.files).toHaveLength(1);
    expect(index.files[0].symbols).toEqual([]);
  });
});
