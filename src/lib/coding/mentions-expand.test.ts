import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expandMentions, resolveMentions, MAX_MENTION_TOTAL_CHARS } from './mentions';
import { listWorkspaceFiles, readWorkspaceFile, searchCode } from './tauri';

vi.mock('./tauri', () => ({
  listWorkspaceFiles: vi.fn(),
  readWorkspaceFile: vi.fn(),
  searchCode: vi.fn(),
}));

const mockedListWorkspaceFiles = vi.mocked(listWorkspaceFiles);
const mockedReadWorkspaceFile = vi.mocked(readWorkspaceFile);
const mockedSearchCode = vi.mocked(searchCode);

describe('expandMentions', () => {
  beforeEach(() => {
    mockedListWorkspaceFiles.mockReset();
    mockedReadWorkspaceFile.mockReset();
    mockedSearchCode.mockReset();
  });

  it('expands @folder and @symbol mentions', async () => {
    mockedListWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === 'src') {
        return [{ name: 'a.ts', path: 'src/a.ts', type: 'file' as const }];
      }
      return [];
    });
    mockedSearchCode.mockResolvedValue([
      {
        path: 'src/a.ts',
        line_number: 1,
        line_content: 'foo',
        match_start: 0,
        match_end: 3,
      },
    ]);

    const result = await expandMentions('check @folder/src and @symbol/foo', '/ws');

    expect(mockedListWorkspaceFiles).toHaveBeenCalledWith('src', '/ws');
    expect(mockedSearchCode).toHaveBeenCalledWith('foo', '/ws');
    expect(result).toBe('check (folder src: src/a.ts) and (symbol foo: src/a.ts:1)');
  });

  it('keeps @file mentions by attaching the selected file content', async () => {
    mockedReadWorkspaceFile.mockResolvedValue('export const answer = 42;');

    const result = await expandMentions('review @src/answer.ts', '/ws');

    expect(mockedReadWorkspaceFile).toHaveBeenCalledWith('src/answer.ts', '/ws');
    expect(result).toContain('<file path="src/answer.ts">');
    expect(result).toContain('export const answer = 42;');
    expect(result).not.toContain('@src/answer.ts');
  });

  it('preserves unreadable @file mentions instead of dropping user input', async () => {
    mockedReadWorkspaceFile.mockRejectedValue(new Error('not found'));

    await expect(expandMentions('review @src/missing.ts', '/ws')).resolves.toContain(
      '@src/missing.ts',
    );
  });
});

describe('resolveMentions budget', () => {
  it('truncates injected file blocks to the total budget', async () => {
    const big = 'x'.repeat(6000);
    const result = await resolveMentions('@src/a.ts @src/b.ts @src/c.ts @src/d.ts @src/e.ts', {
      workspaceRoot: '/ws',
      readFile: async () => big,
      globSearch: async () => [],
      searchCode: async () => [],
    });
    expect(result).toContain('truncated to the');
    expect(result.length).toBeLessThan(big.length * 5);
  });

  it('caps the legacy composer expansion path too', async () => {
    const big = 'x'.repeat(6000);
    mockedReadWorkspaceFile.mockResolvedValue(big);

    const result = await expandMentions(
      '@src/a.ts @src/b.ts @src/c.ts @src/d.ts @src/e.ts',
      '/ws',
    );

    expect((result.match(/<file path=/g) || []).length).toBe(3);
    expect(result).toContain('mention expansion(s) omitted');
  });
});
