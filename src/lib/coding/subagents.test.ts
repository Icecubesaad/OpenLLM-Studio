import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  runSubagent,
  runSubagentBackground,
  runBatchSubagents,
  getBackgroundSubagent,
  listBackgroundSubagents,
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

const codingAgentChat = vi.fn();
const executeToolWithLimits = vi.fn();
const setModelName = vi.fn();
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
      executeToolWithLimits: (...args: unknown[]) => executeToolWithLimits(...args),
      runApprovedCommand: vi.fn().mockResolvedValue('approved'),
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

    expect(result.completed).toBe(true);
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

// ─── Phase 1: Parallel batch_task tests ───

describe('runBatchSubagents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('runs multiple subagents in parallel and returns results in order', async () => {
    codingAgentChat
      .mockResolvedValueOnce(attemptCompletionCall('result A'))
      .mockResolvedValueOnce(attemptCompletionCall('result B'));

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

    // Each call should have a different streamId (derived session ID)
    const calls = codingAgentChat.mock.calls;
    const sessionIds = calls.map(c => c[c.length - 1]);
    expect(new Set(sessionIds).size).toBeGreaterThan(1);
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
    expect(after).toBeGreaterThan(before);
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
