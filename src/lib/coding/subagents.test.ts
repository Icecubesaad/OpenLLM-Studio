import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runSubagent, type SubagentParams } from './subagents';

const codingAgentChat = vi.fn();
const executeToolWithLimits = vi.fn();
const setModelName = vi.fn();

vi.mock('./tauri', () => ({
  codingAgentChat: (...args: unknown[]) => codingAgentChat(...args),
}));

vi.mock('./toolExecutor', () => ({
  ToolExecutor: vi.fn().mockImplementation(() => ({
    setModelName,
    setSessionId: vi.fn(),
    setAbortSignal: vi.fn(),
    setApiKey: vi.fn(),
    executeToolWithLimits: (...args: unknown[]) => executeToolWithLimits(...args),
    runApprovedCommand: vi.fn().mockResolvedValue('approved'),
    trackFileRead: vi.fn(),
  })),
}));

function attemptCompletionCall(summary: string) {
  return {
    content: '',
    tool_calls: [
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'attempt_completion',
          arguments: JSON.stringify({ summary }),
        },
      },
    ],
  };
}

describe('runSubagent model routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns error for unknown agent', async () => {
    const result = await runSubagent({
      agentName: 'unknown-agent',
      description: 'Do something',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });
    expect(result.completed).toBe(false);
    expect(result.result).toContain('Unknown agent');
    expect(codingAgentChat).not.toHaveBeenCalled();
  });

  it('uses parent model when no override is provided', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    await runSubagent({
      agentName: 'explore',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    expect(codingAgentChat).toHaveBeenCalledTimes(1);
    const calledModel = codingAgentChat.mock.calls[0][0];
    expect(calledModel).toBe('parent-model');
  });

  it('uses agent definition model when set', async () => {
    const { AGENT_DEFINITIONS } = await import('./agents');
    AGENT_DEFINITIONS['custom-model-agent'] = {
      name: 'custom-model-agent',
      mode: 'sub',
      displayName: 'Custom',
      description: 'Agent with model override',
      allowedTools: ['read_file'],
      model: 'agent-default-model',
      maxSteps: 5,
    };

    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    await runSubagent({
      agentName: 'custom-model-agent',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    const calledModel = codingAgentChat.mock.calls[0][0];
    expect(calledModel).toBe('agent-default-model');

    delete AGENT_DEFINITIONS['custom-model-agent'];
  });

  it('prefers per-call modelOverride over agent default and parent model', async () => {
    const { AGENT_DEFINITIONS } = await import('./agents');
    AGENT_DEFINITIONS['custom-model-agent'] = {
      name: 'custom-model-agent',
      mode: 'sub',
      displayName: 'Custom',
      description: 'Agent with model override',
      allowedTools: ['read_file'],
      model: 'agent-default-model',
      maxSteps: 5,
    };

    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    await runSubagent({
      agentName: 'custom-model-agent',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      modelOverride: 'explicit-override-model',
    });

    const calledModel = codingAgentChat.mock.calls[0][0];
    expect(calledModel).toBe('explicit-override-model');

    delete AGENT_DEFINITIONS['custom-model-agent'];
  });
});
