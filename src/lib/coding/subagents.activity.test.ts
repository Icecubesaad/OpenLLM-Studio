import { afterEach, describe, expect, it } from 'vitest';
import {
  clearSubagentActivities,
  listBackgroundSubagents,
  registerBackgroundSubagent,
  listSubagentActivities,
  upsertSubagentActivity,
  type SubagentActivity,
} from './subagents';

function activity(id: string, sessionId: string, startedAt = Date.now()): SubagentActivity {
  return {
    id,
    sessionId,
    agentName: 'explore',
    description: `task ${id}`,
    status: 'completed',
    step: 1,
    maxSteps: 1,
    filesRead: [],
    toolCalls: [],
    startedAt,
    endedAt: startedAt + 1,
  };
}

afterEach(() => clearSubagentActivities());

describe('subagent activity registry', () => {
  it('filters exactly by a temporary draft session id instead of falling back to every session', () => {
    upsertSubagentActivity(activity('draft', 'temp-new-chat'));
    upsertSubagentActivity(activity('other', 'session-persisted'));

    expect(listSubagentActivities('temp-new-chat').map((item) => item.id)).toEqual(['draft']);
    expect(listSubagentActivities('missing-session')).toEqual([]);
  });

  it('bounds retained completed activity so long-running use cannot grow indefinitely', () => {
    for (let index = 0; index < 205; index += 1) {
      upsertSubagentActivity(activity(`activity-${index}`, 'session-a', index));
    }

    const retained = listSubagentActivities('session-a');
    expect(retained.length).toBeLessThanOrEqual(200);
    expect(retained.some((item) => item.id === 'activity-204')).toBe(true);
    expect(retained.some((item) => item.id === 'activity-0')).toBe(false);
  });

  it('does not expose background handles owned by another session', () => {
    registerBackgroundSubagent({
      subagentId: 'owned-a',
      agentName: 'explore',
      description: 'session a',
      status: 'running',
      startedAt: Date.now(),
      depth: 1,
      sessionId: 'session-a',
    });
    registerBackgroundSubagent({
      subagentId: 'owned-b',
      agentName: 'explore',
      description: 'session b',
      status: 'running',
      startedAt: Date.now(),
      depth: 1,
      sessionId: 'session-b',
    });

    expect(listBackgroundSubagents('session-a').map((item) => item.subagentId)).toEqual(['owned-a']);
  });
});
