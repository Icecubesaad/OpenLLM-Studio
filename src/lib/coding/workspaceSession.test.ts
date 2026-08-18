import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { SessionRecovery, type SessionSnapshot } from './workspaceSession';

function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    sessionId: 'session-1',
    workspaceRoot: '/ws',
    timestamp: new Date().toISOString(),
    stepCount: 12,
    fileState: [],
    checkpoints: [],
    recentMessages: [{ role: 'user', content: 'hello' }],
    phase: 'explore',
    todos: ['[ ] do thing', '[x] done thing'],
    lastStep: 12,
    ...overrides,
  };
}

describe('SessionRecovery (mid-run resume)', () => {
  let tmpDir: string;
  let recovery: SessionRecovery;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-recovery-'));
    recovery = new SessionRecovery(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('round-trips the todo list through saveSnapshot/loadSnapshot', async () => {
    await recovery.saveSnapshot(snapshot());
    const loaded = await recovery.loadSnapshot();
    expect(loaded).not.toBeNull();
    expect(loaded?.todos).toEqual(['[ ] do thing', '[x] done thing']);
    expect(loaded?.lastStep).toBe(12);
    expect(loaded?.sessionId).toBe('session-1');
  });

  it('reports a recoverable session only when fresh (< 1 hour old)', async () => {
    await recovery.saveSnapshot(snapshot());
    expect(await recovery.hasRecoverableSession()).toBe(true);

    // Stale snapshot (> 1 hour) is not recoverable.
    await recovery.saveSnapshot(
      snapshot({ timestamp: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() }),
    );
    expect(await recovery.hasRecoverableSession()).toBe(false);
  });

  it('clearSnapshot removes the recoverable snapshot', async () => {
    await recovery.saveSnapshot(snapshot());
    expect(await recovery.hasRecoverableSession()).toBe(true);
    await recovery.clearSnapshot();
    expect(await recovery.hasRecoverableSession()).toBe(false);
  });
});
