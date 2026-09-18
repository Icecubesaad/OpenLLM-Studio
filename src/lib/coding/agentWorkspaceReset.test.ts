import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resetAgentWorkspaceState, AGENT_ROOT_STATE_FILES } from './agentWorkspaceReset';
import * as tauri from './tauri';

vi.mock('./tauri', () => ({
  deleteWorkspacePath: vi.fn(),
  listWorkspaceFiles: vi.fn(),
}));

const deleteWorkspacePath = vi.mocked(tauri.deleteWorkspacePath);
const listWorkspaceFiles = vi.mocked(tauri.listWorkspaceFiles);

describe('resetAgentWorkspaceState', () => {
  beforeEach(() => {
    deleteWorkspacePath.mockReset();
    listWorkspaceFiles.mockReset();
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
    listWorkspaceFiles.mockResolvedValue([
      { name: 'memory.json', path: '.openllm/memory.json', type: 'file' },
    ]);

    const result = await resetAgentWorkspaceState('/ws');
    expect(result.removed).not.toContain('plan.md');
    expect(result.failed).toEqual([{ path: '.openllm/memory.json', error: 'permission denied' }]);
  });
});
