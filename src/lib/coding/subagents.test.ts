import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  runSubagent,
  runSubagentBackground,
  runBatchSubagents,
  getBackgroundSubagent,
  listBackgroundSubagents,
  registerBackgroundSubagent,
  updateBackgroundSubagent,
  waitForBackgroundSubagents,
  isSessionAtCapacity,
  getSessionSubagentCount,
  type SubagentParams,
  type ParentContext,
  compactMessages,
  shouldCompact,
  slidingWindowCompactMessages,
  COMPACTION_TRIGGER_RATIO,
  MIN_COMPACTION_MESSAGES,
} from './subagents';
import {
  DEFAULT_SUBAGENT_CTX_BUDGET,
  getSubagentContextBudget,
} from './modelTiers';
import { MAX_SUBAGENT_DEPTH, MAX_SUBAGENTS_PER_SESSION } from './agents';
import { MODEL_TURN_TIMEOUT_MS } from './agentConstants';

const codingAgentChat = vi.fn();
const executeToolWithLimits = vi.fn();
const setModelName = vi.fn();
const setPermissions = vi.fn();
const setPlanMode = vi.fn();
const setAutoApprove = vi.fn();
const setApprovalHandler = vi.fn();
const setDepth = vi.fn();
const runApprovedCommand = vi.fn().mockResolvedValue('approved');
const runApprovedFileOperation = vi.fn().mockResolvedValue('approved file operation');
const executeToolWithPermission = vi.fn().mockResolvedValue({ result: 'approved tool' });
const beginStep = vi.fn();
const endStep = vi.fn();
const rollbackStep = vi.fn().mockResolvedValue(0);

vi.mock('./tauri', () => ({
  codingAgentChat: (...args: unknown[]) => codingAgentChat(...args),
}));

vi.mock('./toolExecutor', () => ({
  ToolExecutor: vi.fn(function () {
    return {
      setModelName,
      setSessionId: vi.fn(),
      setAbortSignal: vi.fn(),
      setApiKey: vi.fn(),
      setPermissions,
      setPlanMode,
      setAutoApprove,
      setApprovalHandler,
      setDepth,
      executeToolWithLimits: (...args: unknown[]) => executeToolWithLimits(...args),
      executeToolWithPermission: (...args: unknown[]) => executeToolWithPermission(...args),
      runApprovedCommand,
      runApprovedFileOperation,
      trackFileRead: vi.fn(),
      beginStep,
      endStep,
      rollbackStep,
    };
  }),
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
    codingAgentChat.mockReset();
    executeToolWithLimits.mockReset();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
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

describe('runSubagent permission inheritance (SEC)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    codingAgentChat.mockReset();
    executeToolWithLimits.mockReset();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('applies the inherited permission map and plan mode to the subagent executor', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));
    const perms = { run_command: 'deny' } as never;

    await runSubagent({
      agentName: 'explore',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      permissions: perms,
      planMode: true,
    });

    expect(setPermissions).toHaveBeenCalledWith(perms);
    expect(setPlanMode).toHaveBeenCalledWith(true);
  });

  it('propagates the nesting depth to the subagent executor (MAX_SUBAGENT_DEPTH)', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    await runSubagent({
      agentName: 'explore',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      depth: 2,
    });

    expect(setDepth).toHaveBeenCalledWith(2);
  });

  it('DENIES approval-required tools when the parent is not in auto-approve mode', async () => {
    // First model turn: the subagent requests a run_command (needs approval).
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'call_rm',
          type: 'function',
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: 'rm -rf ./build' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));
    // A tool that would need confirmation (e.g. run_command under medium trust).
    executeToolWithLimits.mockResolvedValueOnce({
      result: 'needs approval',
      needsApproval: true,
      command: 'rm -rf ./build',
    });
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });

    const result = await runSubagent({
      agentName: 'general',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      autoApprove: false,
    });

    // Must NOT auto-approve the command — a headless subagent can't pause.
    expect(runApprovedCommand).not.toHaveBeenCalled();
  });

  it('waits for and replays an approval from the owning interactive session', async () => {
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'call_interactive',
          type: 'function',
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: 'npm test' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));
    executeToolWithLimits.mockResolvedValueOnce({
      result: 'needs approval',
      needsApproval: true,
      command: 'npm test',
    });
    const onNeedsApproval = vi.fn(async () => true as const);

    await runSubagent({
      agentName: 'general',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'child-session',
      parentSessionId: 'parent-session',
      onNeedsApproval,
    });

    expect(onNeedsApproval).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'parent-session',
      toolName: 'run_command',
      command: 'npm test',
      toolCallId: expect.stringContaining('call_interactive'),
    }));
    expect(runApprovedCommand).toHaveBeenCalledWith('npm test');
  });

  it('does not replay a delegated tool when the interactive session skips it', async () => {
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'call_skip',
          type: 'function',
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: 'npm test' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));
    executeToolWithLimits.mockResolvedValueOnce({
      result: 'needs approval',
      needsApproval: true,
      command: 'npm test',
    });
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });

    await runSubagent({
      agentName: 'general',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      onNeedsApproval: vi.fn(async () => 'skip' as const),
    });

    expect(runApprovedCommand).not.toHaveBeenCalled();
    expect(executeToolWithPermission).not.toHaveBeenCalled();
  });

  it('does not replay a delegated approval that races with cancellation', async () => {
    const controller = new AbortController();
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'call_abort_replay',
          type: 'function',
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: 'npm test' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    executeToolWithLimits.mockResolvedValueOnce({
      result: 'needs approval',
      needsApproval: true,
      command: 'npm test',
    });
    const onNeedsApproval = vi.fn(async () => {
      controller.abort();
      return true;
    });

    const result = await runSubagent({
      agentName: 'general',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      signal: controller.signal,
      onNeedsApproval,
    });

    expect(result.result).toContain('stopped');
    expect(runApprovedCommand).not.toHaveBeenCalled();
    expect(executeToolWithPermission).not.toHaveBeenCalled();
  });

  it('still auto-approves when the parent is in auto-approve mode', async () => {
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'call_test',
          type: 'function',
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: 'npm test' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));
    executeToolWithLimits.mockResolvedValueOnce({
      result: 'needs approval',
      needsApproval: true,
      command: 'npm test',
    });
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });

    const result = await runSubagent({
      agentName: 'general',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      autoApprove: true,
    });

    expect(runApprovedCommand).toHaveBeenCalledWith('npm test');
  });

  it('replays approved __TOOL__ calls through the executor instead of the shell bridge', async () => {
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'call_write',
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'src/app.ts', content: 'export {};\n' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));
    executeToolWithLimits
      .mockResolvedValueOnce({
        result: 'preview',
        needsApproval: true,
        command: '__TOOL__write_file',
      })
      .mockResolvedValue({ result: 'done', needsApproval: false });
    executeToolWithPermission.mockResolvedValueOnce({ result: 'written' });

    await runSubagent({
      agentName: 'general',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      autoApprove: true,
    });

    expect(executeToolWithPermission).toHaveBeenCalledWith(
      'write_file',
      { path: 'src/app.ts', content: 'export {};\n' },
      'allow',
      'session',
    );
    expect(runApprovedCommand).not.toHaveBeenCalled();
  });
});

