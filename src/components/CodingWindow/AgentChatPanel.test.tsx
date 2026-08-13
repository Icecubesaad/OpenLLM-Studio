import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { AgentChatPanel } from './AgentChatPanel';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { AgentRunnerOptions, ApprovalRequestPayload } from '../../lib/coding/agentRunner';
import type { AgentMessage, PendingEdit, ChatSession } from '../../lib/coding/types';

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
  agentLog: vi.fn().mockResolvedValue(undefined),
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

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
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

vi.mock('../../lib/coding/skills', () => ({
  discoverSkills: vi.fn().mockResolvedValue([]),
  loadAgentSkills: vi.fn().mockResolvedValue([]),
  formatSkillDefinitions: vi.fn().mockReturnValue(''),
}));

vi.mock('../../lib/coding/toolCallParser', () => ({
  parseToolCallsFromResponse: vi.fn().mockReturnValue([]),
  findBalancedEnd: vi.fn().mockReturnValue(-1),
}));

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

vi.mock('../../lib/coding/verifyFixLoop', () => ({
  runVerifyFixLoop: vi.fn().mockResolvedValue({ success: true, finalSummary: '' }),
}));

vi.mock('../../lib/coding/planner', () => ({
  generatePlan: vi.fn().mockResolvedValue(null),
  executePlan: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../lib/coding/agentConstants', () => ({
  PLAN_PROMPT: '',
  EFFECTIVE_CTX: 20480,
  DEFAULT_EFFECTIVE_CTX: 20480,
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
    setModelName: vi.fn(),
    setApiKey: vi.fn(),
    setAbortSignal: vi.fn(),
    setLspEnabled: vi.fn(),
    setRunId: vi.fn(),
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

vi.mock('../../lib/coding/agentRunner', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/agentRunner')>('../../lib/coding/agentRunner');
  return {
    ...actual,
    AgentRunner: class MockAgentRunner {
      private options: AgentRunnerOptions;

      constructor(options: AgentRunnerOptions) {
        this.options = options;
      }

      async run(): Promise<{ completed: boolean; steps: number; pendingEdits: PendingEdit[]; summary?: string }> {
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
            id: 'msg-tool-1',
            role: 'tool',
            content: String(output),
            createdAt: new Date().toISOString(),
            tool_call_id: toolCallId,
          };
          callbacks?.onMessage?.(toolMessage);
        } else {
          const toolMessage: AgentMessage = {
            id: 'msg-tool-1',
            role: 'tool',
            content: 'Command skipped by user',
            createdAt: new Date().toISOString(),
            tool_call_id: toolCallId,
          };
          callbacks?.onMessage?.(toolMessage);
        }

        callbacks?.onStreaming?.(false, '');

        const assistantMessage: AgentMessage = {
          id: 'msg-assistant-1',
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

function renderPanel(props: Partial<Parameters<typeof AgentChatPanel>[0]> = {}) {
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
  return render(<AgentChatPanel {...defaultProps} {...props} />);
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

    // Simulate scrolling to the top → triggers loadOlderMessages.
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
