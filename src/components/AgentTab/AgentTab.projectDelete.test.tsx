import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { AgentTab } from './AgentTab';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { Project } from '../../lib/coding/tauri';

const categorizedModels: CategorizedModels = {
  local: [],
  openrouter: [],
  openai: [],
  claude: [],
};

// Spies we assert against.
const deleteProject = vi.fn().mockResolvedValue(undefined);
const setWorkspaceRoot = vi.fn();
const upsertProject = vi.fn().mockResolvedValue(undefined);
const listAgentSessions = vi.fn().mockResolvedValue([]);
const listProjects = vi.fn();

const mockStore = vi.hoisted(() => {
  const state: Record<string, unknown> = {
    setWorkspaceRoot: vi.fn(),
    setActiveMainTab: vi.fn(),
    addToast: vi.fn(),
    wizardProvider: 'openrouter',
    openRouterModel: '',
    claudeModel: '',
    openAiModel: '',
    agentSessions: [],
    setAgentSessions: vi.fn(),
    activeAgentSessionId: '',
    setActiveAgentSessionId: vi.fn(),
    pendingAgentEdits: [],
    setPendingAgentEdits: vi.fn(),
    agentPhase: 'explore',
    setAgentPhase: vi.fn(),
    agentContextFiles: [],
    setAgentContextFiles: vi.fn(),
    agentCommandHistory: [],
    setAgentCommandHistory: vi.fn(),
    clearAgentTurnChanges: vi.fn(),
    agentRefreshNonce: 0,
    agentTurnChanges: [],
    workspaceReady: true,
  };
  return state;
});

vi.mock('../../store/appStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector(mockStore),
}));

vi.mock('../../lib/coding/tauri', () => ({
  listProjects: (...args: unknown[]) => listProjects(...args),
  listAgentSessions: (...args: unknown[]) => listAgentSessions(...args),
  createAgentSession: vi.fn().mockResolvedValue({
    id: 'session-1',
    title: 'New Chat',
    model_name: '',
    workspace_root: '/workspace',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }),
  upsertProject: (...args: unknown[]) => upsertProject(...args),
  renameAgentSession: vi.fn().mockResolvedValue(undefined),
  deleteAgentSession: vi.fn().mockResolvedValue(undefined),
  deleteProject: (...args: unknown[]) => deleteProject(...args),
  deleteWorkspacePath: vi.fn().mockResolvedValue(undefined),
  listWorkspaceFiles: vi.fn().mockResolvedValue([
    { name: 'memory.json', path: '.openllm/memory.json', type: 'file' },
  ]),
  runGitCommand: vi.fn().mockResolvedValue('main'),
  openFolderDialog: vi.fn().mockResolvedValue(null),
  globSearch: vi.fn().mockResolvedValue([]),
  readWorkspaceFile: vi.fn().mockResolvedValue(''),
}));

// NOTE: SessionSidebar is intentionally NOT mocked here so we exercise the real
// "Delete project" context-menu wiring (the audit's core question: is the
// delete control actually routed to the backend?).
vi.mock('./AgentWorkspace', () => ({
  AgentWorkspace: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="agent-workspace">{children}</div>
  ),
}));

vi.mock('./AgentComposer', () => ({
  AgentComposer: () => <div data-testid="agent-composer" />,
}));

vi.mock('../CodingWindow/AgentChatPanel', () => ({
  AgentChatPanel: () => <div data-testid="agent-chat-panel" />,
}));

vi.mock('./AgentInspector', () => ({
  AgentInspector: () => <div data-testid="agent-inspector" />,
}));

vi.mock('../CodingWindow/TerminalPanel', () => ({
  TerminalPanel: () => <div data-testid="terminal-panel" />,
}));

vi.mock('../CodingWindow/McpPage', () => ({
  McpPage: () => <div data-testid="mcp-page" />,
}));

function projectRow(root: string): HTMLElement {
  return screen.getByTestId(`project-${root}`);
}

