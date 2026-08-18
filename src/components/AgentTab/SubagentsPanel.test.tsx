import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { SubagentsPanel } from './SubagentsPanel';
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
});
