import { beforeEach, describe, expect, it } from 'vitest';
import {
  acquireWorkspaceRunLease,
  clearWorkspaceLeasesForTests,
  hasActiveWorkspaceRun,
  withWorkspaceResetLease,
} from './workspaceLease';

describe('workspace leases', () => {
  beforeEach(() => clearWorkspaceLeasesForTests());

  it('prevents a reset from racing a run that has already acquired ownership', async () => {
    const release = acquireWorkspaceRunLease('/workspace/');
    expect(release).toBeTypeOf('function');
    expect(hasActiveWorkspaceRun('/workspace')).toBe(true);

    const reset = await withWorkspaceResetLease('/workspace', async () => ({ ok: true }));
    expect(reset).toBeNull();

    release?.();
    expect(hasActiveWorkspaceRun('/workspace')).toBe(false);
  });

  it('reserves the workspace before awaiting reset work so startup cannot slip in', async () => {
    let continueReset!: () => void;
    const resetReady = new Promise<void>((resolve) => {
      continueReset = resolve;
    });
    const reset = withWorkspaceResetLease('/workspace', async () => {
      await resetReady;
      return 'reset';
    });

    expect(acquireWorkspaceRunLease('/workspace')).toBeNull();
    continueReset();
    await expect(reset).resolves.toBe('reset');

    const release = acquireWorkspaceRunLease('/workspace');
    expect(release).toBeTypeOf('function');
    release?.();
  });

  it('serializes reset requests while keeping new runs blocked', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = withWorkspaceResetLease('/workspace', async () => {
      order.push('first-start');
      await firstGate;
      order.push('first-end');
      return 1;
    });
    const second = withWorkspaceResetLease('/workspace', async () => {
      order.push('second');
      return 2;
    });

    expect(acquireWorkspaceRunLease('/workspace')).toBeNull();
    releaseFirst();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(['first-start', 'first-end', 'second']);
  });
});
