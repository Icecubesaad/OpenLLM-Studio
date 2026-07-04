import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GitStatusCard } from './GitStatusCard';
import * as tauri from '../../lib/coding/tauri';

vi.mock('../../lib/coding/tauri', async () => {
  const actual = await vi.importActual<typeof import('../../lib/coding/tauri')>('../../lib/coding/tauri');
  return {
    ...actual,
    runGitCommand: vi.fn(),
  };
});

const runGitCommand = vi.mocked(tauri.runGitCommand);

function mockStatus(output: string) {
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

  it('warns and shows inline error when committing with an empty message', async () => {
    mockStatus('## main\n M src/index.ts');
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    render(<GitStatusCard workspaceRoot="/workspace" />);

    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole('button', { name: /commit/i }));

    expect(screen.getByText(/please enter a commit message/i)).toBeInTheDocument();
    expect(consoleWarn).toHaveBeenCalledWith('Commit attempted with empty message');

    consoleWarn.mockRestore();
  });

  it('stages all files, commits, clears message, and refreshes status', async () => {
    mockStatus('## main\n M src/index.ts');
    runGitCommand.mockResolvedValueOnce(''); // add -A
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
      expect(runGitCommand).toHaveBeenCalledWith('/workspace', ['add', '-A']);
    });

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
});
