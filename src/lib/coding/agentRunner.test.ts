import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AgentRunner } from './agentRunner';
import type { AgentMessage, PendingEdit, ToolCall } from './types';
import { AgentPhase } from './agentState';

// Mock the tauri coding agent chat so no real backend is needed.
const codingAgentChat = vi.hoisted(() =>
  vi.fn(async () => ({
    content: 'Done',
    tool_calls: [] as { id: string; type: string; function: { name: string; arguments: string } }[],
    finish_reason: 'stop',
  })),
);
const agentLog = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./tauri', () => ({
  codingAgentChat,
  agentLog,
  readWorkspaceFile: vi.fn(),
  listWorkspaceFiles: vi.fn(),
  createAgentSession: vi.fn(),
  listAgentSessions: vi.fn(),
  getAgentMessages: vi.fn(),
  saveAgentMessage: vi.fn(),
  globSearch: vi.fn(),
  lspDocumentSymbols: vi.fn(),
  loadPermissions: vi.fn(() => ({})),
}));

// Accumulate pending edits across mocked tool calls so getPendingEdits reflects reality.
const mockPendingEdits: PendingEdit[] = [];

// Mock ToolExecutor with the methods AgentRunner uses.
const mockExecutor = {
  setPlanMode: vi.fn(),
  beginStep: vi.fn(),
  endStep: vi.fn(),
  rollbackStep: vi.fn(async () => 0),
  executeToolWithLimits: vi.fn(async (_tool: string, args: Record<string, unknown>) => {
    if (_tool === 'attempt_completion') {
      return { result: `__COMPLETION__: ${args.summary || 'done'}` };
    }
    if (_tool === 'write_file') {
      const edit: PendingEdit = {
        id: `edit-${Date.now()}`,
        path: String(args.path || 'file.ts'),
        original: '',
        proposed: String(args.content || ''),
        description: 'Mock edit',
        kind: 'create',
        addedLines: 1,
        removedLines: 0,
        editCount: 1,
        status: 'pending',
      };
      mockPendingEdits.push(edit);
      return { result: 'OK: wrote file', pendingEdit: edit };
    }
    return { result: 'OK: mock result' };
  }),
  runApprovedCommand: vi.fn(async () => 'mock command output'),
  runApprovedFileOperation: vi.fn(async () => 'mock file operation'),
  getPendingEdits: vi.fn(() => [...mockPendingEdits]),
  getTodos: vi.fn(() => []),
  setStepNumber: vi.fn(),
};

vi.mock('./toolExecutor', () => {
  function MockToolExecutor() {
    return mockExecutor;
  }
  return { ToolExecutor: MockToolExecutor };
});

// Mock other dependencies that may touch the backend or heavy logic.
vi.mock('./tools', async () => {
  const actual = await vi.importActual<typeof import('./tools')>('./tools');
  return {
    ...actual,
    getToolsForModel: vi.fn(async () => []),
  };
});

vi.mock('./subagents', async () => {
  const actual = await vi.importActual<typeof import('./subagents')>('./subagents');
  return {
    ...actual,
    compactMessages: vi.fn(async (msgs: unknown[]) => msgs),
  };
});

vi.mock('./prompts', () => ({
  getSystemPromptForModel: vi.fn(() => 'mock system prompt'),
}));

