import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { AgentChatPanel, type AgentChatPanelHandle } from './AgentChatPanel';
import { AgentRunner } from '../../lib/coding/agentRunner';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { AgentRunnerOptions, ApprovalRequestPayload } from '../../lib/coding/agentRunner';
import type { AgentMessage, PendingEdit, ChatSession } from '../../lib/coding/types';
import { resolveProjectRules } from '../../lib/coding/rules';

const categorizedModels: CategorizedModels = {
  local: ['qwen2.5-coder'],
  openrouter: [],
  openai: [],
  claude: [],
};

const mockStore = vi.hoisted(() => {
  const state: Record<string, unknown> = {
    activeFile: null,
    editorSelection: '',
    openRouterApiKey: '',
    claudeApiKey: '',
    openAiApiKey: '',
    lspEnabled: false,
    setLspEnabled: vi.fn(),
    customAgents: [],
    loadCustomAgents: vi.fn().mockResolvedValue(undefined),
    optimizationSettings: null,
    recordAgentTurnChanges: vi.fn(),
    clearAgentTurnChanges: vi.fn(),
    setUpgradeBanner: vi.fn(),
  };
  return state;
});

vi.mock('../../store/appStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector(mockStore),
}));

const mockCodingTauri = vi.hoisted(() => ({
  readWorkspaceFile: vi.fn().mockResolvedValue(''),
  listWorkspaceFiles: vi.fn().mockResolvedValue([]),
  createAgentSession: vi.fn().mockResolvedValue({
    id: 'session-1',
    title: 'New Chat',
    model_name: 'qwen2.5-coder',
    workspace_root: '/workspace',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }),
  listAgentSessions: vi.fn().mockResolvedValue([]),
  getAgentMessages: vi.fn().mockResolvedValue([]),
  saveAgentMessage: vi.fn().mockResolvedValue(undefined),
  renameAgentSession: vi.fn().mockResolvedValue(undefined),
  deleteAgentSession: vi.fn().mockResolvedValue(undefined),
  globSearch: vi.fn().mockResolvedValue([]),
  lspDocumentSymbols: vi.fn().mockResolvedValue([]),
  searchCode: vi.fn().mockResolvedValue([]),
  lspWorkspaceSymbols: vi.fn().mockResolvedValue([]),
  runGitCommand: vi.fn().mockResolvedValue(''),
  truncateAgentSessionMessages: vi.fn().mockResolvedValue(undefined),
  agentLog: vi.fn().mockResolvedValue(undefined),
  logFlow: vi.fn(),
  mcpStartServer: vi.fn().mockResolvedValue(undefined),
  codingAgentChat: vi.fn().mockResolvedValue({
    content: 'Done',
    tool_calls: [],
    finish_reason: 'stop',
  }),
}));

vi.mock('../../lib/coding/tauri', () => mockCodingTauri);

vi.mock('../../lib/tauri', () => ({
  stopChatGeneration: vi.fn().mockResolvedValue(undefined),
}));

// Capture registered backend-event handlers so tests can drive `agent-token`
// (and `chat-tool-delta`) into the component the way the Rust side does.
const mockEventHandlers = vi.hoisted(
  () => new Map<string, Array<(event: { payload: unknown }) => void>>(),
);

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((eventName: string, handler: (event: { payload: unknown }) => void) => {
    const handlers = mockEventHandlers.get(eventName) ?? [];
    handlers.push(handler);
    mockEventHandlers.set(eventName, handlers);
    // Faithful unsubscribe: drop this handler so an unmounted listener cannot
    // receive later events.
    return Promise.resolve(() => {
      const current = mockEventHandlers.get(eventName);
      if (!current) return;
      const index = current.indexOf(handler);
      if (index >= 0) current.splice(index, 1);
    });
  }),
}));

