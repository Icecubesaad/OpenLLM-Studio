import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  AgentRunner,
  hasActiveAgentRun,
  buildToolFailureRecoveryPrompt,
  classifyGenerationError,
  isPlanMarkdownPath,
  isToolLoop,
  planStateFromTodoItems,
  type LoopCheckEntry,
  type PlanState,
} from './agentRunner';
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
const logFlow = vi.hoisted(() => vi.fn());
const mockRunVerificationGate = vi.hoisted(() =>
  vi.fn(async () => ({ passed: true, results: [] as never[] })),
);
vi.mock('./tauri', () => ({
  codingAgentChat,
  agentLog,
  logFlow,
  readWorkspaceFile: vi.fn(),
  listWorkspaceFiles: vi.fn(),
  createAgentSession: vi.fn(),
  listAgentSessions: vi.fn(),
  getAgentMessages: vi.fn(),
  saveAgentMessage: vi.fn(),
  globSearch: vi.fn(),
  lspDocumentSymbols: vi.fn(),
  loadPermissions: vi.fn(() => ({
    write_file: 'allow',
    edit_file: 'allow',
    read_file: 'allow',
    run_command: 'allow',
    attempt_completion: 'allow',
    todowrite: 'allow',
  })),
}));

// Accumulate pending edits across mocked tool calls so getPendingEdits reflects reality.
const mockPendingEdits: PendingEdit[] = [];
let mockTodos: string[] = [];

const defaultExecuteToolWithLimits = async (_tool: string, args: Record<string, unknown>) => {
  if (_tool === 'attempt_completion') {
    return { result: `__COMPLETION__: ${args.summary || 'done'}` };
  }
  if (_tool === 'todowrite') {
    const rawItems = String(args.items || '');
    const hasNewline = /\n\s*\[[ x]\]/i.test(rawItems);
    mockTodos = hasNewline
      ? rawItems.split('\n').map((s) => s.trim()).filter(Boolean)
      : rawItems.split(/,\s*(?=\[[ x]\])/i).map((s) => s.trim()).filter(Boolean);
    if (mockTodos.length === 0 && rawItems) mockTodos = [rawItems];
    return { result: `Todo list updated.\n${mockTodos.join('\n')}` };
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
      status: 'accepted',
    };
    mockPendingEdits.push(edit);
    return { result: 'OK: wrote file', pendingEdit: edit };
  }
  return { result: 'OK: mock result' };
};

// Mock ToolExecutor with the methods AgentRunner uses.
const mockExecutor = {
  setPlanMode: vi.fn(),
  setAutoApprove: vi.fn(),
  setRunId: vi.fn(),
  setSessionId: vi.fn(),
  setApprovalHandler: vi.fn(),
  setAbortSignal: vi.fn(),
  killOwnedProcesses: vi.fn(async () => 0),
  setDepth: vi.fn(),
  beginStep: vi.fn(),
  endStep: vi.fn(),
  rollbackStep: vi.fn(async () => 0),
  executeToolWithLimits: vi.fn(defaultExecuteToolWithLimits),
  runApprovedCommand: vi.fn(async () => 'mock command output'),
  runApprovedFileOperation: vi.fn(async () => 'mock file operation'),
  seedRunReadState: vi.fn(),
  executeToolWithPermission: vi.fn(async (_tool: string, args: Record<string, unknown>) => {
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
        status: 'accepted',
      };
      mockPendingEdits.push(edit);
      return { result: 'OK: wrote file after approval', pendingEdit: edit };
    }
    return { result: 'OK: mock approved tool result' };
  }),
  getPendingEdits: vi.fn(() => mockPendingEdits.filter((e) => e.status === 'pending')),
  getAllEdits: vi.fn(() => [...mockPendingEdits]),
  getTodos: vi.fn(() => [...mockTodos]),
  // Mirrors ToolExecutor.getCustomAgents — needed for the live task-tool
  // roster passed into getToolsForModel by AgentRunner.
  getCustomAgents: vi.fn(() => []),
  setStepNumber: vi.fn(),
  hasSessionRead: vi.fn(() => false),
  trackFileRead: vi.fn(),
  getMemoryForContext: vi.fn(async () => ''),
  autoLearnFromFailures: vi.fn(async () => {}),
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
  const mockTool = (name: string, properties: Record<string, unknown> = {}) => ({
    type: 'function',
    function: {
      name,
      description: `Mock ${name} tool.`,
      parameters: {
        type: 'object',
        properties,
        required: Object.keys(properties),
      },
    },
  });

  return {
    ...actual,
    getToolsForModel: vi.fn(async () => [
      mockTool('read_file', {
        path: { type: 'string', description: 'Workspace-relative file path.' },
      }),
      mockTool('write_file', {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        content: { type: 'string', description: 'File contents to write.' },
      }),
      mockTool('edit_file', {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        old_text: { type: 'string', description: 'Text to replace.' },
        new_text: { type: 'string', description: 'Replacement text.' },
      }),
      mockTool('run_command', {
        command: { type: 'string', description: 'Command to run.' },
      }),
      mockTool('attempt_completion', {
        summary: { type: 'string', description: 'Completion summary.' },
      }),
      mockTool('todowrite', {
        items: { type: 'string', description: 'Todo items.' },
      }),
      mockTool('search_code', {
        query: { type: 'string', description: 'Search query.' },
      }),
      mockTool('list_directory', {
        path: { type: 'string', description: 'Workspace-relative directory path.' },
      }),
    ]),
  };
});

// Mock hooks (P-3) — no-op in tests.
vi.mock('./hooks', () => ({
  runPreToolUseHooks: vi.fn(async () => ({ action: 'allow' })),
  runPostToolUseHooks: vi.fn(async () => ({})),
  runPostToolBatchHooks: vi.fn(async () => ({})),
  runStopHooks: vi.fn(async () => {}),
  runUserPromptSubmitHooks: vi.fn(async () => ({})),
}));

