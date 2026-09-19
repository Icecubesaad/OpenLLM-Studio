import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SubagentsPanel } from './SubagentsPanel';
import * as subagents from '../../lib/coding/subagents';
import {
  clearSubagentActivities,
  upsertSubagentActivity,
  type SubagentActivity,
} from '../../lib/coding/subagents';

function makeActivity(
  overrides: Partial<SubagentActivity> & { id: string; sessionId: string; description: string },
): SubagentActivity {
  return {
    agentName: 'explore',
    status: 'completed',
    step: 1,
    maxSteps: 10,
    filesRead: [],
    toolCalls: [],
    startedAt: Date.now(),
    ...overrides,
  };
}

// Clear the shared activity registry before each test — no component is mounted
// yet, so the change-event dispatch cannot trigger stray React updates.
beforeEach(() => clearSubagentActivities());
afterEach(() => vi.restoreAllMocks());

describe('SubagentsPanel', () => {
  it('shows the empty state when this session has no subagent activity', () => {
    render(<SubagentsPanel sessionId="session-a" />);
    expect(screen.getByText('No subagent activity yet')).toBeInTheDocument();
  });

  it('shows only activities belonging to the active session', () => {
    upsertSubagentActivity(
      makeActivity({ id: 'a1', sessionId: 'session-a', description: 'Refactor the parser' }),
    );
    upsertSubagentActivity(
      makeActivity({ id: 'b1', sessionId: 'session-b', description: 'Other session task' }),
    );

    render(<SubagentsPanel sessionId="session-a" />);

    expect(screen.getByText('Refactor the parser')).toBeInTheDocument();
    expect(screen.queryByText('Other session task')).not.toBeInTheDocument();
  });

  it('live-updates when the agent spawns a subagent after mount', async () => {
    render(<SubagentsPanel sessionId="session-a" />);
    expect(screen.getByText('No subagent activity yet')).toBeInTheDocument();

    act(() => {
      upsertSubagentActivity(
        makeActivity({ id: 'a1', sessionId: 'session-a', description: 'Live task', status: 'running' }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Live task')).toBeInTheDocument();
    });
    expect(screen.getByText('1 running')).toBeInTheDocument();
  });

  it('shows running / completed / failed counts in the header', () => {
    upsertSubagentActivity(
      makeActivity({ id: 'r', sessionId: 's', description: 'Run', status: 'running' }),
    );
    upsertSubagentActivity(
      makeActivity({ id: 'd', sessionId: 's', description: 'Done', status: 'completed' }),
    );
    upsertSubagentActivity(
      makeActivity({ id: 'f', sessionId: 's', description: 'Fail', status: 'failed' }),
    );

    render(<SubagentsPanel sessionId="s" />);

    expect(screen.getByText('1 running')).toBeInTheDocument();
    expect(screen.getByText('1 done')).toBeInTheDocument();
    expect(screen.getByText('1 failed')).toBeInTheDocument();
  });

  it('shows changed files and requires confirmation before merging isolated work', async () => {
    const approve = vi.spyOn(subagents, 'approveSubagentWorktreeMerge').mockResolvedValue({
      status: 'merged',
      filesChanged: ['src/changed.ts'],
      reason: 'ok',
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    upsertSubagentActivity(makeActivity({
      id: 'review',
      sessionId: 's',
      description: 'Isolated edit',
      worktreeReview: { status: 'pending', filesChanged: ['src/changed.ts', 'src/new.ts'] },
    }));

    render(<SubagentsPanel sessionId="s" />);
    fireEvent.click(screen.getByRole('button', { name: /Expand explore: Isolated edit/ }));
    expect(screen.getByText('Pending review')).toBeInTheDocument();
    expect(screen.getByText('src/changed.ts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review & merge' }));

    expect(confirm).toHaveBeenCalledOnce();
    expect(approve).not.toHaveBeenCalled();
  });

  it('allows an explicit discard and protects the action while it is running', async () => {
    let release!: () => void;
    const pending = new Promise<subagents.SubagentWorktreeReview>((resolve) => { release = () => resolve({
      status: 'discarded',
      filesChanged: ['src/changed.ts'],
      reason: 'discarded-by-user',
    }); });
    const discard = vi.spyOn(subagents, 'discardSubagentWorktree').mockReturnValue(pending);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    upsertSubagentActivity(makeActivity({
      id: 'discard',
      sessionId: 's',
      description: 'Discardable edit',
      worktreeReview: { status: 'pending', filesChanged: ['src/changed.ts'] },
    }));

    render(<SubagentsPanel sessionId="s" />);
    fireEvent.click(screen.getByRole('button', { name: /Expand explore: Discardable edit/ }));
    const button = screen.getByRole('button', { name: 'Discard' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(discard).toHaveBeenCalledOnce();

    release();
    await waitFor(() => expect(discard).toHaveBeenCalledOnce());
  });
});
