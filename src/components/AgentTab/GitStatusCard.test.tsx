import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GitStatusCard } from './GitStatusCard';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  const runGitCommand = vi.fn();
  return {
    ...actual,
    runGitCommand,
    createBranch: vi.fn(async (workspaceRoot: string, branchName: string) => {
      await runGitCommand(workspaceRoot, ['checkout', '-b', branchName]);
    }),
  };
});

const runGitCommand = vi.mocked(tauri.runGitCommand);

function mockStatus(output: string) {
  runGitCommand.mockResolvedValueOnce(output);
}

function mockBranches(output: string) {
  runGitCommand.mockResolvedValueOnce(output);
}

describe('GitStatusCard', () => {
  beforeEach(() => {
    runGitCommand.mockReset();
  });

  it('shows loading state then branch and changed files', async () => {
    mockStatus('## feature/auth\n M src/index.ts\nA  src/new.ts\n?? src/untracked.txt');

    render(<GitStatusCard workspaceRoot="/workspace" />);

    expect(screen.getByText('Git')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('feature/auth')).toBeInTheDocument();
    });

    expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    expect(screen.getByText('src/new.ts')).toBeInTheDocument();
    expect(screen.getByText('src/untracked.txt')).toBeInTheDocument();
  });

  it('shows "No changes" when working tree is clean', async () => {
    mockStatus('## main');

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });
  });

  it('displays an error message when status fails', async () => {
    runGitCommand.mockRejectedValueOnce(new Error('not a git repository'));

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText(/not a git repository/i)).toBeInTheDocument();
    });
  });

  it('shows inline error when committing with an empty message', async () => {
    mockStatus('## main\n M src/index.ts');

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole('button', { name: /commit/i }));

    expect(screen.getByText(/please enter a commit message/i)).toBeInTheDocument();
    expect(runGitCommand).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining(['commit']),
    );
  });

  it('stages listed paths (not git add -A), commits, clears message, and refreshes status', async () => {
    mockStatus('## main\n M src/index.ts');
    runGitCommand.mockResolvedValueOnce(''); // add -- path
    runGitCommand.mockResolvedValueOnce(''); // commit -m
    mockStatus('## main'); // refresh

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    const input = screen.getByPlaceholderText(/commit message/i);
    await userEvent.type(input, 'Initial commit');
    await userEvent.click(screen.getByRole('button', { name: /commit/i }));

    await waitFor(() => {
      // UX-18: stage explicit paths from status, never `git add -A`.
      expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['add', '--', 'src/index.ts']);
    });
    expect(runGitCommand).not.toHaveBeenCalledWith('/workspace', ['add', '-A']);

    expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['commit', '-m', 'Initial commit']);

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });
  });

  it('pushes and refreshes status', async () => {
    mockStatus('## main\n M src/index.ts');
    runGitCommand.mockResolvedValueOnce(''); // push
    mockStatus('## main'); // refresh

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole('button', { name: /push/i }));

    await waitFor(() => {
      expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['push']);
    });

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });
  });

  it('calls onOpenDiff when a changed file row is clicked', async () => {
    const onOpenDiff = vi.fn();
    mockStatus('## main\n M src/index.ts\nA  src/new.ts');

    render(<GitStatusCard workspaceRoot="/workspace" onOpenDiff={onOpenDiff} />);

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByText('src/index.ts'));
    expect(onOpenDiff).toHaveBeenCalledWith('src/index.ts');

    await userEvent.click(screen.getByText('src/new.ts'));
    expect(onOpenDiff).toHaveBeenLastCalledWith('src/new.ts');
  });

  it('does not make file rows clickable when onOpenDiff is omitted', async () => {
    mockStatus('## main\n M src/index.ts');

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    const row = screen.getByText('src/index.ts').closest('button');
    expect(row).toBeDisabled();
  });

  it('refetches git status when gitRefreshKey changes', async () => {
    mockStatus('## main');

    const { rerender } = render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });

    const initialCallCount = runGitCommand.mock.calls.length;

    mockStatus('## main\n M src/refreshed.ts');
    rerender(<GitStatusCard workspaceRoot="/workspace" gitRefreshKey={1} />);

    await waitFor(() => {
      expect(runGitCommand.mock.calls.length).toBeGreaterThan(initialCallCount);
    });

    await waitFor(() => {
      expect(screen.getByText('src/refreshed.ts')).toBeInTheDocument();
    });
  });

  it('opens inline branch creation input and creates a branch on submit', async () => {
    mockStatus('## main');
    mockBranches('* main\n  feature');
    runGitCommand.mockResolvedValueOnce(''); // git checkout -b new-branch
    mockStatus('## new-branch'); // refresh after create

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByTitle('Switch branch'));
    await userEvent.click(screen.getByText('Create branch'));

    const input = screen.getByPlaceholderText('Branch name');
    await userEvent.type(input, 'new-branch');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => {
      expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['checkout', '-b', 'new-branch']);
    });

    await waitFor(() => {
      expect(screen.getByText('new-branch')).toBeInTheDocument();
    });
  });

  it('shows inline error when branch creation fails', async () => {
    mockStatus('## main');
    mockBranches('* main');

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByTitle('Switch branch'));
    await userEvent.click(screen.getByText('Create branch'));

    const input = screen.getByPlaceholderText('Branch name');
    await userEvent.type(input, 'bad/branch');

    runGitCommand.mockRejectedValueOnce(new Error('fatal: not a valid branch name'));
    await userEvent.keyboard('{Enter}');

    await waitFor(() => {
      expect(screen.getByText(/not a valid branch name/i)).toBeInTheDocument();
    });
  });

  it('cancels branch creation on Escape', async () => {
    mockStatus('## main');
    mockBranches('* main');

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('No changes')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByTitle('Switch branch'));
    await userEvent.click(screen.getByText('Create branch'));

    const input = screen.getByPlaceholderText('Branch name');
    await userEvent.type(input, 'abandoned');
    await userEvent.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByPlaceholderText('Branch name')).not.toBeInTheDocument();
    });

    expect(screen.getByText('Create branch')).toBeInTheDocument();
  });
});
