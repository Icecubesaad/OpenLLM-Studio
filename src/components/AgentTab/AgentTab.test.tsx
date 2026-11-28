import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { AgentTab } from './AgentTab';
import type { CategorizedModels } from '../../hooks/useCloudModels';

const INSPECTOR_WIDTH_KEY = 'openllm:agentInspectorWidth';

const categorizedModels: CategorizedModels = {
  local: [],
  openrouter: [],
  openai: [],
  claude: [],
};

const mockStore = vi.hoisted(() => {
  const state: Record<string, unknown> = {
    workspaceReady: true,
    setWorkspaceRoot: vi.fn(),
    setActiveMainTab: vi.fn(),
    addToast: vi.fn(),
    wizardProvider: 'openrouter',
    openRouterModel: '',
    claudeModel: '',
    openAiModel: '',
    agentSessions: [],
    setAgentSessions: vi.fn((value: unknown) => {
      state.agentSessions = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.agentSessions) : value;
    }),
    activeAgentSessionId: '',
    setActiveAgentSessionId: vi.fn((value: unknown) => {
      state.activeAgentSessionId = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.activeAgentSessionId) : value;
    }),
    pendingAgentEdits: [],
    setPendingAgentEdits: vi.fn((value: unknown) => {
      state.pendingAgentEdits = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.pendingAgentEdits) : value;
    }),
    agentPhase: 'explore',
    setAgentPhase: vi.fn((value: unknown) => {
      state.agentPhase = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.agentPhase) : value;
    }),
    agentContextFiles: [],
    setAgentContextFiles: vi.fn((value: unknown) => {
      state.agentContextFiles = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.agentContextFiles) : value;
    }),
    agentTurnChanges: [],
    clearAgentTurnChanges: vi.fn(() => {
      state.agentTurnChanges = [];
    }),
    recordAgentTurnChanges: vi.fn((value: unknown) => {
      state.agentTurnChanges = [...(state.agentTurnChanges as unknown[]), ...(Array.isArray(value) ? value : [value])];
    }),
    setAgentTurnChanges: vi.fn((value: unknown) => {
      state.agentTurnChanges = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.agentTurnChanges) : value;
    }),
    agentRefreshNonce: 0,
    agentCommandHistory: [],
    setAgentCommandHistory: vi.fn((value: unknown) => {
      state.agentCommandHistory = typeof value === 'function' ? (value as (prev: unknown) => unknown)(state.agentCommandHistory) : value;
    }),
  };
  return state;
});

vi.mock('../../store/appStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector(mockStore),
}));

vi.mock('../../lib/coding/tauri', () => ({
  listProjects: vi.fn().mockResolvedValue([]),
  listAgentSessions: vi.fn().mockResolvedValue([]),
  createAgentSession: vi.fn().mockResolvedValue({
    id: 'session-1',
    title: 'New Chat',
    model_name: '',
    workspace_root: '/workspace',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }),
  upsertProject: vi.fn().mockResolvedValue(undefined),
  renameAgentSession: vi.fn().mockResolvedValue(undefined),
  deleteAgentSession: vi.fn().mockResolvedValue(undefined),
  deleteProject: vi.fn().mockResolvedValue(undefined),
  runGitCommand: vi.fn().mockResolvedValue('main'),
  openFolderDialog: vi.fn().mockResolvedValue(null),
  // Required at module init by toolExecutor → codebaseIndex; without them the
  // whole suite fails to load even though AgentTab itself never calls them.
  globSearch: vi.fn().mockResolvedValue([]),
  readWorkspaceFile: vi.fn().mockResolvedValue(''),
  logFlow: vi.fn(),
}));

vi.mock('./SessionSidebar', () => ({
  SessionSidebar: () => <aside data-testid="session-sidebar" />,
}));

vi.mock('./AgentWorkspace', () => ({
  AgentWorkspace: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="agent-workspace">{children}</div>
  ),
}));