vi.mock('streamdown', () => ({
  Streamdown: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('../../lib/coding/permissions', () => ({
  loadPermissions: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../lib/coding/rules', () => ({
  resolveProjectRules: vi.fn().mockResolvedValue({
    workspaceRules: '',
    globalRules: '',
    truncated: false,
    tokenBudget: 100000,
    safetyPolicy: { boundaries: [], untrustedSources: [], requireApprovalFor: [] },
  }),
}));

vi.mock('../../lib/coding/skills', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/skills')>('../../lib/coding/skills');
  return {
    ...actual,
    // Keep the real detection/formatting logic (implicit invocation tests
    // assert on it); stub only the IO-touching discovery entry points.
    discoverSkills: vi.fn().mockResolvedValue([]),
    loadAgentSkills: vi.fn().mockResolvedValue([]),
    formatSkillDefinitions: vi.fn().mockReturnValue(''),
  };
});

vi.mock('../../lib/coding/toolCallParser', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/toolCallParser')>('../../lib/coding/toolCallParser');
  return {
    ...actual,
    parseToolCallsFromResponse: vi.fn().mockReturnValue([]),
    findBalancedEnd: vi.fn().mockReturnValue(-1),
  };
});

vi.mock('../../lib/coding/tools', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tools')>('../../lib/coding/tools');
  return {
    ...actual,
    getToolsForModel: vi.fn().mockResolvedValue([]),
    buildToolsSystemMessage: vi.fn().mockReturnValue(''),
    buildMcpToolsSystemMessage: vi.fn().mockReturnValue(''),
  };
});

vi.mock('../../lib/coding/projectDetector', () => ({
  detectProjectContext: vi.fn().mockResolvedValue({}),
  buildProjectContextPrompt: vi.fn().mockReturnValue(''),
}));

vi.mock('../../lib/coding/environment', () => ({
  captureEnvironment: vi.fn().mockResolvedValue({}),
  buildEnvBlock: vi.fn().mockReturnValue(''),
}));

vi.mock('../../lib/coding/codebaseIndex', () => ({
  getOrBuildCodebaseIndex: vi.fn().mockResolvedValue({}),
  getCachedCodebaseIndex: vi.fn().mockReturnValue(null),
  formatCodebaseMap: vi.fn().mockReturnValue(''),
  clearCodebaseIndexCache: vi.fn(),
}));

vi.mock('../../lib/coding/memory', () => ({
  loadMemory: vi.fn().mockResolvedValue([]),
  updateMemory: vi.fn().mockResolvedValue(undefined),
  formatMemoryBlock: vi.fn().mockReturnValue(''),
}));

vi.mock('../../lib/coding/mentions', () => ({
  detectMentionTrigger: vi.fn().mockReturnValue(null),
  insertMention: vi.fn().mockImplementation((text: string) => text),
  resolveMentions: vi.fn().mockImplementation((text: string) => Promise.resolve(text)),
  fetchMentionSuggestions: vi.fn().mockResolvedValue([]),
  suggestionLabel: vi.fn().mockReturnValue(''),
}));

vi.mock('../../lib/coding/planner', () => ({
  generatePlan: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../lib/coding/agentConstants', () => ({
  PLAN_PROMPT: '',
  EFFECTIVE_CTX: 20480,
  DEFAULT_EFFECTIVE_CTX: 20480,
  // L1 auto-continue ceiling passed to AgentRunner by the panel.
  AUTO_CONTINUE_STEPS: 300,
}));

vi.mock('../AgentTab/PlanPanel', () => ({
  parsePlanFromMarkdown: vi.fn().mockReturnValue(null),
}));

vi.mock('../../lib/coding/prompts', () => ({
  getSystemPromptForModel: vi.fn().mockReturnValue('system'),
}));

// Track approved commands so the test can assert execution.
const approvedCommands: string[] = [];

const mockToolExecutor = vi.hoisted(() => {
  return {
    setPlanMode: vi.fn(),
    setAvailableSkills: vi.fn(),
    setTrustLevel: vi.fn(),
    setSessionId: vi.fn(),
    setCustomAgents: vi.fn(),
    setRuntimeCtx: vi.fn(),
    setModelName: vi.fn(),
    setApiKey: vi.fn(),
    setAbortSignal: vi.fn(),
    setLspEnabled: vi.fn(),
    setRunId: vi.fn(),
    killOwnedProcesses: vi.fn().mockResolvedValue(0),
    beginStep: vi.fn(),
    endStep: vi.fn(),
    rollbackStep: vi.fn().mockResolvedValue(0),
    executeToolWithLimits: vi.fn().mockResolvedValue({ result: 'OK: mock result' }),
    runApprovedCommand: vi.fn().mockImplementation(async (command: string) => {
      approvedCommands.push(command);
      return `output: ${command}`;
    }),
    runApprovedFileOperation: vi.fn().mockResolvedValue('mock file operation'),
    executeToolWithPermission: vi.fn().mockResolvedValue({ result: 'OK: mock approved tool result' }),
    getPendingEdits: vi.fn().mockReturnValue([]),
    getAllEdits: vi.fn().mockReturnValue([]),
    getTodos: vi.fn().mockReturnValue([]),
    setTodos: vi.fn(),
    setStepNumber: vi.fn(),
  };
});

