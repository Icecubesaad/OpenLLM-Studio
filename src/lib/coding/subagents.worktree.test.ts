import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSessionSubagentCount, runSubagent } from './subagents';

const mocks = vi.hoisted(() => ({
  acquireWorktree: vi.fn(),
  getAgentBrain: vi.fn(),
  codingAgentChat: vi.fn(),
}));

vi.mock('./agentBrain', () => ({
  getAgentBrain: (...args: unknown[]) => mocks.getAgentBrain(...args),
}));

vi.mock('./tauri', () => ({
  codingAgentChat: (...args: unknown[]) => mocks.codingAgentChat(...args),
}));

vi.mock('./toolExecutor', () => ({
  ToolExecutor: vi.fn(function () {
    return {};
  }),
}));

describe('subagent worktree isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.acquireWorktree.mockRejectedValue(new Error('git worktree unavailable'));
    mocks.getAgentBrain.mockReturnValue({ acquireWorktree: mocks.acquireWorktree });
  });

  it('fails the isolated subagent instead of running on the shared workspace', async () => {
    const sessionId = `worktree-failure-${Date.now()}-${Math.random()}`;
    const before = getSessionSubagentCount(sessionId);
    const result = await runSubagent({
      agentName: 'engineer',
      description: 'make an isolated edit',
      workspaceRoot: '/workspace',
      modelName: 'model',
      sessionId,
    });

    expect(result.completed).toBe(false);
    expect(result.result).toContain('refusing to run on the shared workspace');
    expect(result.result).toContain('git worktree unavailable');
    expect(mocks.codingAgentChat).not.toHaveBeenCalled();
    expect(getSessionSubagentCount(sessionId)).toBe(before);
  });
});
