import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resetAgentWorkspaceState, AGENT_ROOT_STATE_FILES, AGENT_STATE_DIR } from './agentWorkspaceReset';
import * as tauri from './tauri';

vi.mock('./tauri', () => ({
  deleteWorkspacePath: vi.fn(),
}));

const deleteWorkspacePath = vi.mocked(tauri.deleteWorkspacePath);

describe('resetAgentWorkspaceState', () => {
  beforeEach(() => {
    deleteWorkspacePath.mockReset();
  });

  it('deletes known plan files and the .openllm directory', async () => {
    deleteWorkspacePath.mockResolvedValue(undefined);
    const result = await resetAgentWorkspaceState('/workspace');

    const paths = deleteWorkspacePath.mock.calls.map((c) => c[0]);
    for (const file of AGENT_ROOT_STATE_FILES) {
      expect(paths).toContain(file);
    }
    expect(paths).toContain(AGENT_STATE_DIR);
    expect(result.removed).toContain(AGENT_STATE_DIR);
    expect(result.failed).toEqual([]);
  });

  it('ignores missing paths and reports real failures', async () => {
    deleteWorkspacePath.mockImplementation(async (path: string) => {
      if (path === 'plan.md') throw new Error('Path does not exist: plan.md');
      if (path === AGENT_STATE_DIR) throw new Error('permission denied');
      return undefined;
    });

    const result = await resetAgentWorkspaceState('/ws');
    expect(result.removed).not.toContain('plan.md');
    expect(result.failed).toEqual([{ path: AGENT_STATE_DIR, error: 'permission denied' }]);
  });
});