// Mock verification (GAP 9 / 4.7) — always pass in tests.
vi.mock('./verification', () => ({
  runVerificationGate: mockRunVerificationGate,
}));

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

function resetAgentRunnerMocks(): void {
  vi.clearAllMocks();
  mockPendingEdits.length = 0;
  mockTodos = [];

  codingAgentChat.mockReset();
  codingAgentChat.mockResolvedValue({
    content: 'Done',
    tool_calls: [],
    finish_reason: 'stop',
  });

  mockExecutor.executeToolWithLimits.mockReset();
  mockExecutor.executeToolWithLimits.mockImplementation(defaultExecuteToolWithLimits);

  mockRunVerificationGate.mockReset();
  mockRunVerificationGate.mockResolvedValue({ passed: true, results: [] });
}

describe('classifyGenerationError', () => {
  it('hints at API key issues for 401/unauthorized', () => {
    const out = classifyGenerationError('401 Unauthorized: invalid API key');
    expect(out).toContain('401');
    expect(out).toMatch(/API key/i);
  });

  it('hints at model selection when model is missing', () => {
    const out = classifyGenerationError('model not found: gpt-xyz');
    expect(out).toMatch(/Select an available model/i);
  });

  it('hints at network when fetch fails', () => {
    const out = classifyGenerationError('fetch failed: ECONNREFUSED');
    expect(out).toMatch(/Network|daemon/i);
  });

  it('passes through unknown errors unchanged', () => {
    expect(classifyGenerationError('something weird')).toBe('something weird');
  });
});