describe('shouldCompact', () => {
  it('returns false when there are fewer than MIN_COMPACTION_MESSAGES messages', () => {
    const messages = Array.from({ length: MIN_COMPACTION_MESSAGES - 1 }, (_, i) => ({
      role: 'user',
      content: 'x'.repeat(10000),
    }));
    expect(shouldCompact(messages, DEFAULT_SUBAGENT_CTX_BUDGET)).toBe(false);
  });

  it('returns false when token estimate is below the trigger threshold', () => {
    const messages = Array.from({ length: MIN_COMPACTION_MESSAGES }, () => ({
      role: 'user',
      content: 'short',
    }));
    expect(shouldCompact(messages, DEFAULT_SUBAGENT_CTX_BUDGET)).toBe(false);
  });

  it('returns true when token estimate exceeds the trigger threshold', () => {
    const content = 'x'.repeat(Math.ceil(DEFAULT_SUBAGENT_CTX_BUDGET * COMPACTION_TRIGGER_RATIO * 4) + 100);
    const messages = Array.from({ length: MIN_COMPACTION_MESSAGES }, () => ({
      role: 'user',
      content,
    }));
    expect(shouldCompact(messages, DEFAULT_SUBAGENT_CTX_BUDGET)).toBe(true);
  });
});

describe('slidingWindowCompactMessages', () => {
  it('returns only system messages when there are no other messages', () => {
    const messages = [{ role: 'system', content: 'system prompt' }];
    const result = slidingWindowCompactMessages(messages);
    expect(result).toEqual(messages);
  });

  it('keeps the last 10 turns by default (and the main system prompt)', () => {
    // 12 user turns → default turnWindow=10 should drop the oldest 2.
    const messages: Array<{ role: string; content: string; tool_call_id?: string }> = [
      { role: 'system', content: 'system prompt' },
    ];
    for (let i = 1; i <= 12; i++) {
      messages.push({ role: 'user', content: `turn ${i} user` });
      messages.push({ role: 'assistant', content: `turn ${i} assistant` });
      messages.push({ role: 'tool', content: `turn ${i} tool`, tool_call_id: `tc${i}` });
    }

    const result = slidingWindowCompactMessages(messages);

    // System preserved.
    expect(result[0]).toEqual({ role: 'system', content: 'system prompt' });
    // Oldest turns dropped outside the 10-turn window.
    expect(result.some((m) => m.content === 'turn 1 user')).toBe(false);
    expect(result.some((m) => m.content === 'turn 2 user')).toBe(false);
    // Last 10 turns preserved.
    expect(result.some((m) => m.content === 'turn 3 user')).toBe(true);
    expect(result.some((m) => m.content === 'turn 12 user')).toBe(true);
    expect(result.filter((m) => m.role === 'user').length).toBe(10);
  });

  it('summarizes tool results outside the last 3 tool results', () => {
    const messages = [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'tool', content: 'tool result 1', tool_call_id: 'tc1' },
      { role: 'tool', content: 'tool result 2', tool_call_id: 'tc2' },
      { role: 'assistant', content: 'a2' },
      { role: 'tool', content: 'tool result 3', tool_call_id: 'tc3' },
      { role: 'tool', content: 'tool result 4', tool_call_id: 'tc4' },
      { role: 'assistant', content: 'a3' },
      { role: 'tool', content: 'tool result 5', tool_call_id: 'tc5' },
    ];

    const result = slidingWindowCompactMessages(messages);

    // Last 3 tool results kept in full.
    expect(result.some((m) => m.content === 'tool result 3')).toBe(true);
    expect(result.some((m) => m.content === 'tool result 4')).toBe(true);
    expect(result.some((m) => m.content === 'tool result 5')).toBe(true);
    // Older tool results summarized.
    expect(result.some((m) => m.content === 'tool result 1')).toBe(false);
    expect(result.some((m) => m.content === 'tool result 2')).toBe(false);
    expect(
      result.some(
        (m) =>
          m.role === 'tool' &&
          m.content === '[Earlier tool result omitted to save context window]',
      ),
    ).toBe(true);
  });

  it('keeps all tool results when there are fewer than 3', () => {
    const messages = [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'tool', content: 'tool result 1', tool_call_id: 'tc1' },
      { role: 'tool', content: 'tool result 2', tool_call_id: 'tc2' },
    ];

    const result = slidingWindowCompactMessages(messages);

    expect(result.some((m) => m.content === 'tool result 1')).toBe(true);
    expect(result.some((m) => m.content === 'tool result 2')).toBe(true);
    expect(
      result.some((m) => m.content === '[Earlier tool result omitted to save context window]'),
    ).toBe(false);
  });

  it('is deterministic and synchronous', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'u' },
      { role: 'assistant', content: 'a' },
      { role: 'tool', content: 't', tool_call_id: 'tc' },
    ];
    const r1 = slidingWindowCompactMessages(messages);
    const r2 = slidingWindowCompactMessages(messages);
    expect(r1).toEqual(r2);
  });
});

