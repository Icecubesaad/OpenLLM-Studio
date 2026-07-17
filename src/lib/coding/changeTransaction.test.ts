import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChangeTransaction } from './changeTransaction';
import { readWorkspaceFile, writeWorkspaceFile } from './tauri';

vi.mock('./tauri', () => ({
  readWorkspaceFile: vi.fn(),
  writeWorkspaceFile: vi.fn(),
}));

const mockedReadWorkspaceFile = vi.mocked(readWorkspaceFile);
const mockedWriteWorkspaceFile = vi.mocked(writeWorkspaceFile);

describe('ChangeTransaction', () => {
  beforeEach(() => {
    mockedReadWorkspaceFile.mockReset();
    mockedWriteWorkspaceFile.mockReset();
  });

  it('prepares snapshots of target files', async () => {
    mockedReadWorkspaceFile.mockResolvedValue('original content');

    const tx = new ChangeTransaction('/ws');
    await tx.addEdit('src/a.ts', 'new content');
    const prep = await tx.prepare();

    expect(prep.ok).toBe(true);
    expect(tx.isPrepared).toBe(true);
    expect(mockedReadWorkspaceFile).toHaveBeenCalledWith('src/a.ts', '/ws');
  });

  it('commits all edits atomically', async () => {
    mockedReadWorkspaceFile.mockResolvedValue('original');

    const tx = new ChangeTransaction('/ws');
    await tx.addEdit('src/a.ts', 'new A');
    await tx.addEdit('src/b.ts', 'new B');
    const result = await tx.commit();

    expect(result.committed).toBe(true);
    expect(result.editedPaths).toContain('src/a.ts');
    expect(result.editedPaths).toContain('src/b.ts');
    expect(mockedWriteWorkspaceFile).toHaveBeenCalledWith('src/a.ts', 'new A', '/ws');
    expect(mockedWriteWorkspaceFile).toHaveBeenCalledWith('src/b.ts', 'new B', '/ws');
  });

  it('rolls back to original content', async () => {
    mockedReadWorkspaceFile.mockResolvedValue('original');

    const tx = new ChangeTransaction('/ws');
    await tx.addEdit('src/a.ts', 'new content');
    await tx.prepare();
    await tx.commit();
    const rollback = await tx.rollback();

    expect(rollback.editedPaths).toContain('src/a.ts');
    expect(mockedWriteWorkspaceFile).toHaveBeenLastCalledWith('src/a.ts', 'original', '/ws');
  });

  it('apply rolls back when validation fails', async () => {
    mockedReadWorkspaceFile.mockResolvedValue('original');

    const tx = new ChangeTransaction('/ws', [{ command: 'exit 1', label: 'fail' }]);
    await tx.addEdit('src/a.ts', 'new content');
    const result = await tx.apply();

    expect(result.committed).toBe(false);
    expect(result.error).toContain('Validation failed');
  });

  it('does not allow adding edits after prepare', async () => {
    mockedReadWorkspaceFile.mockResolvedValue('original');

    const tx = new ChangeTransaction('/ws');
    await tx.addEdit('src/a.ts', 'new content');
    await tx.prepare();

    await expect(tx.addEdit('src/b.ts', 'too late')).rejects.toThrow('Cannot add edits after prepare');
  });

  it('returns conflict when file changes between reads', async () => {
    mockedReadWorkspaceFile
      .mockResolvedValueOnce('original')
      .mockResolvedValueOnce('modified');

    const tx = new ChangeTransaction('/ws');
    await tx.addEdit('src/a.ts', 'new content');
    await tx.prepare();

    // Simulate addEdit reading the file again somehow by resetting snapshots
    // and re-preparing (the implementation snapshots on each prepare).
    (tx as unknown as { prepared: boolean }).prepared = false;
    const prep = await tx.prepare();

    expect(prep.ok).toBe(false);
    expect(prep.error).toContain('Conflict detected');
  });
});
