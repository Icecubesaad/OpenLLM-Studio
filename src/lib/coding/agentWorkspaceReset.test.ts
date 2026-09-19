import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resetAgentWorkspaceState, AGENT_ROOT_STATE_FILES } from './agentWorkspaceReset';
import * as tauri from './tauri';

vi.mock('./tauri', () => ({
  createWorkspaceDirectory: vi.fn(),
  deleteWorkspacePath: vi.fn(),
  globSearch: vi.fn(),
  listWorkspaceFiles: vi.fn(),
  readWorkspaceFile: vi.fn(),
  writeWorkspaceFile: vi.fn(),
}));

const deleteWorkspacePath = vi.mocked(tauri.deleteWorkspacePath);
const listWorkspaceFiles = vi.mocked(tauri.listWorkspaceFiles);
const readWorkspaceFile = vi.mocked(tauri.readWorkspaceFile);
const writeWorkspaceFile = vi.mocked(tauri.writeWorkspaceFile);

describe('resetAgentWorkspaceState', () => {
  beforeEach(() => {
    deleteWorkspacePath.mockReset();
    listWorkspaceFiles.mockReset();
    readWorkspaceFile.mockReset();
    writeWorkspaceFile.mockReset();
    readWorkspaceFile.mockResolvedValue('saved state');
    writeWorkspaceFile.mockResolvedValue(undefined);
    listWorkspaceFiles.mockResolvedValue([]);
  });

  it('deletes known plan files and allowlisted .openllm entries only', async () => {
    deleteWorkspacePath.mockResolvedValue(undefined);
    listWorkspaceFiles.mockResolvedValue([
      { name: 'memory.json', path: '.openllm/memory.json', type: 'file' },
      { name: 'notes.txt', path: '.openllm/notes.txt', type: 'file' },
    ]);
    const result = await resetAgentWorkspaceState('/workspace');

    const paths = deleteWorkspacePath.mock.calls.map((c) => c[0]);
    for (const file of AGENT_ROOT_STATE_FILES) {
      expect(paths).toContain(file);
    }
    expect(paths).toContain('.openllm/memory.json');
    expect(paths).not.toContain('.openllm/notes.txt');
    expect(paths).not.toContain('.openllm');
    expect(result.failed).toEqual([]);
  });

  it('ignores missing paths and reports real failures', async () => {
    deleteWorkspacePath.mockImplementation(async (path: string) => {
      if (path === 'plan.md') throw new Error('Path does not exist: plan.md');
      if (path === '.openllm/memory.json') throw new Error('permission denied');
      return undefined;
    });
    readWorkspaceFile.mockImplementation(async (path: string) => {
      if (path === 'plan.md') throw new Error('Path does not exist: plan.md');
      return 'saved state';
    });
    listWorkspaceFiles.mockResolvedValue([
      { name: 'memory.json', path: '.openllm/memory.json', type: 'file' },
    ]);

    const result = await resetAgentWorkspaceState('/ws');
    expect(result.removed).not.toContain('plan.md');
    expect(result.failed).toEqual([{ path: '.openllm/memory.json', error: 'permission denied' }]);
  });

  it('restores already-deleted state when a later delete fails', async () => {
    listWorkspaceFiles.mockResolvedValue([
      { name: 'memory.json', path: '.openllm/memory.json', type: 'file' },
    ]);
    deleteWorkspacePath.mockImplementation(async (path: string) => {
      if (path === 'plan.md') return undefined;
      if (path === 'PLAN.md') throw new Error('disk full');
      return undefined;
    });

    const result = await resetAgentWorkspaceState('/rollback');

    expect(result.removed).toEqual([]);
    expect(result.failed).toEqual([{ path: 'PLAN.md', error: 'disk full' }]);
    expect(writeWorkspaceFile).toHaveBeenCalledWith('plan.md', 'saved state', '/rollback');
  });

  it('snapshots hidden nested descendants and removes directories deepest-first', async () => {
    listWorkspaceFiles.mockImplementation(async (path: string, _root: string, includeHidden?: boolean) => {
      expect(includeHidden).toBe(true);
      if (path === '.openllm') {
        return [
          { name: 'cache', path: '/workspace/.openllm/cache', type: 'directory' },
          { name: 'keep.txt', path: '/workspace/.openllm/keep.txt', type: 'file' },
        ];
      }
      if (path === '/workspace/.openllm/cache') {
        return [{ name: '.hidden', path: '/workspace/.openllm/cache/.hidden', type: 'directory' }];
      }
      if (path === '/workspace/.openllm/cache/.hidden') {
        return [{ name: 'state.json', path: '/workspace/.openllm/cache/.hidden/state.json', type: 'file' }];
      }
      return [];
    });
    deleteWorkspacePath.mockResolvedValue(undefined);

    const result = await resetAgentWorkspaceState('/workspace');
    const deleted = deleteWorkspacePath.mock.calls.map(([path]) => path as string);

    expect(result.failed).toEqual([]);
    expect(deleted).toContain('.openllm/cache/.hidden/state.json');
    expect(deleted.indexOf('.openllm/cache/.hidden')).toBeGreaterThan(
      deleted.indexOf('.openllm/cache/.hidden/state.json'),
    );
    expect(deleted.indexOf('.openllm/cache')).toBeGreaterThan(
      deleted.indexOf('.openllm/cache/.hidden'),
    );
    expect(deleted).not.toContain('.openllm');
  });

  it('fails closed when snapshotting a file fails and performs no deletion', async () => {
    readWorkspaceFile.mockImplementation(async (path: string) => {
      if (path === 'plan.md') throw new Error('permission denied');
      return 'saved state';
    });

    const result = await resetAgentWorkspaceState('/snapshot-failure');

    expect(result).toEqual({
      removed: [],
      failed: [{ path: 'plan.md', error: 'permission denied' }],
    });
    expect(deleteWorkspacePath).not.toHaveBeenCalled();
  });

  it('reports rollback failures instead of claiming a clean reset', async () => {
    deleteWorkspacePath.mockImplementation(async (path: string) => {
      if (path === 'PLAN.md') throw new Error('disk full');
    });
    writeWorkspaceFile.mockImplementation(async (path: string) => {
      if (path === 'plan.md') throw new Error('rollback storage unavailable');
    });

    const result = await resetAgentWorkspaceState('/rollback-failure');

    expect(result.failed).toEqual([
      { path: 'PLAN.md', error: 'disk full' },
      { path: 'plan.md', error: 'Rollback failed: rollback storage unavailable' },
    ]);
    expect(result.removed).toEqual([]);
  });

  it('serializes concurrent resets for the same workspace', async () => {
    let firstDeleteFinished = false;
    let secondStarted = false;
    deleteWorkspacePath.mockImplementation(async () => {
      if (!firstDeleteFinished) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        firstDeleteFinished = true;
      } else {
        secondStarted = true;
      }
    });

    const first = resetAgentWorkspaceState('/serialized');
    const second = resetAgentWorkspaceState('/serialized');
    await Promise.all([first, second]);

    expect(secondStarted).toBe(true);
    expect(deleteWorkspacePath.mock.invocationCallOrder[6]).toBeGreaterThan(
      deleteWorkspacePath.mock.invocationCallOrder[0],
    );
  });
});