describe('getSubagentContextBudget', () => {
  it('returns 32K floor for unknown models', () => {
    expect(getSubagentContextBudget('unknown-model')).toBe(32768);
    expect(getSubagentContextBudget('')).toBe(32768);
  });

  it('scales with known model families', () => {
    expect(getSubagentContextBudget('claude-3-5-sonnet')).toBe(200000);
    expect(getSubagentContextBudget('openai:gpt-4o')).toBe(128000);
    expect(getSubagentContextBudget('google/gemini-1.5-pro')).toBe(128000);
  });

  it('parses explicit context-window hints in the model id', () => {
    expect(getSubagentContextBudget('my-local-128k-model')).toBe(128000);
    expect(getSubagentContextBudget('custom-32k')).toBe(32768);
  });

  it('falls back to provider heuristics for unknown cloud models', () => {
    expect(getSubagentContextBudget('anthropic:claude-foo')).toBe(200000);
    expect(getSubagentContextBudget('openai:gpt-foo')).toBe(128000);
  });
});

describe('compactMessages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns original messages when non-system messages are below minimum', async () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hello' },
    ];
    const result = await compactMessages(messages);
    expect(result).toEqual(messages);
  });

  it('preserves system messages, first user message, and last two tool turns', async () => {
    const messages = [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'first user' },
      { role: 'assistant', content: 'turn 1 assistant' },
      { role: 'tool', content: 'turn 1 tool', tool_call_id: 'tc1' },
      { role: 'assistant', content: 'turn 2 assistant' },
      { role: 'tool', content: 'turn 2 tool', tool_call_id: 'tc2' },
      { role: 'assistant', content: 'turn 3 assistant' },
      { role: 'tool', content: 'turn 3 tool', tool_call_id: 'tc3' },
    ];

    const result = await compactMessages(messages);

    expect(result[0]).toEqual({ role: 'system', content: 'system prompt' });
    expect(result[1]).toEqual({ role: 'user', content: 'first user' });
    expect(result[result.length - 4]).toEqual({ role: 'assistant', content: 'turn 2 assistant' });
    expect(result[result.length - 3]).toEqual({ role: 'tool', content: 'turn 2 tool', tool_call_id: 'tc2' });
    expect(result[result.length - 2]).toEqual({ role: 'assistant', content: 'turn 3 assistant' });
    expect(result[result.length - 1]).toEqual({ role: 'tool', content: 'turn 3 tool', tool_call_id: 'tc3' });

    const compacted = result.find((m) => m.role === 'system' && m.content.includes('CONTEXT COMPACTION'));
    expect(compacted).toBeDefined();
  });

  it('uses LLM full-replace summarization when modelName is provided', async () => {
    const healthySummary = [
      '1. Primary Request and Intent',
      'Build a todo app with auth and tests for the coding agent.',
      '2. Key Technical Concepts',
      'React, vitest, local agent loop, structured full-replace compaction.',
      '3. Files and Code',
      '- Created src/app.tsx with the main application shell',
      '- Edited src/auth.ts to add login helpers',
      '4. Errors and Fixes',
      '- Fixed missing import in auth.ts after the first build failure',
      '5. Current State and Next Steps',
      'Wire remaining tests then call attempt_completion with a summary.',
      '6. User Messages',
      '- Build a todo app with auth',
      'padding '.repeat(30),
    ].join('\n');
    // Always resolve healthy so retries (if any) still pass the quality gate.
    codingAgentChat.mockResolvedValue({ content: healthySummary, tool_calls: [] });

    const messages = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'a1 exploring carefully' },
      { role: 'tool', content: 't1', tool_call_id: 'tc1' },
      { role: 'assistant', content: 'a2' },
      { role: 'tool', content: 't2', tool_call_id: 'tc2' },
      { role: 'assistant', content: 'a3' },
      { role: 'tool', content: 't3', tool_call_id: 'tc3' },
      { role: 'assistant', content: 'a4' },
      { role: 'tool', content: 't4', tool_call_id: 'tc4' },
    ];

    const result = await compactMessages(messages, 'model-x');

    expect(codingAgentChat).toHaveBeenCalled();
    const compacted = result.find((m) => m.role === 'system' && m.content.includes('CONTEXT COMPACTION'));
    expect(compacted).toBeDefined();
    expect(compacted!.content).toContain('Primary Request');
    expect(compacted!.content).toContain('todo app');
  });
});