vi.mock('../../lib/coding/toolExecutor', () => {
  function MockToolExecutor() {
    return mockToolExecutor;
  }
  return { ToolExecutor: MockToolExecutor };
});

// Simulated AgentRunner that requests approval for a run_command tool call,
// then executes the command after the callback resolves.
const capturedCallbacks: { onNeedsApproval?: (request: ApprovalRequestPayload) => Promise<boolean> } = {};

// The simulated runner records the initialMessages it receives so tests can
// assert on the exact prompt the real loop would have sent to the model.
const capturedRuns: Array<unknown[]> = [];
const capturedRunnerOptions: AgentRunnerOptions[] = [];

// Seeded rewind store for the per-message rewind test: a point for the first
// user message of session-1, a captured listener list so the test can drive
// the panel's refresh, and a controllable rewindToPoint.
const mockRewind = vi.hoisted(() => {
  const rewindPoint = {
    id: 'rw-1',
    sessionId: 'session-1',
    messageIndex: 0,
    label: 'run the tests',
    timestamp: new Date().toISOString(),
    checkpoint: { type: 'git' as const, stashRef: 'abc123', message: 'run the tests', timestamp: new Date().toISOString() },
  };
  return {
    listeners: [] as Array<() => void>,
    rewindPoint,
    rewindToPoint: vi.fn(),
  };
});

vi.mock('../../lib/coding/rewindStore', () => ({
  listRewindPoints: (sid: string) => (sid === 'session-1' ? [mockRewind.rewindPoint] : []),
  subscribeRewindStore: (l: () => void) => {
    mockRewind.listeners.push(l);
    return () => {};
  },
  rewindToPoint: mockRewind.rewindToPoint,
  createRewindPoint: vi.fn().mockResolvedValue(null),
  countRewindPoints: vi.fn(() => 0),
  clearRewindPoints: vi.fn(),
}));

vi.mock('../../lib/coding/agentRunner', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/agentRunner')>('../../lib/coding/agentRunner');
  return {
    ...actual,
    AgentRunner: class MockAgentRunner {
      private options: AgentRunnerOptions;

      constructor(options: AgentRunnerOptions) {
        this.options = options;
        capturedRunnerOptions.push(options);
      }

      async run(initialMessages: unknown[]): Promise<{ completed: boolean; steps: number; pendingEdits: PendingEdit[]; summary?: string }> {
        capturedRuns.push(initialMessages);
        const runNumber = capturedRuns.length;
        const { callbacks, executor } = this.options;

        callbacks?.onPhase?.('explore');
        callbacks?.onStep?.(1);
        callbacks?.onStreaming?.(true, '');

        // Simulate a run_command tool call pending approval.
        const toolCallId = 'tc-run-1';
        callbacks?.onToolDelta?.([
          {
            id: toolCallId,
            tool: 'run_command',
            args: { command: 'npm test' },
            status: 'pending',
          } satisfies import('../../lib/coding/agentRunner').ToolCall,
        ]);

        const payload: ApprovalRequestPayload = {
          toolName: 'run_command',
          args: { command: 'npm test' },
          command: 'npm test',
          toolCallId,
        };

        const approved = (await callbacks?.onNeedsApproval?.(payload)) ?? false;

        if (approved && executor) {
          const output = await executor.runApprovedCommand('npm test');
          const toolMessage: AgentMessage = {
            id: `msg-tool-${runNumber}`,
            role: 'tool',
            content: String(output),
            createdAt: new Date().toISOString(),
            tool_call_id: toolCallId,
          };
          callbacks?.onMessage?.(toolMessage);
        } else {
          const toolMessage: AgentMessage = {
            id: `msg-tool-${runNumber}`,
            role: 'tool',
            content: 'Command skipped by user',
            createdAt: new Date().toISOString(),
            tool_call_id: toolCallId,
          };
          callbacks?.onMessage?.(toolMessage);
        }

        callbacks?.onStreaming?.(false, '');

        const assistantMessage: AgentMessage = {
          id: `msg-assistant-${runNumber}`,
          role: 'assistant',
          content: 'Done after command',
          createdAt: new Date().toISOString(),
        };
        callbacks?.onMessage?.(assistantMessage);

        return { completed: true, steps: 1, pendingEdits: [], summary: 'Done after command' };
      }
    },
  };
});

