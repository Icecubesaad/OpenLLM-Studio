import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  AgentRunner: vi.fn(),
  run: vi.fn(),
}));

vi.mock('./agentRunner', () => ({ AgentRunner: mocks.AgentRunner }));

import { AgentCli } from './agentCli';

describe('AgentCli telemetry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.AgentRunner.mockImplementation(function (options: { callbacks: Record<string, (...args: any[]) => void> }) {
      return {
        run: (...args: unknown[]) => mocks.run(options, ...args),
      };
    });
  });

  it('emits 1-based step and phase events with the current phase', async () => {
    mocks.run.mockImplementation(async (options: { callbacks: Record<string, (...args: any[]) => void> }) => {
      options.callbacks.onPhase('prep');
      options.callbacks.onStep(1);
      options.callbacks.onPhase('explore');
      options.callbacks.onStep(2);
      options.callbacks.onPhase('edit');
      return { completed: true, summary: 'done', steps: 2 };
    });
    const events: Array<Record<string, unknown>> = [];

    const result = await new AgentCli({ workspaceRoot: '/workspace', modelName: 'local' }).run('task', {
      json: true,
      onEvent: (event) => events.push(event as unknown as Record<string, unknown>),
    });

    const stepEvents = events.filter((event) => event.type === 'step');
    expect(stepEvents.length).toBe(5);
    expect(stepEvents.every((event) => Number(event.step) > 0)).toBe(true);
    expect(stepEvents.map((event) => [event.step, event.phase])).toEqual([
      [1, 'prep'],
      [1, 'prep'],
      [1, 'explore'],
      [2, 'explore'],
      [2, 'edit'],
    ]);
    expect(result.steps).toBe(2);
  });

  it('reports real added and removed line counts in edit events', async () => {
    mocks.run.mockImplementation(async (options: { callbacks: Record<string, (...args: any[]) => void> }) => {
      options.callbacks.onStep(1);
      options.callbacks.onToolEvent({
        type: 'edit',
        path: 'src/app.ts',
        added: 7,
        removed: 3,
      });
      return { completed: true, summary: 'changed app', steps: 1 };
    });
    const events: Array<Record<string, unknown>> = [];

    await new AgentCli({ workspaceRoot: '/workspace', modelName: 'local' }).run('task', {
      json: true,
      onEvent: (event) => events.push(event as unknown as Record<string, unknown>),
    });

    expect(events).toContainEqual({ type: 'edit', path: 'src/app.ts', added: 7, removed: 3 });
  });
});