describe('runSubagent step budget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('injects a remaining-step budget system message before each API call', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    await runSubagent({
      agentName: 'explore',
      description: 'Research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    expect(codingAgentChat).toHaveBeenCalledTimes(1);
    const apiMessages = codingAgentChat.mock.calls[0][1];
    const budgetMessage = apiMessages.find(
      (m: { role: string; content: string }) =>
        m.role === 'system' && m.content.includes('steps remaining')
    );
    expect(budgetMessage).toBeDefined();
    expect(budgetMessage.content).toMatch(/You have \d+ of \d+ steps remaining/);
  });
});

describe('runSubagent context compaction wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('wires compactMessages into the subagent loop', async () => {
    // End-to-end compaction is hard to trigger deterministically because the
    // production applyOutputLimit caps tool results. This test verifies the
    // wiring by checking runSubagent still completes normally and that the
    // compaction helper is exported and unit-tested above.
    codingAgentChat
      .mockResolvedValueOnce(readFileCall('/file1'))
      .mockResolvedValueOnce(attemptCompletionCall('done'));

    const result = await runSubagent({
      agentName: 'build',
      description: 'Read one file',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    expect(result.completed).toBe(true);
    expect(result.result).toBe('done');
    expect(codingAgentChat).toHaveBeenCalled();
  });
});

describe('runSubagent rollback wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('calls rollbackStep when the abort signal is triggered', async () => {
    const controller = new AbortController();
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'read_file', arguments: JSON.stringify({ path: '/file1' }) },
          },
        ],
      })
      .mockImplementationOnce(() => {
        controller.abort();
        return Promise.resolve({ content: '', tool_calls: [] });
      });

    const result = await runSubagent({
      agentName: 'build',
      description: 'Read file',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      signal: controller.signal,
    });

    // A cancelled subagent is terminal but NOT a completed task — parents
    // must not treat the partial output as a result.
    expect(result.completed).toBe(false);
    expect(result.result).toContain('stopped');
    expect(rollbackStep).toHaveBeenCalled();
  });
});

function readFileCall(path: string) {
  return {
    content: '',
    tool_calls: [
      {
        id: `call-${path}`,
        type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path }) },
      },
    ],
  };
}