function renderPanel(
  props: Partial<Parameters<typeof AgentChatPanel>[0]> = {},
  ref?: React.Ref<AgentChatPanelHandle>,
) {
  const defaultProps = {
    workspaceRoot: '/workspace',
    categorizedModels,
    pendingEdits: [],
    onAcceptEdit: vi.fn(),
    onRejectEdit: vi.fn(),
    onEditsUpdate: vi.fn(),
    onFileSelect: vi.fn(),
    onFileExplorerRefresh: vi.fn(),
  };
  return render(<AgentChatPanel ref={ref} {...defaultProps} {...props} />);
}

describe('AgentChatPanel controlled sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
  });

  afterEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
  });

  it('does not load or create DB sessions when controlled', async () => {
    renderPanel({
      disableInternalSessionLoad: true,
      sessions: [],
      activeSessionId: null,
      selectedModel: 'qwen2.5-coder',
    });

    // Give any effects a tick to fire.
    await act(async () => Promise.resolve());

    expect(mockCodingTauri.listAgentSessions).not.toHaveBeenCalled();
    expect(mockCodingTauri.createAgentSession).not.toHaveBeenCalled();
  });

  it('propagates a newly created session via onSessionsChange when controlled', async () => {
    const user = userEvent.setup();
    const onSessionsChange = vi.fn();

    renderPanel({
      disableInternalSessionLoad: true,
      sessions: [],
      activeSessionId: null,
      selectedModel: 'qwen2.5-coder',
      onSessionsChange,
    });

    const newBtn = await screen.findByTestId('agent-new-session-btn');
    await user.click(newBtn);

    await waitFor(() => {
      expect(onSessionsChange).toHaveBeenCalled();
    });

    const lastCall = onSessionsChange.mock.calls.at(-1)![0];
    expect(lastCall).toHaveLength(1);
    expect(lastCall[0].title).toBe('New Chat');
  });

  it.each([true, false])('keeps the promoted session and reply when token events arrive: %s', async (streamTokens) => {
    const ref = React.createRef<AgentChatPanelHandle>();
    const onReady = vi.fn();
    let latestSessions: ChatSession[] = [];
    let finishRun!: () => void;
    const run = vi.spyOn(AgentRunner.prototype, 'run').mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finishRun = resolve; });
      return { completed: true, steps: 1, pendingEdits: [] };
    });
    function Harness() {
      const [sessions, setSessions] = React.useState<ChatSession[]>([{
        id: 'temp-send', title: 'New Chat', messages: [], modelName: 'qwen2.5-coder',
        createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(),
      }]);
      const [activeId, setActiveId] = React.useState<string | null>('temp-send');
      latestSessions = sessions;
      return <AgentChatPanel
        ref={ref}
        workspaceRoot="/workspace"
        categorizedModels={categorizedModels}
        pendingEdits={[]}
        onAcceptEdit={vi.fn()}
        onRejectEdit={vi.fn()}
        onEditsUpdate={vi.fn()}
        onFileSelect={vi.fn()}
        onFileExplorerRefresh={vi.fn()}
        minimal
        disableInternalSessionLoad
        sessions={sessions}
        activeSessionId={activeId}
        onSessionsChange={setSessions}
        onActiveSessionChange={setActiveId}
        selectedModel="qwen2.5-coder"
        onReady={onReady}
      />;
    }
    try {
      render(<Harness />);
      await waitFor(() => expect(onReady).toHaveBeenLastCalledWith(true));
      const panel = screen.getByTestId('agent-messages');
      act(() => ref.current?.sendMessage('hello from the composer'));
      await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      const options = capturedRunnerOptions.at(-1)!;
      expect(options.sessionId).toBe('session-1');
      expect(mockCodingTauri.createAgentSession).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('agent-messages')).toBe(panel);
      expect(screen.getAllByTestId('agent-message-user')).toHaveLength(1);

      act(() => {
        options.callbacks?.onUsage?.({ promptTokens: 10, completionTokens: 5 });
        options.callbacks?.onMessage?.({
          id: 'tool-batched', role: 'tool', content: 'batched tool result',
          createdAt: new Date().toISOString(),
        });
        options.callbacks?.onMessage?.({
          id: 'tool-batched-2', role: 'tool', content: 'second batched tool result',
          createdAt: new Date().toISOString(),
        });
        options.callbacks?.onStreaming?.(true, streamTokens ? 'partial reply' : '');
        options.callbacks?.onMessage?.({
          id: 'assistant-final', role: 'assistant', content: 'reply from the deferred run',
          createdAt: new Date().toISOString(),
        });
        options.callbacks?.onStreaming?.(false, '');
      });
      await act(async () => { finishRun(); });
      await waitFor(() => expect(screen.getByText('reply from the deferred run')).toBeInTheDocument());
      expect(latestSessions).toHaveLength(1);
      expect(latestSessions[0].id).toBe('session-1');
      expect(latestSessions[0].messages.map((message) => message.content)).toEqual([
        'hello from the composer', 'batched tool result', 'second batched tool result', 'reply from the deferred run',
      ]);
      expect(latestSessions[0].cumulativeTokens).toBe(15);
      expect(mockCodingTauri.getAgentMessages).not.toHaveBeenCalled();
      expect(options.abortSignal?.aborted).toBe(false);
    } finally {
      finishRun?.();
      run.mockRestore();
    }
  });

  it('surfaces a license gate error as the upgrade banner, not a session error', async () => {
    const user = userEvent.setup();
    const onDbError = vi.fn();

    // P1-3: when the backend enforces gating (OPENLLM_ENFORCE_GATING=1) a
    // Free-tier user hitting the session cap gets this Rust error; the panel
    // must open the upgrade modal and NOT treat it as a chat failure.
    mockCodingTauri.createAgentSession.mockRejectedValue(
      new Error("You've used all 3 agent sessions this month. Upgrade to Pro for unlimited sessions."),
    );

    // Uncontrolled mode (same seam as the implicit-skill test): the panel
    // lazy-materializes a temp session on first send â†’ createAgentSession
    // rejects with the gate error â†’ setUpgradeBanner must fire.
    renderPanel({
      selectedModel: 'qwen2.5-coder',
      onDbError,
    });

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'hello');
    await user.click(screen.getByTestId('agent-send-btn'));

    await waitFor(() => {
      expect(mockStore.setUpgradeBanner).toHaveBeenCalledWith('agent_sessions');
    });
    // The gate must not surface as a generic DB/chat error toast.
    expect(onDbError).not.toHaveBeenCalled();
    // Restore the default so later tests are unaffected.
    mockCodingTauri.createAgentSession.mockReset();
    mockCodingTauri.createAgentSession.mockResolvedValue({
      id: 'session-1',
      title: 'New Chat',
      model_name: 'qwen2.5-coder',
      workspace_root: '/workspace',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  });
});

