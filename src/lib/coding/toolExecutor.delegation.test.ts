import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ToolExecutor } from './toolExecutor';

// ── Mock the subagents module so background dispatch is deterministic ──
const runSubagent = vi.fn();
const runSubagentBackground = vi.fn();
const runBatchSubagents = vi.fn();
const getBackgroundSubagent = vi.fn();
const listBackgroundSubagents = vi.fn();
const waitForBackgroundSubagents = vi.fn();
const isSessionAtCapacity = vi.fn().mockReturnValue(false);

vi.mock('./subagents', () => ({
  runSubagent: (...args: unknown[]) => runSubagent(...args),
  runSubagentBackground: (...args: unknown[]) => runSubagentBackground(...args),
  runBatchSubagents: (...args: unknown[]) => runBatchSubagents(...args),
  getBackgroundSubagent: (...args: unknown[]) => getBackgroundSubagent(...args),
  listBackgroundSubagents: (...args: unknown[]) => listBackgroundSubagents(...args),
  waitForBackgroundSubagents: (...args: unknown[]) => waitForBackgroundSubagents(...args),
  isSessionAtCapacity: (...args: unknown[]) => isSessionAtCapacity(...args),
}));

// AgentBrain is only needed for persona resolution — stub it out.
vi.mock('./agentBrain', () => ({
  getAgentBrain: () => ({
    resolveSubagent: () => ({ model: null, instructions: null }),
  }),
}));

const makeHandle = (id: string, overrides: Record<string, unknown> = {}) => ({
  subagentId: id,
  agentName: 'explore',
  description: 'task',
  status: 'completed',
  startedAt: Date.now() - 1000,
  depth: 0,
  ...overrides,
});

describe('ToolExecutor background-by-default delegation', () => {
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    executor = new ToolExecutor('/workspace');
    runSubagentBackground.mockReturnValue(makeHandle('sub-123abc', { status: 'running' }));
    runSubagent.mockResolvedValue({ result: 'done', stepsUsed: 2, completed: true });
  });

  it('task dispatches in the background by default and returns the subagentId immediately', async () => {
    const out = await executor.executeTool('task', {
      agent: 'engineer',
      description: 'Fix the bug in src/a.ts',
    });

    expect(runSubagentBackground).toHaveBeenCalledTimes(1);
    expect(runSubagent).not.toHaveBeenCalled();
    expect(out.result).toContain('[Background Task: engineer]');
    expect(out.result).toContain('sub-123abc');
    expect(out.result).toContain('wait_tasks');
  });

  it('task background dispatch uses a derived child session so the parent mutex is free', async () => {
    await executor.executeTool('task', {
      agent: 'engineer',
      description: 'Fix the bug in src/a.ts',
    });

    const params = runSubagentBackground.mock.calls[0][0];
    expect(params.sessionId).not.toBe('default');
    expect(params.sessionId).toContain('-bg-');
    expect(params.parentSessionId).toBe('default');
  });

  it('task with background:false blocks until the subagent completes (sync path)', async () => {
    const out = await executor.executeTool('task', {
      agent: 'engineer',
      description: 'Fix the bug in src/a.ts',
      background: false,
    });

    expect(runSubagentBackground).not.toHaveBeenCalled();
    expect(runSubagent).toHaveBeenCalledTimes(1);
    expect(out.result).toContain('[Task: engineer]');
    expect(out.result).toContain('done');
  });

  it('task passes resume_from through to the background dispatch (Fix 4)', async () => {
    runSubagentBackground.mockReturnValue(makeHandle('sub-123abc', { status: 'running' }));

    await executor.executeTool('task', {
      agent: 'engineer',
      description: 'Continue the prior dig',
      resume_from: 'sub-prior',
    });

    expect(runSubagentBackground).toHaveBeenCalledTimes(1);
    expect(runSubagentBackground.mock.calls[0][0].resumeFrom).toBe('sub-prior');
  });

  it('task passes resume_from through to the sync path', async () => {
    await executor.executeTool('task', {
      agent: 'engineer',
      description: 'Continue the prior dig',
      background: false,
      resume_from: 'sub-prior',
    });

    expect(runSubagent.mock.calls[0][0].resumeFrom).toBe('sub-prior');
  });

  it('batch_task passes per-task resume_from to background members (Fix 4)', async () => {
    runSubagentBackground
      .mockReturnValueOnce(makeHandle('sub-1', { status: 'running' }))
      .mockReturnValueOnce(makeHandle('sub-2', { status: 'running' }));

    await executor.executeTool('batch_task', {
      tasks: JSON.stringify([
        { agent: 'explore', description: 'Continue A', resume_from: 'sub-a' },
        { agent: 'explore', description: 'Fresh B' },
      ]),
    });

    expect(runSubagentBackground.mock.calls[0][0].resumeFrom).toBe('sub-a');
    expect(runSubagentBackground.mock.calls[1][0].resumeFrom).toBeUndefined();
  });

  it('batch_task dispatches all members in the background by default', async () => {
    runSubagentBackground
      .mockReturnValueOnce(makeHandle('sub-1', { status: 'running' }))
      .mockReturnValueOnce(makeHandle('sub-2', { status: 'running' }));

    const out = await executor.executeTool('batch_task', {
      tasks: JSON.stringify([
        { agent: 'explore', description: 'Map auth flows' },
        { agent: 'explore', description: 'Map API routes' },
      ]),
    });

    expect(runSubagentBackground).toHaveBeenCalledTimes(2);
    expect(runBatchSubagents).not.toHaveBeenCalled();
    expect(out.result).toContain('[Background Batch: 2 subagents]');
    expect(out.result).toContain('sub-1');
    expect(out.result).toContain('sub-2');
    expect(out.result).toContain('wait_tasks');
  });

  it('batch_task background members each get unique derived child sessions', async () => {
    runSubagentBackground
      .mockReturnValueOnce(makeHandle('sub-1', { status: 'running' }))
      .mockReturnValueOnce(makeHandle('sub-2', { status: 'running' }));

    await executor.executeTool('batch_task', {
      tasks: JSON.stringify([
        { agent: 'explore', description: 'Map auth flows' },
        { agent: 'explore', description: 'Map API routes' },
      ]),
    });

    const sessions = runSubagentBackground.mock.calls.map((c) => c[0].sessionId);
    expect(new Set(sessions).size).toBe(2);
    expect(sessions[0]).toContain('-bg-');
    expect(sessions[0]).not.toBe('default');
    expect(runSubagentBackground.mock.calls[0][0].parentSessionId).toBe('default');
  });

  it('batch_task with background:false blocks via runBatchSubagents', async () => {
    runBatchSubagents.mockResolvedValue([
      { result: 'A done', stepsUsed: 1, completed: true },
      { result: 'B done', stepsUsed: 1, completed: true },
    ]);

    const out = await executor.executeTool('batch_task', {
      tasks: JSON.stringify([
        { agent: 'explore', description: 'Map auth flows' },
        { agent: 'explore', description: 'Map API routes' },
      ]),
      background: false,
    });

    expect(runSubagentBackground).not.toHaveBeenCalled();
    expect(runBatchSubagents).toHaveBeenCalledTimes(1);
    expect(out.result).toContain('A done');
    expect(out.result).toContain('B done');
  });
});