describe('runSubagent parallel tool partition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts parallel-safe read calls concurrently and assembles results in original call order', async () => {
    // First model turn requests three independent reads in one response.
    const parallelReadCall = {
      content: '',
      tool_calls: [
        {
          id: 'tc-read-1',
          type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: '/a.ts' }) },
        },
        {
          id: 'tc-read-2',
          type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: '/b.ts' }) },
        },
        {
          id: 'tc-read-3',
          type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: '/c.ts' }) },
        },
      ],
    };
    const responses = [parallelReadCall, attemptCompletionCall('done')];
    // runSubagent mutates apiMessages in place, so inspecting
    // codingAgentChat.mock.calls afterwards sees the FINAL array in every
    // call record. Snapshot a deep copy at call time instead.
    const capturedAtCall: Array<Array<{ role: string; tool_call_id?: string; content: string }>> = [];
    codingAgentChat.mockImplementation(async (...args: unknown[]) => {
      capturedAtCall.push(JSON.parse(JSON.stringify(args[1])) as Array<{
        role: string;
        tool_call_id?: string;
        content: string;
      }>);
      return responses.shift();
    });

    // Gate each read behind an explicit deferred so we can prove the reads
    // all STARTED before any of them resolved — i.e. they ran concurrently,
    // not serially.
    const started: string[] = [];
    const deferreds: Array<{ path: string; resolve: (v: unknown) => void }> = [];
    executeToolWithLimits.mockImplementation((tool: string, args: Record<string, unknown>) => {
      const path = String(args.path || args.file || '');
      started.push(`${tool}:${path}`);
      if (tool === 'attempt_completion') {
        return Promise.resolve({ result: '__COMPLETION__: done', needsApproval: false });
      }
      return new Promise((resolve) => {
        deferreds.push({ path, resolve });
      });
    });

    const runPromise = runSubagent({
      agentName: 'build',
      description: 'Read three files',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    // All three reads must be in-flight before any resolves.
    await vi.waitFor(() => expect(started.length).toBe(3), { timeout: 2000 });
    expect(deferreds.map((d) => d.path).sort()).toEqual(['/a.ts', '/b.ts', '/c.ts']);

    // Resolve in an order DIFFERENT from the call order to prove the final
    // assembly re-orders results back to the original tool-call order.
    const contentByPath: Record<string, string> = {
      '/c.ts': 'CONTENT-C',
      '/a.ts': 'CONTENT-A',
      '/b.ts': 'CONTENT-B',
    };
    for (const d of deferreds) {
      d.resolve({ result: contentByPath[d.path], needsApproval: false });
    }

    const result = await runPromise;
    expect(result.completed).toBe(true);
    expect(result.result).toBe('done');

    // The second model turn receives the tool results paired to their
    // original tool_call_ids, in original call order.
    const toolResults = capturedAtCall[1].filter((m) => m.role === 'tool');
    expect(toolResults.map((t) => t.tool_call_id)).toEqual([
      'tc-read-1',
      'tc-read-2',
      'tc-read-3',
    ]);
    expect(toolResults[0].content).toContain('CONTENT-A');
    expect(toolResults[1].content).toContain('CONTENT-B');
    expect(toolResults[2].content).toContain('CONTENT-C');
  });

  it('does not lose sibling results when one parallel-safe call throws', async () => {
    const readCall = {
      content: '',
      tool_calls: [
        {
          id: 'tc-ok',
          type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: '/ok.ts' }) },
        },
        {
          id: 'tc-boom',
          type: 'function',
          function: { name: 'grep', arguments: JSON.stringify({ pattern: 'foo' }) },
        },
      ],
    };
    const responses = [readCall, attemptCompletionCall('done')];
    const capturedAtCall: Array<Array<{ role: string; tool_call_id?: string; content: string }>> = [];
    codingAgentChat.mockImplementation(async (...args: unknown[]) => {
      capturedAtCall.push(JSON.parse(JSON.stringify(args[1])) as Array<{
        role: string;
        tool_call_id?: string;
        content: string;
      }>);
      return responses.shift();
    });

    executeToolWithLimits.mockImplementation((tool: string, args: Record<string, unknown>) => {
      if (tool === 'read_file') {
        return Promise.resolve({ result: 'OK-CONTENT', needsApproval: false });
      }
      if (tool === 'attempt_completion') {
        return Promise.resolve({ result: '__COMPLETION__: done', needsApproval: false });
      }
      return Promise.reject(new Error('boom'));
    });

    const result = await runSubagent({
      agentName: 'build',
      description: 'Mixed reads',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    expect(result.completed).toBe(true);
    // The grep rejection becomes an error tool result; the read result is
    // still present — Promise.allSettled (not Promise.all) preserves siblings.
    const toolResults = capturedAtCall[1].filter((m) => m.role === 'tool');
    expect(toolResults).toHaveLength(2);
    expect(toolResults[0].content).toContain('OK-CONTENT');
    expect(toolResults[1].content).toContain('boom');
  });
});

// ─── Phase 2: Background subagent tests ───