describe('AgentChatPanel build-mode command approval flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
  });

  it('renders approval UI for a build-mode run_command and executes after Allow', async () => {
    const user = userEvent.setup();
    const onEditsUpdate = vi.fn();

    renderPanel({
      externalAgentMode: 'build',
      selectedModel: 'qwen2.5-coder',
      onEditsUpdate,
      approvalMode: 'ask',
    });

    // Wait for the panel to load the default session and render the input.
    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'run the tests');

    const sendButton = screen.getByTestId('agent-send-btn');
    await user.click(sendButton);

    // The approval dialog should appear with the command text.
    const approvalDialog = await screen.findByTestId('approval-dialog');
    expect(approvalDialog).toBeInTheDocument();
    expect(approvalDialog.textContent).toContain('npm test');

    // Click the Allow button.
    const allowButton = screen.getByRole('button', { name: /^Allow once$/i });
    await user.click(allowButton);

    // The command should have been executed via the executor.
    await waitFor(() => {
      expect(mockToolExecutor.runApprovedCommand).toHaveBeenCalledWith('npm test');
      expect(approvedCommands).toContain('npm test');
    });

    // The result message should appear in the chat.
    await waitFor(() => {
      expect(screen.getByText(/output: npm test/i)).toBeInTheDocument();
    });

    // The approval UI should be dismissed after allowing.
    await waitFor(() => {
      expect(screen.queryByTestId('approval-dialog')).not.toBeInTheDocument();
    });
  });

  it('asks approval by default (no approvalMode prop) in build mode', async () => {
    const user = userEvent.setup();

    renderPanel({
      externalAgentMode: 'build',
      selectedModel: 'qwen2.5-coder',
    });

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'run the tests');
    await user.click(screen.getByTestId('agent-send-btn'));

    // Default must be ask, not auto-approve: the dialog appears unprompted.
    const approvalDialog = await screen.findByTestId('approval-dialog');
    expect(approvalDialog).toBeInTheDocument();
  });

  it('keeps auto-approve session state for later turns in the same session', async () => {
    const user = userEvent.setup();

    renderPanel({
      externalAgentMode: 'build',
      selectedModel: 'qwen2.5-coder',
      approvalMode: 'ask',
    });

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'run the first command');
    await user.click(screen.getByTestId('agent-send-btn'));
    await screen.findByTestId('approval-dialog');
    await user.click(screen.getAllByRole('button', { name: /Auto-approve session/i })[0]);
    await screen.findByText(/Done after command/i);

    await user.type(input, 'run the second command');
    await user.click(screen.getByTestId('agent-send-btn'));

    await waitFor(() => {
      expect(mockToolExecutor.runApprovedCommand).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId('approval-dialog')).not.toBeInTheDocument();
  });
});

