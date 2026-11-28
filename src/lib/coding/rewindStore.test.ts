import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createRewindPoint,
  rewindToPoint,
  listRewindPoints,
  clearRewindPoints,
  subscribeRewindStore,
  type RewindPoint,
} from './rewindStore';
import type { Checkpoint } from './checkpoint';

vi.mock('./checkpoint', () => ({
  createCheckpoint: vi.fn(),
  undoCheckpoint: vi.fn(),
}));

import { createCheckpoint, undoCheckpoint } from './checkpoint';

const createCheckpointMock = vi.mocked(createCheckpoint);
const undoCheckpointMock = vi.mocked(undoCheckpoint);

function makeCheckpoint(stashRef: string): Checkpoint {
  return {
    type: 'git',
    stashRef,
    message: 'snapshot',
    timestamp: new Date().toISOString(),
  };
}

const SESSION = 'session-1';
const WS = '/tmp/ws';

beforeEach(() => {
  localStorage.clear();
  createCheckpointMock.mockReset();
  undoCheckpointMock.mockReset();
});

afterEach(() => {
  clearRewindPoints(SESSION);
});

describe('createRewindPoint', () => {
  it('stores a point and prepends it to the list (newest first)', async () => {
    createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint('ref-1') });

    const p1 = await createRewindPoint(WS, SESSION, 2, 'Add login flow');
    const p2 = await createRewindPoint(WS, SESSION, 5, 'Fix tests');

    expect(p1).not.toBeNull();
    expect(p2).not.toBeNull();
    expect(createCheckpointMock).toHaveBeenCalledTimes(2);
    expect(createCheckpointMock).toHaveBeenCalledWith(WS, expect.stringContaining('Add login flow'));

    const points = listRewindPoints(SESSION);
    expect(points.map((p) => p.id)).toEqual([p2!.id, p1!.id]);
    expect(points[0].messageIndex).toBe(5);
    expect(points[1].messageIndex).toBe(2);
  });

  it('falls back to a generic label when the message is blank', async () => {
    createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint('ref-2') });
    const point = await createRewindPoint(WS, SESSION, 0, '   ');
    expect(point?.label).toBe('Checkpoint');
  });

  it('returns null when checkpoints are unavailable (non-git)', async () => {
    createCheckpointMock.mockResolvedValue({ success: false, error: 'not a git repo' });
    const point = await createRewindPoint(WS, SESSION, 0, 'x');
    expect(point).toBeNull();
    expect(listRewindPoints(SESSION)).toEqual([]);
  });

  it('caps the number of stored points per session', async () => {
    for (let i = 0; i < 25; i++) {
      createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint(`ref-${i}`) });
      await createRewindPoint(WS, SESSION, i, `turn ${i}`);
    }
    const points = listRewindPoints(SESSION);
    expect(points.length).toBe(20);
    // Newest kept.
    expect(points[0].label).toBe('turn 24');
  });
});

describe('rewindToPoint', () => {
  it('restores the checkpoint and drops points created after it', async () => {
    createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint('ref-a') });
    const p1 = await createRewindPoint(WS, SESSION, 2, 'first');
    const p2 = await createRewindPoint(WS, SESSION, 5, 'second');
    undoCheckpointMock.mockResolvedValue({ success: true });

    const result = await rewindToPoint(WS, SESSION, p1!.id);

    expect(result.success).toBe(true);
    expect(undoCheckpointMock).toHaveBeenCalledWith(WS, 'ref-a');
    // The restored point survives; newer points are unreachable after rewind.
    expect(listRewindPoints(SESSION).map((p) => p.id)).toEqual([p1!.id]);
    expect(p2).not.toBeNull();
  });

  it('fails cleanly for an unknown point id', async () => {
    const result = await rewindToPoint(WS, SESSION, 'nope');
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not found/i);
    expect(undoCheckpointMock).not.toHaveBeenCalled();
  });

  it('surfaces checkpoint restore failures', async () => {
    createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint('ref-b') });
    const p = await createRewindPoint(WS, SESSION, 0, 'x');
    undoCheckpointMock.mockResolvedValue({ success: false, error: 'restore exploded' });

    const result = await rewindToPoint(WS, SESSION, p!.id);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/restore exploded/i);
    // Point stays listed — the rewind did not succeed.
    expect(listRewindPoints(SESSION).length).toBe(1);
  });
});

describe('store notifications', () => {
  it('notifies subscribers on create, rewind, and clear', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRewindStore(listener);
    try {
      createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint('ref-n1') });
      await createRewindPoint(WS, SESSION, 1, 'hi');
      expect(listener).toHaveBeenCalledTimes(1);

      undoCheckpointMock.mockResolvedValue({ success: true });
      await rewindToPoint(WS, SESSION, listRewindPoints(SESSION)[0].id);
      expect(listener).toHaveBeenCalledTimes(2);

      clearRewindPoints(SESSION);
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      unsubscribe();
    }
  });

  it('stops notifying after unsubscribe', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRewindStore(listener);
    unsubscribe();
    clearRewindPoints(SESSION);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('session isolation', () => {
  it('never leaks points across sessions', async () => {
    createCheckpointMock.mockResolvedValue({ success: true, checkpoint: makeCheckpoint('ref-iso') });
    await createRewindPoint(WS, 'session-a', 1, 'a');
    await createRewindPoint(WS, 'session-b', 1, 'b');

    expect(listRewindPoints('session-a').map((p) => p.label)).toEqual(['a']);
    expect(listRewindPoints('session-b').map((p) => p.label)).toEqual(['b']);
  });

  it('round-trips through localStorage (survives a reload)', () => {
    // Simulate persistence: points written to storage can be read again
    // without re-creating them (they reference git refs, not live objects).
    const fake: RewindPoint = {
      id: 'rw-abc',
      sessionId: SESSION,
      messageIndex: 3,
      label: 'persisted',
      timestamp: '2026-01-01T00:00:00.000Z',
      checkpoint: makeCheckpoint('ref-persist'),
    };
    localStorage.setItem('openllm.rewind.' + SESSION, JSON.stringify([fake]));
    expect(listRewindPoints(SESSION).map((p) => p.id)).toEqual(['rw-abc']);
  });
});
