import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PlanPanel } from './PlanPanel';

vi.mock('../../lib/coding/tauri', () => ({
  readWorkspaceFile: vi.fn().mockResolvedValue('# Stale disk plan that must never show'),
}));

vi.mock('../CodingWindow/AgentChatPanel', () => ({
  MarkdownContent: ({ content }: { content: string }) => <div data-testid="md">{content}</div>,
}));

describe('PlanPanel', () => {
  it('does not load plan.md from disk when the active chat has no plan', () => {
    render(<PlanPanel workspaceRoot="/workspace" plan={null} />);
    expect(screen.getByText('No plan for this chat')).toBeInTheDocument();
    expect(screen.queryByTestId('md')).not.toBeInTheDocument();
    expect(screen.queryByText(/Stale disk plan/i)).not.toBeInTheDocument();
  });

  it('renders live documentContent from the active chat only', () => {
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
    expect(screen.getByTestId('md')).toHaveTextContent('Live plan from this chat');
  });
});