describe('AgentChatPanel checkpoint lifecycle guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
    mockRewind.listeners.length = 0;
    mockRewind.rewindToPoint.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockRewind.listeners.length = 0;
  });

  it('does not checkpoint or rewind while a run owns the workspace', async () => {
    const user = userEvent.setup();
    const panelRef = React.createRef<AgentChatPanelHandle>();

    renderPanel({
      externalAgentMode: 'build',
      selectedModel: 'qwen2.5-coder',
      approvalMode: 'ask',
    }, panelRef);

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'run while guarding history');
    await user.click(screen.getByTestId('agent-send-btn'));
    await screen.findByTestId('approval-dialog');

    let checkpointCreated: boolean | undefined;
    let rewindResult: { success: boolean; error?: string } | undefined;
    await act(async () => {
      checkpointCreated = await panelRef.current?.createCheckpointNow();
      rewindResult = await panelRef.current?.rewindTo('rw-1');
    });
    expect(checkpointCreated).toBe(false);
    expect(rewindResult).toEqual({
      success: false,
      error: 'Stop the active agent before rewinding or creating a checkpoint.',
    });
    expect(mockRewind.rewindToPoint).not.toHaveBeenCalled();

    await user.click(screen.getAllByRole('button', { name: /Skip/i })[0]);
  });
});

describe('AgentChatPanel per-message rewind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
    mockRewind.listeners.length = 0;
    mockRewind.rewindToPoint.mockReset();
    mockRewind.rewindToPoint.mockResolvedValue({ success: true, point: mockRewind.rewindPoint });
  });

  afterEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockRewind.listeners.length = 0;
  });

  it('shows a rewind button on the user message and rewinds on click', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    renderPanel({
      externalAgentMode: 'build',
      selectedModel: 'qwen2.5-coder',
      approvalMode: 'ask',
    });

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'run the tests');
    await user.click(screen.getByTestId('agent-send-btn'));

    const approvalDialog = await screen.findByTestId('approval-dialog');
    await user.click(screen.getByRole('button', { name: /^Allow once$/i }));
    await screen.findByText(/Done after command/i);

    // Session-1 is now active with the user message at index 0. Drive the
    // panel's rewind-store refresh so it picks up the seeded point.
    act(() => {
      mockRewind.listeners.forEach((l) => l());
    });

    const rewindBtn = screen.getByRole('button', { name: /rewind to before this message/i });
    await user.click(rewindBtn);

    expect(mockRewind.rewindToPoint).toHaveBeenCalledWith('/workspace', 'session-1', 'rw-1');
    // Conversation truncated back to before the user message â€” the user
    // bubble must be gone (the session tab title may still contain the text).
    await waitFor(() => {
      expect(screen.queryByTestId('agent-message-user')).not.toBeInTheDocument();
    });
  });
});

describe('AgentChatPanel prep failure recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
  });

  it('does not stay stuck on "Preparing contextâ€¦" when prep fails', async () => {
    const user = userEvent.setup();
    // Rules is the ONE prep leg that used to have no .catch() â€” a rejection
    // there poisoned the whole prep Promise.all, left isStreaming true and
    // "Preparing contextâ€¦" pinned forever, and blocked every later send.
    vi.mocked(resolveProjectRules).mockRejectedValueOnce(new Error('rules read failed'));

    renderPanel({
      externalAgentMode: 'build',
      selectedModel: 'qwen2.5-coder',
      approvalMode: 'ask',
    });

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'run the tests');
    await user.click(screen.getByTestId('agent-send-btn'));

    // The request must get PAST prep (a rules failure is non-fatal â€” the run
    // proceeds without rules) and reach the approval gate. If prep hangs, the
    // approval dialog never appears and this findBy times out.
    const approvalDialog = await screen.findByTestId('approval-dialog', {}, { timeout: 5000 });
    expect(approvalDialog.textContent).toContain('npm test');
    await user.click(screen.getByRole('button', { name: /^Allow once$/i }));

    // The run completes â€” the streaming indicator goes away instead of
    // pinning "Preparing contextâ€¦" forever, and the mock runner's final
    // assistant message lands in the chat.
    await waitFor(() => {
      expect(screen.queryByTestId('agent-streaming')).not.toBeInTheDocument();
    }, { timeout: 15000 });
    expect(await screen.findByText(/Done after command/i, {}, { timeout: 5000 })).toBeInTheDocument();
  });
});