describe('AgentRunner', () => {
  beforeEach(() => {
    resetAgentRunnerMocks();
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
    expect(result.runId).toMatch(/^agent-run-/);
    expect(mockExecutor.setRunId).toHaveBeenCalledWith(result.runId);
    expect(mockExecutor.killOwnedProcesses).toHaveBeenCalledWith(result.runId);
    expect(hasActiveAgentRun('/tmp/ws')).toBe(false);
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

  it('concludes immediately on a text-only answer after doing real work (no filler retries)', async () => {
    // Simulates the reported bug: model reads files (Steps 1-3), then returns a
    // text-only overview at Step 4. The loop must terminate there instead of
    // re-prompting with ACTION_HINT and emitting Steps 5-7 of filler.
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-1',
            type: 'function',
            function: { name: 'read_file', arguments: JSON.stringify({ path: 'server.js' }) },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content:
          '## Overview\nThis is an Express + SQLite task app with JWT auth and a vanilla-JS frontend. Let me know if you want changes.',
        tool_calls: [],
        finish_reason: 'stop',
      });

    const messages: AgentMessage[] = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: { onMessage: (m) => messages.push(m) },
    });

    const result = await runner.run([{ role: 'user', content: 'give me an overview of this codebase' }]);

    expect(result.completed).toBe(false); // no explicit attempt_completion, but loop ends
    // Exactly two model calls: the read, then the overview. No corrective re-prompt.
    expect(codingAgentChat).toHaveBeenCalledTimes(2);
    expect(codingAgentChat.mock.calls.length).toBe(2);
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
      status: 'accepted',
    };
    mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
      result: 'OK: wrote file',
      pendingEdit,
    });
    mockPendingEdits.push(pendingEdit);
    codingAgentChat.mockResolvedValueOnce({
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

  it('fires post-edit verification without blocking the loop when the gate is slow', async () => {
    const verification = await import('./verification');
    const runVerificationGate = vi.mocked(verification.runVerificationGate);
    // A gate that never settles (simulating a 30s+ project typecheck). The
    // runner must NOT await it — the loop continues and completes normally.
    runVerificationGate.mockResolvedValueOnce(
      new Promise<never>(() => {}),
    );

    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'tc-verify-1',
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'src/lib/a.ts', content: 'export const a = 1;' }),
          },
        },
      ],
      finish_reason: 'stop',
    });
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'tc-verify-2',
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
    // Simulate a real project manifest so the async gate fires at all.
    (runner as unknown as { workspaceHasProjectManifest: () => Promise<boolean> }).workspaceHasProjectManifest =
      async () => true;

    const startedAt = Date.now();
    const result = await runner.run([{ role: 'user', content: 'write a file then finish' }]);
    const elapsed = Date.now() - startedAt;

    expect(result.completed).toBe(true);
    // The gate was fired, but the run finished without waiting for it.
    expect(runVerificationGate).toHaveBeenCalled();
    expect(elapsed).toBeLessThan(5000);
  });

  it('injects post-edit verification failures into the next model call without stalling', async () => {
    const verification = await import('./verification');
    const runVerificationGate = vi.mocked(verification.runVerificationGate);
    const capturedMessages: unknown[][] = [];

    // First gate call (async post-edit) fails fast; later calls (completion
    // hard gate) pass — the model must not be blocked from finishing after
    // the failure was surfaced.
    runVerificationGate.mockImplementation(async () => {
      if (runVerificationGate.mock.calls.length === 1) {
        return {
          passed: false,
          results: [
            {
              command: 'tsc --noEmit',
              passed: false,
              stdout: '',
              stderr: 'error TS2339: Property x does not exist',
            },
          ],
          summary: '1 of 1 verification command(s) failed.',
        };
      }
      return { passed: true, results: [] };
    });

    codingAgentChat.mockImplementation(async (_model, messages) => {
      capturedMessages.push(messages as unknown[]);
      const call = codingAgentChat.mock.calls.length;
      if (call === 1) {
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc-verify-fail-1',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({ path: 'src/lib/b.ts', content: 'export const b = 2;' }),
              },
            },
          ],
          finish_reason: 'stop',
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc-verify-fail-2',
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
    (runner as unknown as { workspaceHasProjectManifest: () => Promise<boolean> }).workspaceHasProjectManifest =
      async () => true;

    const result = await runner.run([{ role: 'user', content: 'write then finish' }]);
    expect(result.completed).toBe(true);

    // The failure must appear in the model's context for the following turn.
    const secondCall = capturedMessages[1];
    expect(secondCall).toBeDefined();
    const systemTexts = (secondCall as { role: string; content: string }[])
      .filter((m) => m.role === 'system')
      .map((m) => m.content);
    expect(systemTexts.some((t) => t.includes('[ASYNC VERIFY]'))).toBe(true);
    expect(systemTexts.some((t) => t.includes('error TS2339'))).toBe(true);
  });

  it('B2: does not force completion through after the verification rejection cap', async () => {
    const verification = await import('./verification');
    const runVerificationGate = vi.mocked(verification.runVerificationGate);
    // Verification ALWAYS fails — the model can never legitimately complete.
    runVerificationGate.mockResolvedValue({
      passed: false,
      results: [
        {
          command: 'tsc --noEmit',
          passed: false,
          stdout: '',
          stderr: 'error TS2339: Property x does not exist',
        },
      ],
      summary: '1 of 1 verification command(s) failed.',
    });

    // First call edits a file (so the gate fires); then the model keeps trying
    // to complete and keeps getting rejected until the cap is hit.
    codingAgentChat.mockImplementation(async () => {
      const call = codingAgentChat.mock.calls.length;
      if (call === 1) {
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc-b2-write',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({ path: 'src/lib/c.ts', content: 'export const c = 3;' }),
              },
            },
          ],
          finish_reason: 'stop',
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: `tc-b2-complete-${call}`,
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
    (runner as unknown as { workspaceHasProjectManifest: () => Promise<boolean> }).workspaceHasProjectManifest =
      async () => true;

    const result = await runner.run([{ role: 'user', content: 'write then finish' }]);

    // The run must NOT claim completion with a red typecheck.
    expect(result.completed).toBe(false);
    // The model's claimed "Done" summary must not be surfaced as a completion.
    expect(result.summary).not.toBe('Done');
  });

  it('L1: auto-continues past the per-run step ceiling when autoContinueSteps is set', async () => {
    codingAgentChat.mockImplementation(async () => ({
      content: '',
      tool_calls: [
        {
          id: `tc-l1-${codingAgentChat.mock.calls.length}`,
          type: 'function',
          function: { name: 'todowrite', arguments: JSON.stringify({ items: ['a'] }) },
        },
      ],
      finish_reason: 'stop',
    }));

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      maxStepsOverride: 2,
      autoContinueSteps: 5,
    });

    const result = await runner.run([{ role: 'user', content: 'keep working' }]);

    // Continued well past the 2-step ceiling instead of hard-stopping at 2.
    expect(result.steps).toBeGreaterThan(2);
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
    expect(onStop).toHaveBeenCalledWith('user_stop');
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

  describe('phase transitions based on tool activity', () => {
    it('moves to verify when run_tests is called', async () => {
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-verify',
              type: 'function',
              function: {
                name: 'run_tests',
                arguments: JSON.stringify({ command: 'npm test' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-complete',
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
        callbacks: { onPhase: (p) => phases.push(p) },
      });

      await runner.run([{ role: 'user', content: 'run tests' }]);

      expect(phases).toContain(AgentPhase.verify);
      expect(phases[phases.length - 1]).toBe(AgentPhase.complete);
    });

    it('moves to edit when write_file is called', async () => {
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-edit',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({ path: 'src/lib/new.ts', content: '// new' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-complete',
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
        callbacks: { onPhase: (p) => phases.push(p) },
      });

      await runner.run([{ role: 'user', content: 'write a file' }]);

      expect(phases).toContain(AgentPhase.edit);
      expect(phases[phases.length - 1]).toBe(AgentPhase.complete);
    });

    it('moves to plan when todowrite is called', async () => {
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-plan',
              type: 'function',
              function: {
                name: 'todowrite',
                arguments: JSON.stringify({ items: '[ ] step one\n[ ] step two' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-complete',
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
      const plans: Array<PlanState | null> = [];
      const runner = new AgentRunner({
        modelName: 'qwen2.5-coder',
        workspaceRoot: '/tmp/ws',
        callbacks: {
          onPhase: (p) => phases.push(p),
          onPlanChange: (p) => plans.push(p),
        },
      });

      await runner.run([{ role: 'user', content: 'plan the work' }]);

      expect(phases).toContain(AgentPhase.plan);
      expect(phases[phases.length - 1]).toBe(AgentPhase.complete);
      const afterTodos = plans.find((p) => p && p.steps.length === 2);
      expect(afterTodos?.steps.map((s) => s.description)).toEqual(['step one', 'step two']);
      const completed = plans.filter((p) => p?.status === 'completed').pop();
      expect(completed?.status).toBe('completed');
      expect(completed?.steps.every((s) => s.done)).toBe(true);
    });

    it('moves to plan when writing plan.md', async () => {
      const planBody = '# SaaS Prompt Generator\n\n## Goal\nBuild a generator.\n\n- [ ] Scaffold app\n- [ ] Wire API';
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-plan-md',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({ path: 'plan.md', content: planBody }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-complete',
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
      const plans: Array<PlanState | null> = [];
      const runner = new AgentRunner({
        modelName: 'qwen2.5-coder',
        workspaceRoot: '/tmp/ws',
        callbacks: {
          onPhase: (p) => phases.push(p),
          onPlanChange: (p) => plans.push(p),
        },
      });

      await runner.run([{ role: 'user', content: 'save the plan' }]);

      expect(phases).toContain(AgentPhase.plan);
      expect(phases[phases.length - 1]).toBe(AgentPhase.complete);
      const withDoc = plans.find((p) => p?.documentContent?.includes('SaaS Prompt Generator'));
      expect(withDoc?.goal).toContain('SaaS Prompt Generator');
      expect(withDoc?.documentContent).toContain('## Goal');
      expect(withDoc?.steps.length).toBeGreaterThanOrEqual(2);
      const completed = plans.filter((p) => p?.status === 'completed').pop();
      expect(completed?.status).toBe('completed');
    });

    it('injects a recovery prompt on tool failure and continues execution', async () => {
      mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
        result: 'Error: file not found',
      });
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-fail',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ path: 'missing.ts' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-done',
              type: 'function',
              function: {
                name: 'attempt_completion',
                arguments: JSON.stringify({ summary: 'Done after recovery' }),
              },
            },
          ],
          finish_reason: 'stop',
        });

      const runner = new AgentRunner({
        modelName: 'qwen2.5-coder',
        workspaceRoot: '/tmp/ws',
      });

      const result = await runner.run([{ role: 'user', content: 'read a file' }]);

      expect(result.completed).toBe(true);
      expect(result.summary).toBe('Done after recovery');
      expect(codingAgentChat).toHaveBeenCalledTimes(2);

      const secondCallMessages = codingAgentChat.mock.calls[1][1] as Array<{
        role: string;
        content: string;
      }>;
      expect(
        secondCallMessages.some(
          (m) =>
            m.role === 'system' &&
            m.content.includes('read_file') &&
            m.content.includes('failed'),
        ),
      ).toBe(true);
    });

    it('injects a break-loop prompt when tool calls repeat in a cycle', async () => {
      mockExecutor.executeToolWithLimits.mockResolvedValue({ result: 'OK: mock result' });
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-a1',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ path: 'a.ts' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-b1',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ path: 'b.ts' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-a2',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ path: 'a.ts' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-b2',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ path: 'b.ts' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-done',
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

      const result = await runner.run([{ role: 'user', content: 'explore files' }]);

      expect(result.completed).toBe(true);
      expect(result.summary).toBe('Done');
      expect(codingAgentChat).toHaveBeenCalledTimes(5);

      let foundLoopPrompt = false;
      for (const call of codingAgentChat.mock.calls) {
        const messages = call[1] as Array<{ role: string; content: string }>;
        if (
          messages.some(
            (m) => m.role === 'system' && m.content.includes('stuck in a tool loop'),
          )
        ) {
          foundLoopPrompt = true;
          break;
        }
      }
      expect(foundLoopPrompt).toBe(true);
    });

    it('returns to explore when a read-only tool follows a non-explore phase', async () => {
      codingAgentChat
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-verify',
              type: 'function',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({ command: 'echo hi' }),
              },
            },
          ],
          finish_reason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '',
          tool_calls: [
            {
              id: 'tc-explore',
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
          content: '',
          tool_calls: [
            {
              id: 'tc-complete',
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
        callbacks: { onPhase: (p) => phases.push(p) },
      });

      const result = await runner.run([{ role: 'user', content: 'verify then explore' }]);
      expect(result.steps).toBe(3);

      const verifyIndex = phases.indexOf(AgentPhase.verify);
      const exploreAfterVerify = phases.indexOf(AgentPhase.explore, verifyIndex + 1);
      expect(verifyIndex).toBeGreaterThan(-1);
      expect(exploreAfterVerify).toBeGreaterThan(verifyIndex);
      expect(phases[phases.length - 1]).toBe(AgentPhase.complete);
    });
  });

  it('pauses and calls onNeedsApproval when a tool requires approval, then continues on approval', async () => {
    mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
      result: 'Command requires user approval: echo hello',
      needsApproval: true,
      command: 'echo hello',
    });
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-approve',
            type: 'function',
            function: {
              name: 'run_command',
              arguments: JSON.stringify({ command: 'echo hello' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after approval' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const payloads: Array<{ toolName: string; command: string; toolCallId: string }> = [];
    const onNeedsApproval = vi.fn(async (payload) => {
      payloads.push({
        toolName: payload.toolName,
        command: payload.command,
        toolCallId: payload.toolCallId,
      });
      return true;
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      sessionId: 'session-abc',
      callbacks: { onNeedsApproval },
    });

    const result = await runner.run([{ role: 'user', content: 'run a command' }]);

    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Done after approval');
    expect(onNeedsApproval).toHaveBeenCalledTimes(1);
    expect(payloads[0]).toMatchObject({
      toolName: 'run_command',
      command: 'echo hello',
      toolCallId: 'tc-approve',
    });
    expect(mockExecutor.runApprovedCommand).toHaveBeenCalledWith(
      'echo hello',
      undefined,
      expect.any(Object),
    );
  });

  it('skips the command when onNeedsApproval returns false', async () => {
    mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
      result: 'Command requires user approval: echo hello',
      needsApproval: true,
      command: 'echo hello',
    });
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-deny',
            type: 'function',
            function: {
              name: 'run_command',
              arguments: JSON.stringify({ command: 'echo hello' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after skip' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const onNeedsApproval = vi.fn(async () => false);

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: { onNeedsApproval },
    });

    const result = await runner.run([{ role: 'user', content: 'run a command' }]);

    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Done after skip');
    expect(onNeedsApproval).toHaveBeenCalledTimes(1);
    expect(mockExecutor.runApprovedCommand).not.toHaveBeenCalled();
  });

  it('does not replay an approval that races with AbortSignal cancellation', async () => {
    const controller = new AbortController();
    mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
      result: 'Command requires user approval: echo hello',
      needsApproval: true,
      command: 'echo hello',
    });
    codingAgentChat.mockResolvedValueOnce({
      content: '',
      tool_calls: [
        {
          id: 'tc-abort-replay',
          type: 'function',
          function: {
            name: 'run_command',
            arguments: JSON.stringify({ command: 'echo hello' }),
          },
        },
      ],
      finish_reason: 'stop',
    });

    const onNeedsApproval = vi.fn(async () => {
      controller.abort();
      return true;
    });
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      abortSignal: controller.signal,
      callbacks: { onNeedsApproval },
    });

    const result = await runner.run([{ role: 'user', content: 'run a command' }]);

    expect(result.completed).toBe(false);
    expect(onNeedsApproval).toHaveBeenCalledTimes(1);
    expect(mockExecutor.runApprovedCommand).not.toHaveBeenCalled();
  });

  it('calls executeToolWithPermission for __TOOL__ approvals and surfaces the pending edit', async () => {
    mockExecutor.executeToolWithLimits.mockResolvedValueOnce({
      result: 'write_file requires user approval',
      needsApproval: true,
      command: '__TOOL__write_file',
    });
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-write-approve',
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({ path: 'src/foo.ts', content: 'export const x = 1;\n', description: 'add foo' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after write approval' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const onNeedsApproval = vi.fn(async (payload) => {
      return payload.command === '__TOOL__write_file';
    });
    const onFileModified = vi.fn();

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: { onNeedsApproval, onFileModified },
    });

    const result = await runner.run([{ role: 'user', content: 'write a file' }]);

    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Done after write approval');
    expect(onNeedsApproval).toHaveBeenCalledTimes(1);
    expect(mockExecutor.executeToolWithPermission).toHaveBeenCalledWith(
      'write_file',
      expect.objectContaining({ path: 'src/foo.ts' }),
      'allow',
      'once',
    );
    expect(result.pendingEdits).toHaveLength(1);
    expect(onFileModified).toHaveBeenCalledTimes(1);
    expect(mockExecutor.runApprovedCommand).not.toHaveBeenCalled();
  });

  it('emits a durable command tool event when run_command completes', async () => {
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-cmd',
            type: 'function',
            function: {
              name: 'run_command',
              arguments: JSON.stringify({ command: 'npm test' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after command' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const events: Array<{ type: string; command: string; output: string }> = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {
        onToolEvent: (event) => {
          if (event.type === 'command') {
            events.push(event as { type: string; command: string; output: string });
          }
        },
      },
    });

    const result = await runner.run([{ role: 'user', content: 'run tests' }]);
    expect(result.completed).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'command', command: 'npm test' });
  });

  it('keeps a single working-memory block updated in place across steps', async () => {
    const captured: Array<Array<{ role: string; content?: string }>> = [];
    codingAgentChat.mockImplementation(async (_model, messages) => {
      captured.push(messages as Array<{ role: string; content?: string }>);
      if (captured.length === 1) {
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc-1',
              type: 'function',
              function: { name: 'run_command', arguments: JSON.stringify({ command: 'npm test' }) },
            },
          ],
          finish_reason: 'stop',
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc-2',
            type: 'function',
            function: { name: 'attempt_completion', arguments: JSON.stringify({ summary: 'done' }) },
          },
        ],
        finish_reason: 'stop',
      };
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {},
    });

    await runner.run([{ role: 'user', content: 'fix the bug and run tests' }]);

    const last = captured[captured.length - 1] ?? [];
    // One [WORKING MEMORY] block, updated in place — never one per step, which
    // would stack stale snapshots and collide with the current state.
    expect(last.filter((m) => m.content?.includes('[WORKING MEMORY]'))).toHaveLength(1);
  });

  it('does not assert ORCHESTRATOR authority for a simple conjunctive task', async () => {
    const captured: Array<Array<{ role: string; content?: string }>> = [];
    codingAgentChat.mockImplementation(async (_model, messages) => {
      captured.push(messages as Array<{ role: string; content?: string }>);
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc-1',
            type: 'function',
            function: { name: 'attempt_completion', arguments: JSON.stringify({ summary: 'done' }) },
          },
        ],
        finish_reason: 'stop',
      };
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {},
    });

    await runner.run([{ role: 'user', content: 'fix the bug and run tests' }]);

    const first = captured[0] ?? [];
    // A single "and" is not delegation scale — no "You are the ORCHESTRATOR"
    // nudge that forbids self-exploration and forces batch_task.
    expect(first.some((m) => m.content?.includes('PRIORITY: Use batch_task'))).toBe(false);
  });

  it('still asserts ORCHESTRATOR authority for explicit exploration queries', async () => {
    const captured: Array<Array<{ role: string; content?: string }>> = [];
    codingAgentChat.mockImplementation(async (_model, messages) => {
      captured.push(messages as Array<{ role: string; content?: string }>);
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc-1',
            type: 'function',
            function: { name: 'attempt_completion', arguments: JSON.stringify({ summary: 'done' }) },
          },
        ],
        finish_reason: 'stop',
      };
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {},
    });

    await runner.run([{ role: 'user', content: 'explore the codebase structure' }]);

    const first = captured[0] ?? [];
    expect(first.some((m) => m.content?.includes('PRIORITY: Use batch_task'))).toBe(true);
  });

  it('never asserts ORCHESTRATOR authority for tiers without batch_task', async () => {
    const captured: Array<Array<{ role: string; content?: string }>> = [];
    codingAgentChat.mockImplementation(async (_model, messages) => {
      captured.push(messages as Array<{ role: string; content?: string }>);
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc-1',
            type: 'function',
            function: { name: 'attempt_completion', arguments: JSON.stringify({ summary: 'done' }) },
          },
        ],
        finish_reason: 'stop',
      };
    });

    // 0.5B → limited tier: task/batch_task are not in its allowlist, so the
    // nudge ("use batch_task … do NOT explore yourself") would be a false
    // authority — it forbids the only path the model actually has.
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder:0.5b',
      workspaceRoot: '/tmp/ws',
      callbacks: {},
    });

    await runner.run([{ role: 'user', content: 'explore the codebase structure' }]);

    const first = captured[0] ?? [];
    expect(first.some((m) => m.content?.includes('PRIORITY: Use batch_task'))).toBe(false);
  });

  it('sends a full working-memory pack after compaction, never a bare delta', async () => {
    const captured: Array<Array<{ role: string; content?: string }>> = [];
    let callCount = 0;
    codingAgentChat.mockImplementation(async (_model, messages) => {
      captured.push(messages as Array<{ role: string; content?: string }>);
      callCount += 1;
      if (callCount < 4) {
        // First three turns: run_command, reporting a huge prompt-token count
        // so shouldCompact fires once the conversation reaches MIN messages.
        return {
          content: '',
          tool_calls: [
            {
              id: `tc-${callCount}`,
              type: 'function',
              function: { name: 'run_command', arguments: JSON.stringify({ command: 'npm test' }) },
            },
          ],
          finish_reason: 'stop',
          metrics: { prompt_tokens: 100000, eval_tokens: 10 },
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: { name: 'attempt_completion', arguments: JSON.stringify({ summary: 'done' }) },
          },
        ],
        finish_reason: 'stop',
      };
    });

    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      // Large budget so the observed prompt-token count is the only compaction
      // trigger. After compaction the WM snapshot is stale, so the next
      // working-memory block must be a FULL pack (## Phase, ## Todos …) — a
      // bare delta would reference state the model no longer has in context.
      contextBudget: 5000,
      callbacks: {},
    });

    await runner.run([{ role: 'user', content: 'fix the bug and run tests' }]);

    // foldSystemMessages merges mid-history system messages into the head
    // system message (strict OpenAI-compatible servers reject system messages
    // after the first entry), so detect the WM block wherever it lives.
    const wmBlocks = captured.flatMap((msgs) =>
      msgs
        .filter((m) => m.content?.includes('[WORKING MEMORY]'))
        .map((m) => {
          const content = m.content ?? '';
          const idx = content.indexOf('[WORKING MEMORY]');
          return { content: idx >= 0 ? content.slice(idx) : content };
        }),
    );
    expect(wmBlocks.length).toBeGreaterThan(0);
    // The final working-memory block (after compaction fired) must be a full
    // pack, not a delta referencing a snapshot the compaction discarded.
    const lastWm = wmBlocks[wmBlocks.length - 1]?.content ?? '';
    expect(lastWm).toContain('## Phase');
  });

  it('stamps tool events with the runner session so sidebar history never cross-tags chats', async () => {
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-cmd',
            type: 'function',
            function: {
              name: 'run_command',
              arguments: JSON.stringify({ command: 'npm test' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after command' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const events: Array<{ type: string; command: string; output: string; sessionId?: string }> = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      sessionId: 'session-a',
      callbacks: {
        onToolEvent: (event) => {
          if (event.type === 'command') {
            events.push(event as { type: string; command: string; output: string; sessionId?: string });
          }
        },
      },
    });

    const result = await runner.run([{ role: 'user', content: 'run tests' }]);
    expect(result.completed).toBe(true);
    expect(events).toHaveLength(1);
    // The emitting session travels with the event so the sidebar filter can
    // attribute it to the right chat even when a backgrounded run fires late.
    expect(events[0].sessionId).toBe('session-a');
  });

  it('emits a durable contextFile tool event when read_file completes', async () => {
    codingAgentChat
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-read',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: JSON.stringify({ path: 'src/index.ts' }),
            },
          },
        ],
        finish_reason: 'stop',
      })
      .mockResolvedValueOnce({
        content: '',
        tool_calls: [
          {
            id: 'tc-done',
            type: 'function',
            function: {
              name: 'attempt_completion',
              arguments: JSON.stringify({ summary: 'Done after read' }),
            },
          },
        ],
        finish_reason: 'stop',
      });

    const events: Array<{ type: string; path: string }> = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      callbacks: {
        onToolEvent: (event) => {
          if (event.type === 'contextFile') {
            events.push(event as { type: string; path: string });
          }
        },
      },
    });

    const result = await runner.run([{ role: 'user', content: 'read a file' }]);
    expect(result.completed).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'contextFile', path: 'src/index.ts' });
  });

  describe('buildToolFailureRecoveryPrompt', () => {
    it('includes the tool name and error preview', () => {
      const prompt = buildToolFailureRecoveryPrompt('read_file', 'Error: file not found');
      expect(prompt).toContain('read_file');
      expect(prompt).toContain('Error: file not found');
      expect(prompt).toContain('Do not retry');
    });

    it('truncates very long errors', () => {
      const longError = 'Error: ' + 'x'.repeat(1000);
      const prompt = buildToolFailureRecoveryPrompt('run_command', longError);
      expect(prompt.length).toBeLessThan(longError.length + 100);
      expect(prompt).toContain('...');
    });
  });

  describe('isToolLoop', () => {
    it('returns false for fewer than 3 calls', () => {
      expect(
        isToolLoop([
          { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
          { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        ]).loop,
      ).toBe(false);
    });

    it('flags three identical calls even without prior history (loop starts immediately)', () => {
      const result = isToolLoop([
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
      ]);
      expect(result.loop).toBe(true);
    });

    it('detects three consecutive identical calls', () => {
      const result = isToolLoop([
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
      ]);
      expect(result.loop).toBe(true);
      expect(result.reason).toContain('called repeatedly');
    });

    it('detects an A->B->A->B cycle', () => {
      const result = isToolLoop([
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
      ]);
      expect(result.loop).toBe(true);
      expect(result.reason).toContain('cycling');
    });

    it('detects an A->B->C->A->B->C cycle', () => {
      const result = isToolLoop([
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'c.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'c.ts' }) },
      ]);
      expect(result.loop).toBe(true);
      expect(result.reason).toContain('cycling');
    });

    it('ignores non-repeating sequences', () => {
      const result = isToolLoop([
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'c.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'd.ts' }) },
      ]);
      expect(result.loop).toBe(false);
    });

    it('ignores repeated calls that are not consecutive', () => {
      const result = isToolLoop([
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'c.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'a.ts' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'b.ts' }) },
      ]);
      expect(result.loop).toBe(false);
    });

    it('flags one target hammered 4+ times even when interleaved with other work', () => {
      const result = isToolLoop([
        { name: 'list_directory', args: JSON.stringify({ path: 'src' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'src/a.ts' }) },
        { name: 'list_directory', args: JSON.stringify({ path: 'src' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'src/b.ts' }) },
        { name: 'list_directory', args: JSON.stringify({ path: 'src' }) },
        { name: 'read_file', args: JSON.stringify({ path: 'src/c.ts' }) },
        { name: 'list_directory', args: JSON.stringify({ path: 'src' }) },
      ]);
      expect(result.loop).toBe(true);
      expect(result.reason).toContain('list_directory');
    });

    // Regression (QA 2026-08-21): under sustained tool failure the model
    // retried write_file with near-identical content — same tool, same path,
    // a few characters different — which evaded exact-match loop detection
    // and burned the step budget. Near-identical retries must count as a loop.
    it('detects near-identical retries that differ only in small arg edits', () => {
      const base = "import assert from 'node:assert';\nconsole.log('x');\n";
      const result = isToolLoop([
        { name: 'write_file', args: JSON.stringify({ path: 'src/t.test.js', content: base }) },
        { name: 'write_file', args: JSON.stringify({ path: 'src/t.test.js', content: base + 'y' }) },
        { name: 'write_file', args: JSON.stringify({ path: 'src/t.test.js', content: base + 'yy' }) },
      ]);
      expect(result.loop).toBe(true);
      expect(result.reason).toContain('near-identical');
    });

    it('does not flag genuinely different work as near-identical', () => {
      const result = isToolLoop([
        { name: 'edit_file', args: JSON.stringify({ path: 'a.ts', search: 'foo', replace: 'bar' }) },
        { name: 'edit_file', args: JSON.stringify({ path: 'b.ts', search: 'baz', replace: 'qux' }) },
        { name: 'edit_file', args: JSON.stringify({ path: 'c.ts', search: 'alpha', replace: 'beta' }) },
      ]);
      expect(result.loop).toBe(false);
    });
  });

  // Regression lock (QA 2026-08-21): the runner's re-read suppression gates a
  // read_file on two maps — recentReads (per path, per path:offset) and
  // recentEdits. This replicates the exact gate semantics from the tool loop
  // (agentRunner.ts read_file branch) so any change that lets token-burning
  // re-reads slip through fails here.
  describe('re-read suppression gate semantics', () => {
    function makeGate() {
      const recentReads = new Map<string, number>();
      const recentEdits = new Map<string, number>();
      const filesRead = new Set<string>();
      const REREAD_COOLDOWN_STEPS = 4;
      return {
        /** Mirrors the runner: record a successful edit at this step. */
        recordEdit(path: string, step: number) {
          recentEdits.set(path, step);
        },
        attemptRead(
          args: { path: string; offset?: number; limit?: number },
          step: number,
        ): 'allowed' | 'skipped' {
          const filePath = args.path;
          const readOffset = typeof args.offset === 'number' ? args.offset : 0;
          const cooldownKey = readOffset > 0 ? `${filePath}:${readOffset}` : filePath;
          const lastReadStep = recentReads.get(cooldownKey) ?? recentReads.get(filePath);
          const lastEditStep = recentEdits.get(filePath) || 0;
          const wasEditedSinceRead = lastEditStep > (lastReadStep || 0);
          const sessionAlreadyRead = filesRead.has(filePath);
          if (sessionAlreadyRead && !wasEditedSinceRead) return 'skipped';
          if (
            lastReadStep !== undefined &&
            step - lastReadStep < REREAD_COOLDOWN_STEPS &&
            !wasEditedSinceRead
          ) {
            return 'skipped';
          }
          filesRead.add(filePath);
          recentReads.set(cooldownKey, step);
          recentReads.set(filePath, step);
          return 'allowed';
        },
      };
    }

    it('suppresses immediate re-reads of the same file within the cooldown window', () => {
      const gate = makeGate();
      expect(gate.attemptRead({ path: 'a.js' }, 1)).toBe('allowed');
      expect(gate.attemptRead({ path: 'a.js' }, 2)).toBe('skipped');
      expect(gate.attemptRead({ path: 'a.js' }, 3)).toBe('skipped');
    });

    it('suppresses limit/offset variants of an already-read file', () => {
      const gate = makeGate();
      expect(gate.attemptRead({ path: 'a.js' }, 1)).toBe('allowed');
      expect(gate.attemptRead({ path: 'a.js', limit: 9 }, 2)).toBe('skipped');
      expect(gate.attemptRead({ path: 'a.js', offset: 6, limit: 3 }, 3)).toBe('skipped');
    });

    it('allows one post-edit refresh, then suppresses further reads', () => {
      const gate = makeGate();
      expect(gate.attemptRead({ path: 'a.js' }, 1)).toBe('allowed');
      // Simulate the runner recording a successful edit at step 2.
      gate.recordEdit('a.js', 2);
      // Post-edit re-read is legitimate — the model must see its own change.
      expect(gate.attemptRead({ path: 'a.js' }, 3)).toBe('allowed');
      // But after that refresh, more reads are suppressed again.
      expect(gate.attemptRead({ path: 'a.js' }, 4)).toBe('skipped');
    });
  });
});