describe('ToolExecutor wait_tasks', () => {
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    executor = new ToolExecutor('/workspace');
  });

  it('waits for all listed IDs and returns their results', async () => {
    waitForBackgroundSubagents.mockResolvedValue({
      handles: [
        makeHandle('sub-1', {
          agentName: 'explore',
          status: 'completed',
          result: { result: 'found the bug', stepsUsed: 3, completed: true },
        }),
      ],
      stillRunning: [],
      unknown: [],
      timedOut: false,
      mode: 'all',
      elapsedMs: 500,
    });

    const out = await executor.executeTool('wait_tasks', { task_ids: '["sub-1"]' });

    expect(waitForBackgroundSubagents).toHaveBeenCalledWith(['sub-1'], 120000, 'all', 'default');
    expect(out.result).toContain('1/1 done');
    expect(out.result).toContain('found the bug');
  });

  it('passes through the custom timeout and reports still-running IDs on timeout', async () => {
    waitForBackgroundSubagents.mockResolvedValue({
      handles: [],
      stillRunning: ['sub-2'],
      unknown: [],
      timedOut: true,
      mode: 'all',
      elapsedMs: 120000,
    });

    const out = await executor.executeTool('wait_tasks', {
      task_ids: '["sub-2"]',
      timeout_ms: 5000,
    });

    expect(waitForBackgroundSubagents).toHaveBeenCalledWith(['sub-2'], 5000, 'all', 'default');
    expect(out.result).toContain('0/1 done');
    expect(out.result).toContain('STILL RUNNING');
    expect(out.result).toContain('sub-2');
  });

  it('accepts a comma-separated task_ids list', async () => {
    waitForBackgroundSubagents.mockResolvedValue({
      handles: [
        makeHandle('sub-1', { status: 'completed', result: { result: 'x', stepsUsed: 1, completed: true } }),
        makeHandle('sub-2', { status: 'completed', result: { result: 'y', stepsUsed: 1, completed: true } }),
      ],
      stillRunning: [],
      unknown: [],
      timedOut: false,
      mode: 'all',
      elapsedMs: 100,
    });

    const out = await executor.executeTool('wait_tasks', { task_ids: 'sub-1, sub-2' });

    expect(waitForBackgroundSubagents).toHaveBeenCalledWith(['sub-1', 'sub-2'], 120000, 'all', 'default');
    expect(out.result).toContain('2/2 done');
  });

  it('reports unknown IDs', async () => {
    waitForBackgroundSubagents.mockResolvedValue({
      handles: [],
      stillRunning: [],
      unknown: ['sub-nope'],
      timedOut: true,
      mode: 'all',
      elapsedMs: 10,
    });

    const out = await executor.executeTool('wait_tasks', { task_ids: '["sub-nope"]' });

    expect(out.result).toContain('UNKNOWN IDS');
    expect(out.result).toContain('sub-nope');
  });

  it('errors when task_ids is missing or empty', async () => {
    const missing = await executor.executeTool('wait_tasks', {});
    expect(missing.result).toContain('Error: wait_tasks requires');

    const empty = await executor.executeTool('wait_tasks', { task_ids: '[]' });
    expect(empty.result).toContain('Error');
  });
});