describe('AgentChatPanel message loading (pagination + error handling)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
  });

  it('fetches the current 80-message page and shows a load error with retry on failure', async () => {
    mockCodingTauri.getAgentMessages.mockRejectedValue(new Error('db is locked'));

    renderPanel({
      sessions: [{ id: 'sess-a', title: 'Old', messages: [], modelName: 'qwen2.5-coder', createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString() }],
      activeSessionId: 'sess-a',
      selectedModel: 'qwen2.5-coder',
    });

    // It should have attempted a bounded page fetch, not the whole history.
    await waitFor(() => {
      expect(mockCodingTauri.getAgentMessages).toHaveBeenCalledWith('sess-a', expect.objectContaining({ limit: 80 }));
    });

    // The spinner must clear (never stuck) and an error card with Retry appears.
    await waitFor(() => {
      expect(screen.getByText(/Couldn't load this conversation/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    expect(screen.queryByText(/Loading conversation/i)).not.toBeInTheDocument();
  });

  it('loads the latest 80 messages then loads an older page on scroll-up', async () => {
    const lastPage = Array.from({ length: 80 }, (_, i) => ({
      id: `m-${i}`,
      session_id: 'sess-b',
      role: 'user',
      content: `msg ${i}`,
      tool_calls_json: null,
      created_at: new Date(Date.now() + i * 1000).toISOString(),
    }));
    const olderPage = Array.from({ length: 10 }, (_, i) => ({
      id: `o-${i}`,
      session_id: 'sess-b',
      role: 'user',
      content: `old ${i}`,
      tool_calls_json: null,
      created_at: new Date(Date.now() - (90 - i) * 1000).toISOString(),
    }));
    mockCodingTauri.getAgentMessages
      .mockResolvedValueOnce(lastPage) // initial bounded fetch
      .mockResolvedValueOnce(olderPage); // scroll-up fetch

    // Stateful controlled parent: echo onSessionsChange back into the prop so
    // hydrated messages actually render (mirrors how AgentTab owns sessions).
    function Harness() {
      const [sessions, setSessions] = React.useState<ChatSession[]>([
        { id: 'sess-b', title: 'Paged', messages: [], modelName: 'qwen2.5-coder', createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString() },
      ]);
      return (
        <AgentChatPanel
          workspaceRoot="/workspace"
          categorizedModels={categorizedModels}
          pendingEdits={[]}
          onAcceptEdit={vi.fn()}
          onRejectEdit={vi.fn()}
          onEditsUpdate={vi.fn()}
          onFileSelect={vi.fn()}
          onFileExplorerRefresh={vi.fn()}
          disableInternalSessionLoad
          sessions={sessions}
          activeSessionId="sess-b"
          selectedModel="qwen2.5-coder"
          onSessionsChange={setSessions}
        />
      );
    }
    render(<Harness />);

    // Only the bounded current page is loaded initially.
    await waitFor(() => {
      expect(screen.getByText('msg 79')).toBeInTheDocument();
    });
    expect(mockCodingTauri.getAgentMessages).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('old 0')).not.toBeInTheDocument();

    // Simulate scrolling to the top â†’ triggers loadOlderMessages.
    const container = await screen.findByTestId('agent-messages');
    await act(async () => {
      Object.defineProperty(container, 'scrollTop', { value: 0, writable: true, configurable: true });
      container.dispatchEvent(new Event('scroll'));
    });

    await waitFor(() => {
      expect(mockCodingTauri.getAgentMessages).toHaveBeenCalledTimes(2);
    });
    // Older page should now be prepended into the conversation.
    await waitFor(() => {
      expect(screen.getByText('old 0')).toBeInTheDocument();
    });
  });
});

describe('AgentChatPanel implicit skill invocation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    approvedCommands.length = 0;
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
  });

  it('injects the full skill content into the user message when the skill is named', async () => {
    const user = userEvent.setup();
    const skillsModule = await import('../../lib/coding/skills');
    vi.mocked(skillsModule.loadAgentSkills).mockResolvedValue([
      {
        id: 'code-review',
        name: 'Code Review',
        description: 'Review a diff',
        content: 'Review every diff line.',
        allowImplicitInvocation: true,
        dependencies: [{ type: 'mcp', value: 'filesystem', transport: 'stdio' }],
      },
    ]);
    // The module-level prep cache can hold a stale (empty) skill list for
    // /workspace from earlier tests â€” flush it so this test sees the skill.
    const { clearAgentPrepCache } = await import('../../lib/coding/agentPrepCache');
    clearAgentPrepCache('/workspace');

    renderPanel({ selectedModel: 'qwen2.5-coder' });

    const input = await screen.findByPlaceholderText(/Ask the agent/i);
    await user.type(input, 'please do a code review');
    await user.click(screen.getByTestId('agent-send-btn'));

    // The AgentRunner is mocked in this suite, so the real run loop never
    // reaches the model. The mock captures the initialMessages it received â€”
    // assert the implicit-invocation block is in the user message there.
    await waitFor(() => {
      expect(capturedRuns.length).toBeGreaterThan(0);
    });
    const runMessages = capturedRuns.at(-1) as Array<{ role: string; content: string }>;
    const userMsg = runMessages.find((m) => m.role === 'user');
    expect(userMsg?.content).toContain('<implicitly_invoked_skills>');
    expect(userMsg?.content).toContain('Review every diff line.');

    // The skill declares an MCP dependency â€” the server must be auto-started
    // so its tools are available for the turn.
    await waitFor(() => {
      expect(mockCodingTauri.mcpStartServer).toHaveBeenCalledWith('filesystem', '/workspace');
    });

    // Let the simulated run finish so teardown is clean.
    const allowButton = await screen.findByRole('button', { name: /^Allow once$/i });
    await user.click(allowButton);
    await screen.findByText(/Done after command/i);

    vi.mocked(skillsModule.loadAgentSkills).mockResolvedValue([]);
  });
});

