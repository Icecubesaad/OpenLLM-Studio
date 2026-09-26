import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { PlanPanel } from './PlanPanel';

const readWorkspaceFile = vi.fn();
const listWorkspaceFiles = vi.fn();

vi.mock('../../lib/coding/tauri', () => ({
  readWorkspaceFile: (...args: unknown[]) => readWorkspaceFile(...args),
  listWorkspaceFiles: (...args: unknown[]) => listWorkspaceFiles(...args),
}));

vi.mock('../CodingWindow/AgentChatPanel', () => ({
  MarkdownContent: ({ content }: { content: string }) => <div data-testid="md">{content}</div>,
}));

describe('PlanPanel', () => {
  beforeEach(() => {
    readWorkspaceFile.mockReset();
    listWorkspaceFiles.mockReset();
    listWorkspaceFiles.mockResolvedValue([]);
    readWorkspaceFile.mockRejectedValue(new Error('missing'));
  });

  it('shows empty state when no live plan and no disk plans', async () => {
    render(<PlanPanel workspaceRoot="/workspace" plan={null} />);
    await waitFor(() => {
      expect(screen.getByText('No plans yet')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('md')).not.toBeInTheDocument();
  });

  it('renders live documentContent from the active chat', async () => {
    render(
      <PlanPanel
        workspaceRoot="/workspace"
        plan={{
          goal: 'Ship',
          steps: [],
          documentContent: '# Live plan from this chat',
          status: 'active',
        }}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('md')).toHaveTextContent('Live plan from this chat');
    });
  });

  it('lists all plans from .openllm/plans', async () => {
    listWorkspaceFiles.mockResolvedValue([
      { name: 'alpha.md', path: '.openllm/plans/alpha.md', type: 'file' },
      { name: 'beta.md', path: '.openllm/plans/beta.md', type: 'file' },
    ]);
    readWorkspaceFile.mockImplementation(async (path: string) => {
      if (path.includes('alpha')) return '# Alpha Plan\n\nGoal A';
      if (path.includes('beta')) return '# Beta Plan\n\nGoal B';
      throw new Error('missing');
    });

    render(<PlanPanel workspaceRoot="/workspace" plan={null} />);

    await waitFor(() => {
      expect(screen.getByText('Alpha Plan')).toBeInTheDocument();
      expect(screen.getByText('Beta Plan')).toBeInTheDocument();
    });
    expect(listWorkspaceFiles).toHaveBeenCalledWith('.openllm/plans', '/workspace');
  });
});