function wait(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('AgentRunner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPendingEdits.length = 0;
    codingAgentChat.mockReset();
    codingAgentChat.mockResolvedValue({
      content: 'Done',
      tool_calls: [],
      finish_reason: 'stop',
    });
  });

  it('can be instantiated with options', () => {
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
    });
    expect(runner).toBeDefined();
    expect(runner.running).toBe(false);
  });

  it('stop() sets a flag that ends a mocked run quickly', async () => {
    // Delay the API call slightly so stop() can be processed before it returns.
    codingAgentChat.mockImplementation(async () => {
      await wait(50);
      return {
        content: 'working',
        tool_calls: [],
        finish_reason: 'stop',
      };
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
    });

    const runPromise = runner.run([{ role: 'user', content: 'hello' }]);

    // Stop immediately; the runner should abort before the first API call resolves.
    runner.stop();

    const result = await runPromise;
    expect(result.steps).toBe(0);
    expect(runner.running).toBe(false);
  });

  it('a minimal mocked run produces expected callbacks and a completion', async () => {
    codingAgentChat.mockResolvedValue({
      content: 'Completing now',
      tool_calls: [
        {
          id: 'tc-1',
          type: 'function',
          function: {
            name: 'attempt_completion',
            arguments: JSON.stringify({ summary: 'All done' }),
          },
        },
      ],
      finish_reason: 'stop',
    });

    const messages: AgentMessage[] = [];
    const tools: ToolCall[] = [];
    const phases: AgentPhase[] = [];
    const steps: number[] = [];
    const streaming: Array<{ streaming: boolean; content: string }> = [];
    const editsUpdates: PendingEdit[][] = [];

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      agentMode: 'build',
      callbacks: {
        onMessage: (m) => messages.push(m),
        onToolDelta: (t) => {
          if (t.length > 0) {
            tools.length = 0;
            tools.push(...t);
          }
        },
        onPhase: (p) => phases.push(p),
        onStep: (s) => steps.push(s),
        onStreaming: (streamingFlag, content) =>
          streaming.push({ streaming: streamingFlag, content }),
        onEditsUpdate: (edits) => editsUpdates.push(edits),
        onStop: () => {},
      },
    });

    const result = await runner.run([{ role: 'user', content: 'Create a file' }]);

    expect(result.completed).toBe(true);
    expect(result.summary).toBe('All done');
    expect(result.steps).toBe(1);
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages.some((m) => m.role === 'assistant')).toBe(true);
    expect(phases.length).toBeGreaterThanOrEqual(1);
    expect(steps).toContain(1);
    expect(streaming.length).toBeGreaterThanOrEqual(1);
    expect(tools.length).toBe(1);
    expect(tools[0].tool).toBe('attempt_completion');
  });

  it('handles a text-only response with the corrective re-prompt path', async () => {
    // First call returns text with no tools; second call returns completion.
    codingAgentChat
      .mockResolvedValueOnce({
        content: 'I will create the file now',
        tool_calls: [],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-2',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after hint' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const messages: AgentMessage[] = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {
        onMessage: (m) => messages.push(m),
      },
    });

    const result = await runner.run([
      { role: 'user', content: 'build a new feature' },
    ]);

    expect(result.completed).toBe(true);
    expect(codingAgentChat).toHaveBeenCalledTimes(2);
    expect(messages.length).toBeGreaterThanOrEqual(1);
  });

  it('returns pending edits from mocked write_file', async () => {
    const pendingEdit: PendingEdit = {
      id: 'edit-123',
      path: 'src/lib/new.ts',
      original: '',
      proposed: 'console.log("new");',
      description: 'Mock create',
      kind: 'create',
      addedLines: 1,
      removedLines: 0,
      editCount: 1,
      status: 'pending',
    };
    mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
      result: 'OK: wrote file',
      pendingEdit,
    });
    codingAgentChat.mockResolvedValue({
      content: '',
      tool_calls: [
        {
          id: 'tc-3',
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'src/lib/new.ts', content: 'console.log("new");' }),
          },
        },
      ],
      finish_reason: 'stop',
    });

    let capturedEdits: PendingEdit[] = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {
        onEditsUpdate: (edits) => {
          capturedEdits = edits;
        },
      },
    });

    const result = await runner.run([{ role: 'user', content: 'write a file' }]);
    expect(result.pendingEdits.length).toBeGreaterThanOrEqual(1);
    expect(capturedEdits.length).toBeGreaterThanOrEqual(1);
    expect(capturedEdits[capturedEdits.length - 1].path).toBe('src/lib/new.ts');
  });

  it('reports running as true during execution and false after completion', async () => {
    codingAgentChat.mockResolvedValue({
      content: 'Completing now',
      tool_calls: [
        {
          id: 'tc-running',
          type: 'function',
          function: {
            name: 'attempt_completion',
            arguments: JSON.stringify({ summary: 'Done' }),
          },
        },
      ],
      finish_reason: 'stop',
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
    });

    const runPromise = runner.run([{ role: 'user', content: 'hello' }]);
    expect(runner.running).toBe(true);

    const result = await runPromise;
    expect(result.completed).toBe(true);
    expect(runner.running).toBe(false);
  });

  it('throws when run() is called while already running', async () => {
    codingAgentChat.mockImplementation(async () => {
      await wait(100);
      return {
        content: 'working',
        tool_calls: [
          {
            id: 'tc-throw',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done' }),
            },
          },
        ],
        finish_reason: 'stop',
      };
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
    });

    const runPromise = runner.run([{ role: 'user', content: 'hello' }]);
    await expect(runner.run([{ role: 'user', content: 'again' }])).rejects.toThrow(
      'AgentRunner is already running',
    );

    await runPromise;
    expect(runner.running).toBe(false);
  });

  it('stop() invokes the onStop callback and leaves running false', async () => {
    codingAgentChat.mockImplementation(async () => {
      await wait(100);
      return {
        content: 'working',
        tool_calls: [],
        finish_reason: 'stop',
      };
    });

    const onStop = vi.fn();
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: { onStop },
    });

    const runPromise = runner.run([{ role: 'user', content: 'hello' }]);
    runner.stop();

    const result = await runPromise;
    expect(result.steps).toBe(0);
    expect(runner.running).toBe(false);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('fires onPhase with valid AgentPhase values', async () => {
    codingAgentChat.mockResolvedValue({
      content: 'Completing now',
      tool_calls: [
        {
          id: 'tc-phase',
          type: 'function',
          function: {
            name: 'attempt_completion',
            arguments: JSON.stringify({ summary: 'Done' }),
          },
        },
      ],
      finish_reason: 'stop',
    });

    const phases: AgentPhase[] = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {
        onPhase: (p) => phases.push(p),
      },
    });

    await runner.run([{ role: 'user', content: 'hello' }]);

    expect(phases.length).toBeGreaterThanOrEqual(1);
    expect(phases.every((p) => Object.values(AgentPhase).includes(p))).toBe(true);
  });

  it('fires onStep with incrementing step numbers', async () => {
    codingAgentChat
      .mockResolvedValueOnce({
        content: 'Reading file',
        tool_calls: [
          {
            id: 'tc-step-1',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: JSON.stringify({ path: 'file.ts' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: 'Done',
        tool_calls: [
          {
            id: 'tc-step-2',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const steps: number[] = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {
        onStep: (s) => steps.push(s),
      },
    });

    const result = await runner.run([{ role: 'user', content: 'hello' }]);
    expect(result.steps).toBe(2);

    const nonZeroSteps = steps.filter((s) => s > 0);
    expect(nonZeroSteps.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < nonZeroSteps.length; i++) {
      expect(nonZeroSteps[i]).toBeGreaterThan(nonZeroSteps[i - 1]);
    }
  });
});
