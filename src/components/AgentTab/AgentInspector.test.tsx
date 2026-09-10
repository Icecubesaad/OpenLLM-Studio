import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import type { PendingEdit } from '../../lib/coding/types';
import { useRef } from 'react';
import { AgentInspector, type AgentInspectorHandle, type InspectorView } from './AgentInspector';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  return {
    ...actual,
    runGitCommand: vi.fn(),
    readWorkspaceFile: vi.fn(),
    listWorkspaceFiles: vi.fn().mockResolvedValue([]),
    listAgentSessions: vi.fn().mockResolvedValue([
      { id: 's1', title: 'Stored Session', model_name: 'llama3.2', workspace_root: '/w', created_at: '', updated_at: '' },
    ]),
    getAgentMessages: vi.fn().mockResolvedValue([
      { id: 'm1', session_id: 's1', role: 'user', content: 'persisted message', tool_calls_json: null, created_at: '' },
    ]),
  };
});

const runGitCommand = vi.mocked(tauri.runGitCommand);
const readWorkspaceFile = vi.mocked(tauri.readWorkspaceFile);
const listWorkspaceFiles = vi.mocked(tauri.listWorkspaceFiles);

function TestHarness({ defaultView }: { defaultView?: InspectorView }) {
  const ref = useRef<AgentInspectorHandle>(null);
  return (
    <div>
      <AgentInspector ref={ref} workspaceRoot="/workspace" defaultView={defaultView} />
      <button
        type="button"
        onClick={() =>
          ref.current?.openView({
            type: 'file',
            path: 'src/index.ts',
            content: 'console.log("hello");',
          })
        }
      >
        Open file
      </button>
      <button
        type="button"
        onClick={() =>
          ref.current?.openView({
            type: 'command',
            selectedCommandId: 'test-cmd-1',
          })
        }
      >
        Open command
      </button>
    </div>
  );
}

/** The redesign boots the inspector in rest mode (DocumentViewer). These
 *  helpers click through rest → cards → detail the way a user does. */
async function openInspectorCards() {
  await waitFor(() => {
    expect(screen.getByTitle('Switch to Inspector Tools (Git, Goal, Progress)')).toBeInTheDocument();
  });
  act(() => {
    screen.getByTitle('Switch to Inspector Tools (Git, Goal, Progress)').click();
  });
}