describe('Agentic tab — project delete wiring (casing fix)', () => {
  beforeEach(() => {
    localStorage.clear();
    deleteProject.mockClear();
    setWorkspaceRoot.mockClear();
    upsertProject.mockClear();
    listAgentSessions.mockResolvedValue([]);
    // PM-01: delete handlers now require window.confirm.
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    // Real store spies point at the hoisted mock store's fns.
    (mockStore.setWorkspaceRoot as unknown as ReturnType<typeof vi.fn>).mockClear();
    // Route the store's setWorkspaceRoot to our spy.
    mockStore.setWorkspaceRoot = setWorkspaceRoot;
    mockStore.upsertProject = upsertProject;
  });

  afterEach(() => {
    listProjects.mockReset();
    deleteProject.mockReset();
    vi.restoreAllMocks();
  });

  it('routes a project delete to deleteProject with a fully-normalized (lowercased) root', async () => {
    // The DB stores Windows-style mixed casing (as older builds did). The
    // frontend list normalizes it; the delete must pass the SAME normalized
    // root so Rust's case-insensitive match (and the previous 0-row-miss bug)
    // is exercised.
    const mixedCaseRoot = 'C:\\Users\\saadq\\MyProject';
    const project: Project = {
      workspace_root: mixedCaseRoot,
      name: 'MyProject',
      last_opened_at: new Date().toISOString(),
    };
    listProjects.mockResolvedValue([project]);

    render(<AgentTab workspaceRoot={mixedCaseRoot} categorizedModels={categorizedModels} />);

    // Wait for the project row to render (proves listProjects → sidebar).
    const row = await waitFor(() => projectRow('c:/users/saadq/myproject'));
    expect(row).toBeInTheDocument();

    // Right-click the project header to open the Rename/Delete menu.
    act(() => {
      fireEvent.contextMenu(row);
    });

    // Click the "Delete project" menu item.
    const deleteItem = await waitFor(() => screen.getByText('Delete project'));
    await act(async () => {
      fireEvent.click(deleteItem);
    });

    // The delete must fire with the normalized root, not the raw mixed-casing value.
    await waitFor(() => {
      expect(deleteProject).toHaveBeenCalledWith('c:/users/saadq/myproject');
    });
    expect(deleteProject).not.toHaveBeenCalledWith(mixedCaseRoot);

    // Also wipe on-disk agent leftovers so re-import cannot revive old plans.
    const { deleteWorkspacePath } = await import('../../lib/coding/tauri');
    await waitFor(() => {
      expect(vi.mocked(deleteWorkspacePath)).toHaveBeenCalled();
    });
  });

  it('clears the workspace when the last project is deleted', async () => {
    const root = 'C:\\Users\\saadq\\OnlyProject';
    listProjects.mockResolvedValue([
      { workspace_root: root, name: 'OnlyProject', last_opened_at: new Date().toISOString() },
    ]);

    const { rerender } = render(
      <AgentTab workspaceRoot={root} categorizedModels={categorizedModels} />,
    );

    const row = await waitFor(() => projectRow('c:/users/saadq/onlyproject'));
    act(() => {
      fireEvent.contextMenu(row);
    });
    const deleteItem = await waitFor(() => screen.getByText('Delete project'));
    await act(async () => {
      fireEvent.click(deleteItem);
    });

    await waitFor(() => {
      expect(setWorkspaceRoot).toHaveBeenCalledWith(null);
    });
    // Parent (CodingWindow) re-renders AgentTab with workspaceRoot=null from the
    // store. Simulate that handoff so the empty-state path still runs hooks
    // cleanly (no fewer-hooks-than-expected crash).
    rerender(<AgentTab workspaceRoot={null} categorizedModels={categorizedModels} />);
    expect(screen.getByText('Open a project to start')).toBeInTheDocument();
  });

  it('does not re-seed a deleted project (deleteProject is called exactly once for one delete)', async () => {
    const root = 'C:\\Users\\saadq\\Proj';
    listProjects.mockResolvedValue([
      { workspace_root: root, name: 'Proj', last_opened_at: new Date().toISOString() },
      { workspace_root: 'C:\\Users\\saadq\\Other', name: 'Other', last_opened_at: new Date().toISOString() },
    ]);

    render(<AgentTab workspaceRoot={root} categorizedModels={categorizedModels} />);

    const row = await waitFor(() => projectRow('c:/users/saadq/proj'));
    act(() => {
      fireEvent.contextMenu(row);
    });
    const deleteItem = await waitFor(() => screen.getByText('Delete project'));
    await act(async () => {
      fireEvent.click(deleteItem);
    });

    await waitFor(() => {
      expect(deleteProject).toHaveBeenCalledTimes(1);
      expect(deleteProject).toHaveBeenCalledWith('c:/users/saadq/proj');
    });
    // The OTHER project must remain untouched.
    expect(deleteProject).not.toHaveBeenCalledWith('c:/users/saadq/other');
  });

  it('also clears browser recent-project + pinned context when deleting a project', async () => {
    const root = 'C:\\Users\\saadq\\MyProject';
    localStorage.setItem(
      'openllm-recent-projects',
      JSON.stringify([root, 'C:\\Users\\saadq\\Other']),
    );
    localStorage.setItem(
      'openllm.projectContextFiles.v1',
      JSON.stringify({ 'c:/users/saadq/myproject': ['plan.md'] }),
    );
    localStorage.setItem('openllm-last-workspace-root', 'c:/users/saadq/myproject');

    listProjects.mockResolvedValue([
      { workspace_root: root, name: 'MyProject', last_opened_at: new Date().toISOString() },
      { workspace_root: 'C:\\Users\\saadq\\Other', name: 'Other', last_opened_at: new Date().toISOString() },
    ]);

    render(<AgentTab workspaceRoot={root} categorizedModels={categorizedModels} />);

    const row = await waitFor(() => projectRow('c:/users/saadq/myproject'));
    act(() => {
      fireEvent.contextMenu(row);
    });
    const deleteItem = await waitFor(() => screen.getByText('Delete project'));
    await act(async () => {
      fireEvent.click(deleteItem);
    });

    await waitFor(() => {
      expect(deleteProject).toHaveBeenCalled();
    });

    const recent = JSON.parse(localStorage.getItem('openllm-recent-projects') || '[]') as string[];
    expect(recent.some((p) => p.toLowerCase().includes('myproject'))).toBe(false);
    expect(recent.some((p) => p.toLowerCase().includes('other'))).toBe(true);

    const pins = JSON.parse(localStorage.getItem('openllm.projectContextFiles.v1') || '{}') as Record<string, string[]>;
    expect(pins['c:/users/saadq/myproject']).toBeUndefined();
    expect(localStorage.getItem('openllm-last-workspace-root')).toBeNull();
  });

  it('keeps the open workspace until the database delete resolves', async () => {
    const root = 'C:\\Users\\saadq\\PendingDelete';
    listProjects.mockResolvedValue([
      { workspace_root: root, name: 'PendingDelete', last_opened_at: new Date().toISOString() },
    ]);
    let releaseDelete!: () => void;
    const deleteFinished = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    deleteProject.mockImplementationOnce(() => deleteFinished);

    render(<AgentTab workspaceRoot={root} categorizedModels={categorizedModels} />);
    const row = await waitFor(() => projectRow('c:/users/saadq/pendingdelete'));
    act(() => fireEvent.contextMenu(row));
    const deleteItem = await waitFor(() => screen.getByText('Delete project'));
    await act(async () => {
      fireEvent.click(deleteItem);
    });

    await waitFor(() => expect(deleteProject).toHaveBeenCalledWith('c:/users/saadq/pendingdelete'));
    expect(setWorkspaceRoot).not.toHaveBeenCalled();

    await act(async () => {
      releaseDelete();
      await deleteFinished;
    });
    await waitFor(() => expect(setWorkspaceRoot).toHaveBeenCalledWith(null));
  });

  it('offers Reset agent state and wipes plan.md / .openllm on confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { deleteWorkspacePath } = await import('../../lib/coding/tauri');
    const deletePath = vi.mocked(deleteWorkspacePath);

    const root = 'C:\\Users\\saadq\\MyProject';
    listProjects.mockResolvedValue([
      { workspace_root: root, name: 'MyProject', last_opened_at: new Date().toISOString() },
    ]);

    render(<AgentTab workspaceRoot={root} categorizedModels={categorizedModels} />);

    const row = await waitFor(() => projectRow('c:/users/saadq/myproject'));
    act(() => {
      fireEvent.contextMenu(row);
    });
    const resetItem = await waitFor(() => screen.getByText('Reset agent state'));
    await act(async () => {
      fireEvent.click(resetItem);
    });

    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalled();
      expect(deletePath).toHaveBeenCalled();
    });
    const deletedPaths = deletePath.mock.calls.map((c) => c[0]);
    expect(deletedPaths).toContain('plan.md');
    // Scoped reset deletes allowlisted entries, never the whole directory.
    expect(deletedPaths).toContain('.openllm/memory.json');
    expect(deletedPaths).not.toContain('.openllm');

    confirmSpy.mockRestore();
  });
});