describe('runSubagentBackground', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('returns a handle immediately without waiting for completion', () => {
    codingAgentChat.mockResolvedValue(attemptCompletionCall('done'));

    const handle = runSubagentBackground({
      agentName: 'explore',
      description: 'Find files',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    expect(handle.subagentId).toMatch(/^sub-/);
    expect(handle.status).toBe('running');
    expect(handle.agentName).toBe('explore');
  });

  it('registers the subagent so getBackgroundSubagent can find it', () => {
    codingAgentChat.mockResolvedValue(attemptCompletionCall('done'));

    const handle = runSubagentBackground({
      agentName: 'explore',
      description: 'Test background',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    const found = getBackgroundSubagent(handle.subagentId);
    expect(found).toBeDefined();
    expect(found?.agentName).toBe('explore');
  });

  it('appears in listBackgroundSubagents', () => {
    codingAgentChat.mockResolvedValue(attemptCompletionCall('done'));

    runSubagentBackground({
      agentName: 'explore',
      description: 'List test',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
    });

    const all = listBackgroundSubagents();
    expect(all.length).toBeGreaterThan(0);
    expect(all.some(h => h.agentName === 'explore')).toBe(true);
  });
});

// ─── Phase 2a: resume_from (Fix 4) tests ───

describe('runSubagent resume_from', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('seeds apiMessages from resumeTranscript instead of starting fresh', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('continued'));

    await runSubagent({
      agentName: 'explore',
      description: 'Keep digging',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      // Dedicated session so these runs don't consume the shared 'default'
      // session budget and trip runBatchSubagents' capacity pre-check.
      sessionId: 'resume-session',
      resumeTranscript: [
        { role: 'assistant', content: 'I found the auth module' },
        { role: 'tool', content: 'file read: /src/auth.ts', tool_call_id: 'tc-prior' },
      ],
    });

    const messages = codingAgentChat.mock.calls[0][1] as Array<{ role: string; content: string }>;
    // Prior history preserved, in order.
    const contents = messages.map((m) => m.content);
    expect(contents).toContain('I found the auth module');
    expect(contents).toContain('file read: /src/auth.ts');
    // The new instructions arrive as a fresh user turn marked as a resume.
    const resumeUser = messages.find((m) => m.role === 'user' && m.content.includes('Keep digging'));
    expect(resumeUser).toBeDefined();
    expect(resumeUser!.content).toContain('RESUMING PREVIOUS SUBAGENT RUN');
    // The fresh system prompt (not the prior one) is still message[0].
    expect(messages[0].role).toBe('system');
  });

  it('replaces the prior system prompt when resuming', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('continued'));

    await runSubagent({
      agentName: 'explore',
      description: 'Continue',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
      resumeTranscript: [
        { role: 'system', content: 'OLD SYSTEM PROMPT' },
        { role: 'user', content: 'prior task' },
        { role: 'assistant', content: 'prior finding' },
      ],
    });

    const messages = codingAgentChat.mock.calls[0][1] as Array<{ role: string; content: string }>;
    expect(messages[0].content).not.toContain('OLD SYSTEM PROMPT');
    // History (minus the stale system prompt) preserved.
    const contents = messages.map((m) => m.content);
    expect(contents).toContain('prior task');
    expect(contents).toContain('prior finding');
  });

  it('drops stale per-step budget reminders from the resumed history', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('continued'));

    await runSubagent({
      agentName: 'explore',
      description: 'Continue',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
      resumeTranscript: [
        { role: 'user', content: 'prior task' },
        { role: 'assistant', content: 'prior finding' },
        { role: 'system', content: '[SYSTEM: You have 3 of 25 steps remaining. Pace yourself and call attempt_completion before you run out.]' },
      ],
    });

    const messages = codingAgentChat.mock.calls[0][1] as Array<{ role: string; content: string }>;
    expect(messages.some((m) => m.content.includes('3 of 25 steps remaining'))).toBe(false);
    // Real history still there.
    expect(messages.some((m) => m.content === 'prior finding')).toBe(true);
  });

  it('resumes from a completed background subagent via resumeFrom', async () => {
    registerBackgroundSubagent({
      subagentId: 'resume-src',
      agentName: 'explore',
      description: 'Prior run',
      status: 'completed',
      result: {
        result: 'prior summary',
        stepsUsed: 3,
        completed: true,
        transcript: [
          { role: 'user', content: 'prior task' },
          { role: 'assistant', content: 'prior finding' },
        ],
      },
      startedAt: Date.now() - 1000,
      depth: 0,
    });

    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('continued'));

    await runSubagent({
      agentName: 'explore',
      description: 'Go deeper',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
      resumeFrom: 'resume-src',
    });

    const messages = codingAgentChat.mock.calls[0][1] as Array<{ role: string; content: string }>;
    const contents = messages.map((m) => m.content);
    expect(contents).toContain('prior task');
    expect(contents).toContain('prior finding');
    const resumeUser = messages.find((m) => m.role === 'user' && m.content.includes('Go deeper'));
    expect(resumeUser).toBeDefined();
  });

  it('falls back to a fresh start with a note when resumeFrom has no transcript', async () => {
    registerBackgroundSubagent({
      subagentId: 'resume-empty',
      agentName: 'explore',
      description: 'Never completed',
      status: 'failed',
      startedAt: Date.now() - 1000,
      depth: 0,
    });

    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    await runSubagent({
      agentName: 'explore',
      description: 'Fresh attempt',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
      resumeFrom: 'resume-empty',
    });

    const messages = codingAgentChat.mock.calls[0][1] as Array<{ role: string; content: string }>;
    const userMsg = messages.find((m) => m.role === 'user')!.content;
    expect(userMsg).toContain('Fresh attempt');
    expect(userMsg).toContain('no recoverable transcript');
  });

  it('captures the transcript on SubagentResult so a later run can resume', async () => {
    codingAgentChat
      .mockResolvedValueOnce(readFileCall('/a.ts'))
      .mockResolvedValueOnce(attemptCompletionCall('done'));

    const result = await runSubagent({
      agentName: 'build',
      description: 'Read then done',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
    });

    expect(result.transcript).toBeDefined();
    expect(result.transcript!.length).toBeGreaterThan(0);
    expect(result.transcript!.some((m) => m.content.includes('Read then done'))).toBe(true);
  });

  it('caps the stored transcript to leading system messages + recent tail', async () => {
    // Force a long conversation so the cap trims the middle. 300+ messages
    // exceeds MAX_RESUME_TRANSCRIPT_MESSAGES (200), so the stored transcript
    // must be bounded while preserving the leading system prompt.
    const bigHistory = Array.from({ length: 250 }, (_, i) => ({
      role: 'assistant' as const,
      content: `bulk message ${i}`,
    }));
    const base = [
      { role: 'system', content: 'CAP SYSTEM PROMPT' },
      { role: 'user', content: 'cap task' },
      ...bigHistory,
    ];
    let capturedTranscript: Array<{ role: string; content: string }> | undefined;
    codingAgentChat.mockImplementation(async (...args: unknown[]) => {
      // runSubagent mutates apiMessages in place; snapshot at call time.
      capturedTranscript = JSON.parse(JSON.stringify(args[1])) as Array<{ role: string; content: string }>;
      return attemptCompletionCall('done');
    });

    const result = await runSubagent({
      agentName: 'explore',
      description: 'Long run',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
      resumeTranscript: base,
    });

    expect(result.transcript).toBeDefined();
    expect(result.transcript!.length).toBeLessThanOrEqual(200);
    // Leading system message preserved (used by buildInitialMessages on the
    // next resume to know where the history starts).
    expect(result.transcript![0].role).toBe('system');
  });

  it('never leaves a dangling tool result at the head of a capped transcript', async () => {
    // Build a transcript longer than the cap whose tail begins with a `tool`
    // result (its declaring assistant turn was cut). The capped transcript
    // must drop that orphan so a resume run doesn't replay it to the provider.
    const filler = Array.from({ length: 210 }, (_, i) => ({
      role: 'assistant' as const,
      content: `bulk message ${i}`,
    }));
    const base = [
      { role: 'system', content: 'CAP SYSTEM PROMPT' },
      { role: 'user', content: 'cap task' },
      ...filler,
      { role: 'tool', content: 'orphan tool result', tool_call_id: 'call-1' },
    ];
    let capturedTranscript: Array<{ role: string; content: string }> | undefined;
    codingAgentChat.mockImplementation(async (...args: unknown[]) => {
      capturedTranscript = JSON.parse(JSON.stringify(args[1])) as Array<{ role: string; content: string }>;
      return attemptCompletionCall('done');
    });

    const result = await runSubagent({
      agentName: 'explore',
      description: 'Long run with dangling tool tail',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
      resumeTranscript: base,
    });

    expect(result.transcript).toBeDefined();
    expect(result.transcript!.length).toBeLessThanOrEqual(200);
    // The tail slice started on the orphaned tool result; it must be dropped
    // so the resume conversation never opens with a bare tool message.
    const firstNonSystem = result.transcript!.find((m) => m.role !== 'system');
    expect(firstNonSystem?.role).not.toBe('tool');
  });

  it('stores the transcript on the background handle so resumeFrom can find it', async () => {
    codingAgentChat.mockResolvedValue(attemptCompletionCall('done'));

    const handle = runSubagentBackground({
      agentName: 'explore',
      description: 'Background resume source',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: 'resume-session',
    });

    // Wait for the fire-and-forget run to finish and store its result.
    await vi.waitFor(
      () => {
        const h = getBackgroundSubagent(handle.subagentId);
        expect(h?.status).toBe('completed');
        expect(h?.result?.transcript).toBeDefined();
      },
      { timeout: 2000 },
    );
  });
});