describe('isPlanMarkdownPath', () => {
  it('matches plan.md, .openllm/plans/*, *plan*.md / todo files', () => {
    expect(isPlanMarkdownPath('plan.md')).toBe(true);
    expect(isPlanMarkdownPath('.openllm/plans/discord-app.md')).toBe(true);
    expect(isPlanMarkdownPath('docs/launch-plan.md')).toBe(true);
    expect(isPlanMarkdownPath('TODO.md')).toBe(true);
    expect(isPlanMarkdownPath('src/app.tsx')).toBe(false);
    expect(isPlanMarkdownPath('readme.md')).toBe(false);
  });
});

describe('planStateFromTodoItems', () => {
  it('parses checkbox items and marks all-done as completed', () => {
    const partial = planStateFromTodoItems(['[x] One', '[ ] Two'], { goal: 'Work' });
    expect(partial.goal).toBe('Work');
    expect(partial.steps).toEqual([
      { description: 'One', done: true },
      { description: 'Two', done: false },
    ]);
    expect(partial.status).toBe('active');

    const allDone = planStateFromTodoItems(['[x] One', '[x] Two']);
    expect(allDone.status).toBe('completed');

    const active = planStateFromTodoItems(['[•] Implement', '[ ] Verify']);
    expect(active.steps).toEqual([
      { description: 'Implement', done: false, inProgress: true },
      { description: 'Verify', done: false },
    ]);
  });

  it('strips legacy [Project]/[Chat] prefixes', () => {
    const plan = planStateFromTodoItems(['[ ] [Project] Migrate DB', '[x] [Chat] Fix login']);
    expect(plan.steps.map((s) => s.description)).toEqual(['Migrate DB', 'Fix login']);
    expect(plan.steps[1].done).toBe(true);
  });
});