describe('AgentInspector', () => {
  beforeEach(() => {
    runGitCommand.mockReset();
    runGitCommand.mockResolvedValue('');
    readWorkspaceFile.mockReset();
    readWorkspaceFile.mockResolvedValue('');
    listWorkspaceFiles.mockReset();
    listWorkspaceFiles.mockResolvedValue([]);
  });

  it('boots in rest mode with the document viewer and switches to inspector cards', async () => {
    render(<AgentInspector workspaceRoot="/workspace" />);

    // Rest mode shows the Document & Code Preview empty state.
    await waitFor(() => {
      expect(screen.getByText('Document & Code Preview')).toBeInTheDocument();
    });

    await openInspectorCards();

    await waitFor(() => {
      expect(screen.getByText('Goal')).toBeInTheDocument();
    });
    expect(screen.getByText('Progress')).toBeInTheDocument();
    expect(screen.getByText('Changes')).toBeInTheDocument();
  });

  it('opens a file defaultView as a document tab in rest mode', () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'file', path: 'README.md', content: '# Hello' }}
      />
    );

    // Streamdown renders the markdown heading, so "# Hello" appears as "Hello".
    expect(screen.getByRole('heading', { name: 'Hello' })).toBeInTheDocument();
  });

  it('switches views via the ref handle', async () => {
    render(<TestHarness />);

    act(() => {
      screen.getByRole('button', { name: /open file/i }).click();
    });

    await waitFor(() => {
      expect(screen.getByText('console.log("hello");')).toBeInTheDocument();
    });

    // The command handle routes to the command history panel.
    act(() => {
      screen.getByRole('button', { name: /open command/i }).click();
    });
    await waitFor(() => {
      expect(screen.getByText('No commands run yet')).toBeInTheDocument();
    });
  });

  it('renders a diff view', () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{
          type: 'diff',
          path: 'src/index.ts',
          oldText: 'old',
          newText: 'new',
        }}
      />
    );

    expect(screen.getByText(/Diff:/i)).toBeInTheDocument();
    expect(screen.getByTestId('diff-viewer')).toBeInTheDocument();
  });

  it('renders a command view', () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'command', selectedCommandId: 'cmd-1' }}
        commandHistory={[{ id: 'cmd-1', command: 'ls', output: 'src', timestamp: Date.now() }]}
      />
    );

    expect(screen.getAllByText('ls').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('src')).toBeInTheDocument();
  });

  it('opens the rules view from the inspector cards', async () => {
    listWorkspaceFiles.mockImplementation(async (dir) => {
      if (dir === '.kimchi/rules') {
        return [{ name: 'api.md', path: 'api.md', type: 'file' }];
      }
      return [];
    });
    readWorkspaceFile.mockImplementation(async (path) => {
      if (path === '.kimchi/rules/api.md') {
        return '# API Rules\n\nAlways validate inputs.';
      }
      throw new Error('not found');
    });

    render(<AgentInspector workspaceRoot="/workspace" />);

    await openInspectorCards();
    await waitFor(() => {
      expect(screen.getByText('Project rules')).toBeInTheDocument();
    });

    act(() => {
      screen.getByText('Project rules').click();
    });

    await waitFor(() => {
      expect(screen.getByText('Rules')).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getAllByText('API Rules').length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/Always validate inputs/)).toBeInTheDocument();
  });

  it('opens the skills view from the inspector cards', async () => {
    render(<AgentInspector workspaceRoot="/workspace" />);

    await openInspectorCards();
    await waitFor(() => {
      expect(screen.getByText('Available skills')).toBeInTheDocument();
    });

    act(() => {
      screen.getByText('Available skills').click();
    });

    await waitFor(() => {
      expect(screen.getByText('Skills')).toBeInTheDocument();
    });
  });

  it('opens the memory view from the inspector cards', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('not found'));

    render(<AgentInspector workspaceRoot="/workspace" />);

    await openInspectorCards();
    await waitFor(() => {
      expect(screen.getByText('Project memory')).toBeInTheDocument();
    });

    act(() => {
      screen.getByText('Project memory').click();
    });

    await waitFor(() => {
      expect(screen.getByText('Memory')).toBeInTheDocument();
    });

    expect(screen.getByPlaceholderText(/notes, preferences, and project context/i)).toBeInTheDocument();
  });

  it('returns to the environment view from the back button', async () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'command', selectedCommandId: 'cmd-1' }}
        commandHistory={[{ id: 'cmd-1', command: 'ls', output: 'src', timestamp: Date.now() }]}
      />
    );

    expect(screen.getAllByText('ls').length).toBeGreaterThanOrEqual(1);

    act(() => {
      screen.getByRole('button', { name: /back/i }).click();
    });

    // Back from a detail view lands on the cards overview (Goal card present).
    await waitFor(() => {
      expect(screen.getByText('Goal')).toBeInTheDocument();
    });
  });

  it('opens a diff from the review list with Undo only (no accept gate)', async () => {    const onRejectEdit = vi.fn();
    const onUndoAll = vi.fn();
    const edits: PendingEdit[] = [
      {
        id: 'edit-1',
        path: 'src/foo.ts',
        original: 'old',
        proposed: 'new',
        description: 'Change foo',
        kind: 'edit',
        addedLines: 1,
        removedLines: 1,
        editCount: 1,
        status: 'accepted',
      },
    ];

    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'review' }}
        pendingEdits={edits}
        turnChanges={edits}
        onRejectEdit={onRejectEdit}
        onUndoAll={onUndoAll}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/foo\.ts|src\/foo\.ts/)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Keep all' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Undo all/i })).toBeInTheDocument();

    act(() => {
      screen.getByText(/foo\.ts|src\/foo\.ts/).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('diff-viewer')).toBeInTheDocument();
    });

    act(() => {
      screen.getByRole('button', { name: /Undo this file/i }).click();
    });
    // Review-originated diffs carry the edit id, so "Undo this file" routes
    // through the precise reject handler rather than reverting unrelated work.
    expect(onRejectEdit).toHaveBeenCalledWith('edit-1');
  });

  it('renders a command output card and opens the command view on click', async () => {
    const onViewChange = vi.fn();
    function Harness() {
      const ref = useRef<AgentInspectorHandle>(null);
      return (
        <div>
          <AgentInspector
            ref={ref}
            workspaceRoot="/workspace"
            commandHistory={[{ id: 'cmd-1', command: 'npm test', output: 'passing', timestamp: Date.now() }]}
            commandBadgeCount={3}
            onViewChange={onViewChange}
          />
          <button
            type="button"
            onClick={() => ref.current?.openView({ type: 'command', selectedCommandId: 'cmd-1' })}
          >
            Open command view
          </button>
        </div>
      );
    }
    render(<Harness />);

    act(() => {
      screen.getByRole('button', { name: /open command view/i }).click();
    });

    await waitFor(() => {
      expect(screen.getAllByText('npm test').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders a changes badge for pending edits', async () => {
    const edits: PendingEdit[] = [
      {
        id: 'edit-1',
        path: 'src/foo.ts',
        original: 'old',
        proposed: 'new',
        description: 'Change foo',
        kind: 'edit',
        addedLines: 1,
        removedLines: 1,
        editCount: 1,
        status: 'pending',
      },
      {
        id: 'edit-2',
        path: 'src/bar.ts',
        original: 'old',
        proposed: 'new',
        description: 'Change bar',
        kind: 'edit',
        addedLines: 1,
        removedLines: 0,
        editCount: 1,
        status: 'pending',
      },
    ];

    render(<AgentInspector workspaceRoot="/workspace" pendingEdits={edits} />);

    await openInspectorCards();
    await waitFor(() => {
      expect(screen.getByText('Changes')).toBeInTheDocument();
    });

    // The Changes row surfaces the diff stat for the pending edits.
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('renders a sources badge for context files', async () => {
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        contextFiles={['src/a.ts', 'src/b.ts', 'src/c.ts']}
      />
    );

    await openInspectorCards();
    await waitFor(() => {
      expect(screen.getByText('Context files')).toBeInTheDocument();
    });

    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('shows an empty progress card when no plan exists', async () => {
    render(
      <AgentInspector workspaceRoot="/workspace" planRefreshKey={1} />
    );

    await openInspectorCards();
    await waitFor(() => {
      expect(screen.getByText('No task in progress')).toBeInTheDocument();
    });
  });

  it('calls onRefreshEdits when the review toolbar refresh button is clicked', async () => {
    const onRefreshEdits = vi.fn();
    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'review' }}
        onRefreshEdits={onRefreshEdits}
      />
    );

    await waitFor(() => {
      expect(screen.getByTitle('Refresh edits')).toBeInTheDocument();
    });

    act(() => {
      screen.getByTitle('Refresh edits').click();
    });

    expect(onRefreshEdits).toHaveBeenCalled();
  });

  it('resolves a working-tree diff from HEAD and disk when view is path-only', async () => {
    runGitCommand.mockResolvedValueOnce('/workspace\n');
    runGitCommand.mockResolvedValueOnce('old content');
    readWorkspaceFile.mockResolvedValueOnce('new content');

    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'diff', path: 'src/index.ts' }}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('diff-viewer')).toBeInTheDocument();
    });

    expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['rev-parse', '--show-toplevel']);
    expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['show', 'HEAD:src/index.ts']);
    expect(readWorkspaceFile).toHaveBeenCalledWith('src/index.ts', '/workspace');
    expect(screen.getByText('old content')).toBeInTheDocument();
    // Syntax highlighting may split text across spans
    expect(screen.getByText((_, el) => el?.textContent === 'new content')).toBeInTheDocument();
  });

  it('opens a diff view when a GitStatusCard file row is clicked', async () => {
    const onViewChange = vi.fn();
    runGitCommand.mockResolvedValueOnce('## main\n M src/index.ts');
    runGitCommand.mockResolvedValueOnce('old content');
    readWorkspaceFile.mockResolvedValueOnce('new content');

    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'git' }}
        onViewChange={onViewChange}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    act(() => {
      screen.getByText('src/index.ts').click();
    });

    expect(onViewChange).toHaveBeenCalledWith({ type: 'diff', path: 'src/index.ts' });

    await waitFor(() => {
      expect(screen.getByTestId('diff-viewer')).toBeInTheDocument();
    });
  });

  it('lists multiple turn files in review without accept buttons', async () => {
    const edits: PendingEdit[] = [
      {
        id: 'edit-a',
        path: 'src/a.ts',
        original: 'a',
        proposed: 'A',
        description: 'Change a',
        kind: 'edit',
        addedLines: 1,
        removedLines: 0,
        editCount: 1,
        status: 'accepted',
      },
      {
        id: 'edit-b',
        path: 'src/b.ts',
        original: 'b',
        proposed: 'B',
        description: 'Change b',
        kind: 'edit',
        addedLines: 1,
        removedLines: 0,
        editCount: 1,
        status: 'accepted',
      },
    ];

    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'review' }}
        pendingEdits={edits}
        turnChanges={edits}
        onUndoAll={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/a\.ts|src\/a\.ts/)).toBeInTheDocument();
    });
    expect(screen.getByText(/b\.ts|src\/b\.ts/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Undo all/i })).toBeInTheDocument();
  });

  it('renders the Database panel and lists stored sessions', async () => {
    const onViewChange = vi.fn();

    render(
      <AgentInspector
        workspaceRoot="/workspace"
        defaultView={{ type: 'database' }}
        activeSessionId="s1"
        onViewChange={onViewChange}
      />
    );

    // The Database panel loads + lists the persisted session title and count.
    await waitFor(() => {
      expect(screen.getByText('Stored Session')).toBeInTheDocument();
    });
    expect(screen.getByText(/1 session stored/)).toBeInTheDocument();
  });
});