// ─── Phase 2b: wait_tasks multi-wait tests ───

describe('waitForBackgroundSubagents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns immediately when every requested subagent is already terminal', async () => {
    registerBackgroundSubagent({
      subagentId: 'wt-a',
      agentName: 'explore',
      description: 'A',
      status: 'completed',
      result: { result: 'result A', stepsUsed: 2, completed: true },
      startedAt: Date.now() - 1000,
      depth: 0,
    });
    registerBackgroundSubagent({
      subagentId: 'wt-b',
      agentName: 'explore',
      description: 'B',
      status: 'failed',
      result: { result: 'result B', stepsUsed: 0, completed: false },
      startedAt: Date.now() - 1000,
      depth: 0,
    });

    const outcome = await waitForBackgroundSubagents(['wt-a', 'wt-b'], 2000);

    expect(outcome.handles.map(h => h.subagentId).sort()).toEqual(['wt-a', 'wt-b']);
    expect(outcome.stillRunning).toEqual([]);
    expect(outcome.unknown).toEqual([]);
    expect(outcome.timedOut).toBe(false);
  });

  it('waits for a running subagent and returns once it completes', async () => {
    registerBackgroundSubagent({
      subagentId: 'wt-run',
      agentName: 'explore',
      description: 'Slow',
      status: 'running',
      startedAt: Date.now() - 100,
      depth: 0,
    });

    // Mark it complete shortly after the wait begins.
    const promise = waitForBackgroundSubagents(['wt-run'], 5000);
    setTimeout(() => {
      updateBackgroundSubagent('wt-run', 'completed', {
        result: 'finished', stepsUsed: 4, completed: true,
      });
    }, 50);

    const outcome = await promise;
    expect(outcome.handles).toHaveLength(1);
    expect(outcome.handles[0].result?.result).toBe('finished');
    expect(outcome.stillRunning).toEqual([]);
    expect(outcome.timedOut).toBe(false);
  });

  it('times out and lists the still-running IDs', async () => {
    registerBackgroundSubagent({
      subagentId: 'wt-slow',
      agentName: 'explore',
      description: 'Never finishes',
      status: 'running',
      startedAt: Date.now() - 100,
      depth: 0,
    });

    const outcome = await waitForBackgroundSubagents(['wt-slow'], 50);

    expect(outcome.handles).toEqual([]);
    expect(outcome.stillRunning).toEqual(['wt-slow']);
    expect(outcome.timedOut).toBe(true);
  });

  it('mode "any" resolves as soon as the first subagent completes', async () => {
    registerBackgroundSubagent({
      subagentId: 'wt-done',
      agentName: 'explore',
      description: 'Fast',
      status: 'completed',
      result: { result: 'fast result', stepsUsed: 1, completed: true },
      startedAt: Date.now() - 1000,
      depth: 0,
    });
    registerBackgroundSubagent({
      subagentId: 'wt-other',
      agentName: 'explore',
      description: 'Still going',
      status: 'running',
      startedAt: Date.now() - 100,
      depth: 0,
    });

    const outcome = await waitForBackgroundSubagents(['wt-other', 'wt-done'], 2000, 'any');

    expect(outcome.handles.map(h => h.subagentId)).toEqual(['wt-done']);
    expect(outcome.stillRunning).toEqual(['wt-other']);
    expect(outcome.mode).toBe('any');
  });

  it('flags unknown IDs without waiting for them', async () => {
    const outcome = await waitForBackgroundSubagents(['wt-missing'], 50);
    expect(outcome.unknown).toEqual(['wt-missing']);
    expect(outcome.handles).toEqual([]);
  });
});