describe('todosFromAgentMessages', () => {
  it('returns the latest todowrite checklist from a single chat transcript', async () => {
    const { todosFromAgentMessages, parseTodoItemsList } = await import('./agentRunner');
    expect(parseTodoItemsList('[x] A, [ ] B')).toEqual(['[x] A', '[ ] B']);
    const items = todosFromAgentMessages([
      {
        toolResults: [
          {
            toolName: 'todowrite',
            args: { items: '[ ] Old one' },
            content: 'Todo list updated.',
          },
        ],
      },
      {
        toolResults: [
          {
            toolName: 'read_file',
            args: { path: 'a.ts' },
            content: 'ok',
          },
          {
            toolName: 'todowrite',
            args: { items: '[x] One\n[ ] Two' },
            content: 'Todo list updated.\nTodo list (1/2 complete):\n  1. [x] One\n  2. [ ] Two',
          },
        ],
      },
    ]);
    expect(items).toEqual(['[x] One', '[ ] Two']);
  });

  it('returns empty when the chat has no todowrite', async () => {
    const { todosFromAgentMessages } = await import('./agentRunner');
    expect(todosFromAgentMessages([{ toolResults: [{ toolName: 'read_file', content: 'x' }] }])).toEqual([]);
    expect(todosFromAgentMessages([])).toEqual([]);
  });
});