let agentComposerProps: Record<string, unknown> = {};

vi.mock('./AgentComposer', () => ({
  AgentComposer: (props: Record<string, unknown>) => {
    agentComposerProps = props;
    return <div data-testid="agent-composer" />;
  },
}));

let agentChatPanelProps: Record<string, unknown> = {};

vi.mock('../CodingWindow/AgentChatPanel', () => ({
  AgentChatPanel: (props: Record<string, unknown>) => {
    agentChatPanelProps = props;
    return <div data-testid="agent-chat-panel" />;
  },
}));

let agentInspectorProps: Record<string, unknown> = {};

vi.mock('./AgentInspector', () => ({
  AgentInspector: (props: Record<string, unknown>) => {
    agentInspectorProps = props;
    return <div data-testid="agent-inspector" />;
  },
}));

vi.mock('../CodingWindow/TerminalPanel', () => ({
  TerminalPanel: () => <div data-testid="terminal-panel" />,
}));

let mcpPageProps: Record<string, unknown> = {};

vi.mock('../CodingWindow/McpPage', () => ({
  McpPage: (props: Record<string, unknown>) => {
    mcpPageProps = props;
    return <div data-testid="mcp-page" />;
  },
}));

function getOuterInspectorPanel(): HTMLElement | null {
  const inspector = screen.queryByTestId('agent-inspector');
  if (!inspector) return null;
  // Inspector is inside an inner flex div; the outer panel div holds the width style.
  return inspector.parentElement?.parentElement ?? null;
}

function getResizeHandle(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[class*="cursor-ew-resize"]');
}

function resetMockStore() {
  mockStore.agentSessions = [];
  mockStore.activeAgentSessionId = '';
  mockStore.pendingAgentEdits = [];
  mockStore.agentPhase = 'explore';
  mockStore.agentContextFiles = [];
  mockStore.agentCommandHistory = [];
}