// â”€â”€ agent-token seq handling â”€â”€â”€
// The Rust side restarts `seq` at 1 for every model call, because each agent
// step is its own `coding_agent_chat` invoke (`coding_commands.rs` resets
// `token_count` per call). The panel's duplicate-token filter therefore has to
// reset with it. When it did not, a step that emitted fewer tokens than the
// previous step's highest seq had *every* token dropped as "stale": the stream
// silently lost its opening prose and never cleared the waiting indicator.
describe('AgentChatPanel agent-token seq handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEventHandlers.clear();
    mockCodingTauri.listAgentSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    mockEventHandlers.clear();
  });

  /** Deliver one backend token, then let the 16ms streaming paint throttle run. */
  async function emitToken(payload: { content: string; seq?: number; stream_id?: string }) {
    const handlers = [...(mockEventHandlers.get('agent-token') ?? [])];
    await act(async () => {
      for (const handler of handlers) handler({ payload });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }

  it('keeps tokens from a later model call whose seq restarts at 1', async () => {
    renderPanel({ selectedModel: 'qwen2.5-coder' });
    await act(async () => Promise.resolve());

    // Model call 1 â€” seq climbs to 3.
    await emitToken({ content: 'AAA', seq: 1 });
    await emitToken({ content: 'BBB', seq: 2 });
    await emitToken({ content: 'CCC', seq: 3 });

    await waitFor(() => {
      expect(document.body.textContent).toContain('AAABBBCCC');
    });

    // Model call 2 â€” the backend restarts seq at 1. These tokens must survive;
    // treating seq 1 as "stale" against a max of 3 drops the whole step.
    await emitToken({ content: 'DDD', seq: 1 });

    await waitFor(() => {
      expect(document.body.textContent).toContain('AAABBBCCCDDD');
    });

    // Real prose replaces the waiting indicator rather than sitting behind it.
    expect(screen.queryByTestId('agent-thinking')).not.toBeInTheDocument();
  });

  it('still drops a genuinely duplicated token within one model call', async () => {
    renderPanel({ selectedModel: 'qwen2.5-coder' });
    await act(async () => Promise.resolve());

    await emitToken({ content: 'AAA', seq: 1 });
    await emitToken({ content: 'BBB', seq: 2 });

    // A repeated seq inside the same call is a duplicate â€” the dedupe intent is
    // preserved, so it must not append a second time.
    await emitToken({ content: 'BBB', seq: 2 });

    await waitFor(() => {
      expect(document.body.textContent).toContain('AAABBB');
    });
    expect(document.body.textContent).not.toContain('AAABBBBBB');
  });
});
