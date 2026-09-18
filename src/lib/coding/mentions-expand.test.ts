import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expandMentions, resolveMentions, MAX_MENTION_TOTAL_CHARS } from './mentions';
import { listWorkspaceFiles, searchCode } from './tauri';

vi.mock('./tauri', () => ({
  listWorkspaceFiles: vi.fn(),
  searchCode: vi.fn(),
}));

const mockedListWorkspaceFiles = vi.mocked(listWorkspaceFiles);
const mockedSearchCode = vi.mocked(searchCode);

describe('expandMentions', () => {
  beforeEach(() => {
    mockedListWorkspaceFiles.mockReset();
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
});
