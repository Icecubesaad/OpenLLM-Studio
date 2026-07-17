import { describe, it, expect, vi, beforeEach } from 'vitest';
import { expandMentions } from './mentions';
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