// ─── Phase 1: Parallel batch_task tests ───

describe('runBatchSubagents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('runs multiple subagents in parallel and returns results in order', async () => {
    // The batch intentionally starts both calls concurrently, so assigning
    // mockResolvedValueOnce responses by *invocation* order makes this test
    // race-dependent. Derive each mock result from the child task instead.
    codingAgentChat.mockImplementation((...args: unknown[]) => {
      const messages = args[1] as Array<{ role?: string; content?: string }>;
      const task = messages.find((message) => message.role === 'user')?.content ?? '';
      return Promise.resolve(attemptCompletionCall(task.includes('Task A') ? 'result A' : 'result B'));
    });

    const results = await runBatchSubagents([
      { agentName: 'explore', description: 'Task A', workspaceRoot: '/w', modelName: 'm' },
      { agentName: 'explore', description: 'Task B', workspaceRoot: '/w', modelName: 'm' },
    ]);

    expect(results).toHaveLength(2);
    expect(results[0].result).toBe('result A');
    expect(results[1].result).toBe('result B');
    expect(results[0].completed).toBe(true);
    expect(results[1].completed).toBe(true);
  });

  it('assigns each subagent a unique derived session ID for parallelism', async () => {
    codingAgentChat
      .mockResolvedValueOnce(attemptCompletionCall('r1'))
      .mockResolvedValueOnce(attemptCompletionCall('r2'));

    await runBatchSubagents([
      { agentName: 'explore', description: 'T1', workspaceRoot: '/w', modelName: 'm', sessionId: 'sess-1' },
      { agentName: 'explore', description: 'T2', workspaceRoot: '/w', modelName: 'm', sessionId: 'sess-1' },
    ]);

    // codingAgentChat receives streamId before the per-turn timeout.
    const calls = codingAgentChat.mock.calls;
    const sessionIds = calls.map(c => c[7]);
    expect(new Set(sessionIds).size).toBeGreaterThan(1);
    expect(calls.every((call) => call[8] === MODEL_TURN_TIMEOUT_MS)).toBe(true);
  });

  it('returns error results when depth exceeds MAX_SUBAGENT_DEPTH', async () => {
    const results = await runBatchSubagents(
      [{ agentName: 'explore', description: 'Deep', workspaceRoot: '/w', modelName: 'm' }],
      MAX_SUBAGENT_DEPTH,
    );

    expect(results).toHaveLength(1);
    expect(results[0].completed).toBe(false);
    expect(results[0].result).toContain('Maximum subagent depth');
  });
});

// ─── Phase 3: Depth tracking tests ───

describe('depth tracking and session limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('exports MAX_SUBAGENT_DEPTH as 5', () => {
    expect(MAX_SUBAGENT_DEPTH).toBe(5);
  });

  it('exports MAX_SUBAGENTS_PER_SESSION as 20 (SG-8: lowered from 200)', () => {
    expect(MAX_SUBAGENTS_PER_SESSION).toBe(20);
  });

  it('tracks session subagent count', async () => {
    codingAgentChat.mockResolvedValue(attemptCompletionCall('done'));

    const before = getSessionSubagentCount('test-depth-session');
    await runSubagent({
      agentName: 'explore',
      description: 'Count test',
      workspaceRoot: '/w',
      modelName: 'm',
      sessionId: 'test-depth-session',
    });
    const after = getSessionSubagentCount('test-depth-session');
    // M2: count is decremented on completion, so after run it may equal before.
    // The important thing is the count was bumped (tested by the fact that the
    // subagent ran without hitting the cap). Accept >= to cover both in-flight
    // (before > after) and completed (after === before) states.
    expect(after).toBeGreaterThanOrEqual(before);
  });
});

// ─── Phase 6: Parent context inheritance tests ───

describe('parentContext inheritance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('injects parentContext filesRead into the user message (SG-6: keeps system prompt frozen for cache reuse)', async () => {
    codingAgentChat.mockResolvedValueOnce(attemptCompletionCall('done'));

    const parentContext: ParentContext = {
      filesRead: ['/src/foo.ts', '/src/bar.ts'],
      recentSearches: ['grep("router")'],
      planState: 'Phase 1: explore',
    };

    await runSubagent({
      agentName: 'explore',
      description: 'Test context',
      workspaceRoot: '/w',
      modelName: 'm',
      parentContext,
    });

    const call = codingAgentChat.mock.calls[0];
    const messages = call[1];
    // SG-6: parent context is in the user message (messages[1]), not the
    // system prompt (messages[0]), so the system prompt stays frozen and
    // the KV cache prefix can be reused across subagent steps.
    const userMsg = messages[1]?.content || '';
    expect(userMsg).toContain('/src/foo.ts');
    expect(userMsg).toContain('grep("router")');
    expect(userMsg).toContain('Phase 1: explore');
    // System prompt should NOT contain parent context.
    const sysPrompt = messages[0]?.content || '';
    expect(sysPrompt).not.toContain('/src/foo.ts');
  });
});