describe('AgentTab inspector width persistence', () => {
  beforeEach(() => {
    // The inspector only opens by default on windows >= 1100px wide (jsdom is 1024).
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    localStorage.clear();
    agentChatPanelProps = {};
    agentInspectorProps = {};
    mcpPageProps = {};
    window.history.replaceState({}, '', '/');
    resetMockStore();
  });

  afterEach(() => {
    localStorage.clear();
    agentChatPanelProps = {};
    agentInspectorProps = {};
    mcpPageProps = {};
    window.history.replaceState({}, '', '/');
    resetMockStore();
  });

  it('restores the inspector width from localStorage', async () => {
    localStorage.setItem(INSPECTOR_WIDTH_KEY, '520');

    const { container } = render(
      <AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />
    );

    await waitFor(() => {
      const panel = getOuterInspectorPanel();
      expect(panel).toBeTruthy();
      expect(panel?.style.width).toBe('520px');
    });

    expect(container.querySelector('[data-testid="agent-inspector"]')).toBeInTheDocument();
  });

  it('falls back to the default width for invalid localStorage values', async () => {
    localStorage.setItem(INSPECTOR_WIDTH_KEY, 'not-a-number');

    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(getOuterInspectorPanel()?.style.width).toBe('300px');
    });
  });

  it('falls back to the default width for out-of-range values', async () => {
    localStorage.setItem(INSPECTOR_WIDTH_KEY, '900');

    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(getOuterInspectorPanel()?.style.width).toBe('300px');
    });
  });

  it('persists the inspector width to localStorage after resizing', async () => {
    localStorage.setItem(INSPECTOR_WIDTH_KEY, '400');

    const { container } = render(
      <AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />
    );

    const handle = await waitFor(() => {
      const h = getResizeHandle(container);
      expect(h).toBeTruthy();
      return h!;
    });

    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 0 })
      );
    });

    act(() => {
      document.dispatchEvent(
        new MouseEvent('pointermove', { bubbles: true, clientX: -120 })
      );
    });

    act(() => {
      document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });

    await waitFor(() => {
      expect(getOuterInspectorPanel()?.style.width).toBe('520px');
    });

    expect(localStorage.getItem(INSPECTOR_WIDTH_KEY)).toBe('520');
  });

  it('passes command history and badge count to AgentInspector after a command tool event', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'command',
        command: 'npm test',
        output: 'Tests passed',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.commandHistory).toHaveLength(1);
      expect(agentInspectorProps.commandHistory[0]).toMatchObject({ command: 'npm test', output: 'Tests passed' });
      expect(agentInspectorProps.commandBadgeCount).toBe(1);
    });
  });

  it('tags command history with the emitting session, not the currently-active one', async () => {
    // A run bound to session-a keeps emitting while the user views session-b
    // (backgrounded run). The history item must be attributed to session-a so
    // it lands in session-a's Command Output sidebar — never session-b's.
    mockStore.activeAgentSessionId = 'session-b';
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'command',
        command: 'npm test',
        output: 'Tests passed',
        sessionId: 'session-a',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.commandHistory).toHaveLength(1);
    });
    expect(agentInspectorProps.commandHistory[0].sessionId).toBe('session-a');
  });

  it('bumps gitRefreshKey when the agent runs git through run_command', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'command',
        command: 'git add -A && git commit -m "feat: x"',
        output: 'Committing changes',
      });
    });

    await waitFor(() => {
      // Git sidebar card must refresh after shell-level git commands, not just
      // the dedicated git_* tools.
      expect(agentInspectorProps.gitRefreshKey).toBeGreaterThan(0);
    });
    expect(agentInspectorProps.commandHistory).toHaveLength(1);
  });

  it('does not bump gitRefreshKey for non-git commands', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'command',
        command: 'npm run build',
        output: 'Built',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.commandHistory).toHaveLength(1);
    });
    expect(agentInspectorProps.gitRefreshKey).toBe(0);
  });

  it('refreshes the git view after a branch switch from the composer', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentComposerProps.onBranchChange).toBeDefined();
    });

    const before = agentInspectorProps.gitRefreshKey as number;
    act(() => {
      (agentComposerProps.onBranchChange as (name: string) => void)('feature-x');
    });

    // The composer pill shows the new branch AND the git sidebar refreshes so
    // it does not display stale status after the checkout.
    await waitFor(() => {
      expect(agentComposerProps.branchName).toBe('feature-x');
      expect(agentInspectorProps.gitRefreshKey).toBeGreaterThan(before);
    });
  });

  it('does not auto-switch inspector view for command events when not on environment', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      // Simulate user already on sources view.
      agentInspectorProps.onViewChange?.({ type: 'sources' });
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'command',
        command: 'npm test',
        output: 'Tests passed',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.commandBadgeCount).toBe(1);
      expect(agentInspectorProps.commandHistory).toHaveLength(1);
    });
    expect(agentInspectorProps.view).toEqual({ type: 'sources' });
  });

  it('does not auto-open command inspector for command events (badge only)', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    const viewBefore = agentInspectorProps.view;

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'command',
        command: 'npm test',
        output: 'Tests passed',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.commandBadgeCount).toBe(1);
      expect(agentInspectorProps.commandHistory).toHaveLength(1);
    });
    // Stay on the same inspector view — commands must not hijack the sidebar.
    expect(agentInspectorProps.view).toEqual(viewBefore);
  });

  it('does not auto-switch to review for edit events', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      agentInspectorProps.onViewChange?.({ type: 'plan' });
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'edit',
        path: 'src/index.ts',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.view).toEqual({ type: 'plan' });
    });
    expect(agentInspectorProps.planRefreshKey).toBe(0);
  });

  it('bumps planRefreshKey for plan file edits', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onToolEvent).toBeDefined();
    });

    act(() => {
      agentChatPanelProps.onToolEvent?.({
        type: 'edit',
        path: 'plan.md',
      });
    });

    await waitFor(() => {
      expect(agentInspectorProps.planRefreshKey).toBe(1);
    });
  });

  it('displays the agent phase indicator while running', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onRunningChange).toBeDefined();
      expect(agentChatPanelProps.onPhaseChange).toBeDefined();
    });

    act(() => {
      agentChatPanelProps.onRunningChange?.(true);
      agentChatPanelProps.onPhaseChange?.('plan');
    });

    await waitFor(() => {
      const indicator = screen.getByTestId('agent-phase-indicator');
      expect(indicator).toBeInTheDocument();
      expect(indicator.textContent).toBe('Planning');
    });
  });

  it('does not cover an in-flight reply with a history-loading overlay when a draft is promoted', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(String(agentChatPanelProps.activeSessionId)).toMatch(/^temp-/);
    });
    const panel = screen.getByTestId('agent-chat-panel');
    const draft = (agentChatPanelProps.sessions as Array<Record<string, unknown>>)[0];

    act(() => {
      (agentChatPanelProps.onRunningChange as (running: boolean) => void)(true);
      (agentChatPanelProps.onHasMessagesChange as (hasMessages: boolean) => void)(true);
    });
    act(() => {
      (agentChatPanelProps.onSessionsChange as (sessions: unknown[]) => void)([
        { ...draft, id: 'promoted-session', messages: [{ id: 'user-1', role: 'user', content: 'hello' }] },
      ]);
      (agentChatPanelProps.onActiveSessionChange as (id: string) => void)('promoted-session');
    });

    await waitFor(() => {
      expect(agentChatPanelProps.activeSessionId).toBe('promoted-session');
    });
    expect(screen.getByTestId('agent-chat-panel')).toBe(panel);
    expect(screen.queryByTestId('chat-loading-overlay')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-load-error')).not.toBeInTheDocument();
  });

  it('renders AgentChatPanel in controlled session mode', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.disableInternalSessionLoad).toBe(true);
      expect(Array.isArray(agentChatPanelProps.sessions)).toBe(true);
      expect(agentChatPanelProps.onSessionsChange).toBeTypeOf('function');
      expect(agentChatPanelProps.onActiveSessionChange).toBeTypeOf('function');
    });
  });

  it('propagates session mutations via onSessionsChange (sync only; renames persist via sidebar handler)', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    await waitFor(() => {
      expect(agentChatPanelProps.onSessionsChange).toBeTypeOf('function');
    });

    const session = {
      id: 'session-1',
      title: 'Renamed Chat',
      messages: [],
      modelName: 'qwen2.5-coder',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    act(() => {
      (agentChatPanelProps.onSessionsChange as (sessions: unknown[]) => void)([session]);
    });

    // handleSessionsChange only syncs React state + the cross-project cache;
    // DB persistence for title renames lives in handleRenameSession (wired to
    // the SessionSidebar), so the sessions-sync path must NOT call the backend.
    const renameAgentSession = vi.mocked(
      (await import('../../lib/coding/tauri')).renameAgentSession
    );
    expect(renameAgentSession).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(agentChatPanelProps.sessions).toHaveLength(1);
    });
    expect((agentChatPanelProps.sessions as { title: string }[])[0].title).toBe('Renamed Chat');
  });

});



describe('AgentTab MCP route', () => {
  beforeEach(() => {
    localStorage.clear();
    mcpPageProps = {};
    resetMockStore();
    window.history.replaceState({}, '', '/#agent/mcp');
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('hydrates the MCP surface from the route and follows browser back navigation', async () => {
    render(<AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />);

    expect(await screen.findByTestId('mcp-page')).toBeInTheDocument();
    expect(typeof mcpPageProps.onClose).toBe('function');

    act(() => {
      window.history.replaceState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    await waitFor(() => {
      expect(screen.queryByTestId('mcp-page')).not.toBeInTheDocument();
      expect(screen.getByTestId('agent-inspector')).toBeInTheDocument();
    });
  });
});