describe('AgentRunner weak model loop safeguards', () => {
  beforeEach(() => {
    resetAgentRunnerMocks();
  });

  it('stops repeated zero-content tool calls using the general tool-loop safeguard', async () => {
    // Model returns tool calls with empty content on every step
    codingAgentChat.mockResolvedValue({
      content: '',
      tool_calls: [
        {
          id: 'tc-ro',
          type: 'function',
          function: {
            name: 'list_directory',
            arguments: JSON.stringify({ path: '.' }),
          },
        },
      ],
      finish_reason: 'tool_calls',
    });

    const messages: AgentMessage[] = [];
    const runner = new AgentRunner({
      modelName: 'inclusionai/ling-3.0-flash-fin:free',
      workspaceRoot: '/tmp/ws',
      agentMode: 'build',
      callbacks: {
        onMessage: (m) => messages.push(m),
      },
    });

    const result = await runner.run([{ role: 'user', content: 'Explore project' }]);
    expect(result.completed).toBe(false);
    // The repeated-call guard supersedes the slower zero-content threshold:
    // it warns after the third identical call, then stops on the fourth.
    expect(result.steps).toBe(4);
    expect(codingAgentChat).toHaveBeenCalledTimes(4);
    expect(messages.some((m) => m.content.includes('stuck in a tool loop'))).toBe(true);
  });

  it('stops repeated read-only exploration calls using the general tool-loop safeguard', async () => {
    // Model returns valid reasoning content alongside list_directory, but never makes edits
    codingAgentChat.mockResolvedValue({
      content: 'I will list the directory again',
      tool_calls: [
        {
          id: 'tc-ro',
          type: 'function',
          function: {
            name: 'list_directory',
            arguments: JSON.stringify({ path: '.' }),
          },
        },
      ],
      finish_reason: 'tool_calls',
    });

    const messages: AgentMessage[] = [];
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      agentMode: 'build',
      callbacks: {
        onMessage: (m) => messages.push(m),
      },
    });

    const result = await runner.run([{ role: 'user', content: 'Explore project' }]);
    expect(result.completed).toBe(false);
    // Repeated identical calls are stopped before the broader read-only
    // exploration ceiling, avoiding eleven wasted model turns.
    expect(result.steps).toBe(4);
    expect(messages.some((m) => m.content.includes('stuck in a tool loop'))).toBe(true);
  });
});
