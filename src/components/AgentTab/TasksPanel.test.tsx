import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TasksPanel } from './TasksPanel';
import type { PlanState } from '../../lib/coding/agentRunner';

describe('TasksPanel', () => {
  it('shows the empty state when there is no live plan', () => {
    render(<TasksPanel workspaceRoot="/workspace" plan={null} />);
    expect(screen.getByText('No tasks for this chat')).toBeInTheDocument();
  });

  it('shows the empty state when the plan has no steps', () => {
    render(
      <TasksPanel workspaceRoot="/workspace" plan={{ goal: 'Ship', steps: [], status: 'active' }} />,
    );
    expect(screen.getByText('No tasks for this chat')).toBeInTheDocument();
  });

  it('renders the live checklist with progress counts', () => {
    const plan: PlanState = {
      goal: 'Ship the feature',
      steps: [
        { description: 'Write the parser', done: true },
        { description: 'Wire the UI', done: false },
      ],
      status: 'active',
    };

    render(<TasksPanel workspaceRoot="/workspace" plan={plan} />);

    expect(screen.getByText('Ship the feature')).toBeInTheDocument();
    expect(screen.getByText('1 of 2 completed')).toBeInTheDocument();
    expect(screen.getByLabelText('Completed: Write the parser')).toBeInTheDocument();
    expect(screen.getByLabelText('Pending: Wire the UI')).toBeInTheDocument();
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
  });

  it('shows the Done badge when every step is complete', () => {
    const plan: PlanState = {
      goal: 'Ship',
      steps: [{ description: 'Step one', done: true }],
      status: 'active',
    };

    render(<TasksPanel workspaceRoot="/workspace" plan={plan} />);

    expect(screen.getByText('1 of 1 completed')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
  });

  it('treats a completed plan as fully done even with unchecked steps', () => {
    const plan: PlanState = {
      goal: 'Ship',
      steps: [
        { description: 'First', done: false },
        { description: 'Second', done: false },
      ],
      status: 'completed',
    };

    render(<TasksPanel workspaceRoot="/workspace" plan={plan} />);

    expect(screen.getByText('2 of 2 completed')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
  });
});
