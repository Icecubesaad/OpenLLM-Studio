import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const cliRun = vi.hoisted(() => vi.fn());
const cliInstances = vi.hoisted(() => vi.fn());
const verifyRun = vi.hoisted(() => vi.fn());

vi.mock('./agentCli', () => ({
  AgentCli: vi.fn(function (options: { workspaceRoot: string }) {
    cliInstances(options);
    return { run: (...args: unknown[]) => cliRun(options, ...args) };
  }),
}));

vi.mock('./tauri', () => ({
  readWorkspaceFile: vi.fn(async (path: string, workspaceRoot: string) =>
    readFile(join(workspaceRoot, path), 'utf8')),
}));

vi.mock('./terminal', () => ({
  terminalRunCommand: vi.fn((command: string, workspaceRoot: string) => verifyRun(command, workspaceRoot)),
}));

import { EvalHarness } from './evalHarness';

describe('EvalHarness workspace isolation', () => {
  let sourceRoot: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    sourceRoot = await mkdtemp(join(tmpdir(), 'openllm-eval-source-'));
    await writeFile(join(sourceRoot, 'seed.txt'), 'base');
    await writeFile(join(sourceRoot, '.env'), 'DO_NOT_COPY=secret');
    await mkdir(join(sourceRoot, '.openllm'), { recursive: true });
    await writeFile(join(sourceRoot, '.openllm', 'session-snapshot.json'), '{}');
    cliRun.mockImplementation(async (options: { workspaceRoot: string }) => {
      await writeFile(join(options.workspaceRoot, 'task-output.txt'), 'fresh output');
      return {
        completed: true,
        summary: 'done',
        steps: 1,
        totalPromptTokens: 1,
        totalCompletionTokens: 1,
        editedFiles: ['task-output.txt'],
      };
    });
    verifyRun.mockResolvedValue({ exit_code: 0, stdout: 'verified', stderr: '' });
  });

  afterEach(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(sourceRoot, { recursive: true, force: true });
  });

  it('uses a clean CLI/workspace per task and cleans both in finally', async () => {
    const harness = new EvalHarness({
      workspaceRoot: sourceRoot,
      modelName: 'test-model',
      tasks: [],
    });
    const task = {
      id: 'isolated-task',
      name: 'isolated task',
      prompt: 'write output',
      expectedFiles: ['task-output.txt'],
      verifyCommand: 'test -f task-output.txt',
    };

    const first = await harness.runTask(task);
    const second = await harness.runTask({ ...task, id: 'second-task' });

    expect(first.passed).toBe(true);
    expect(second.passed).toBe(true);
    expect(cliInstances).toHaveBeenCalledTimes(2);
    const roots = cliInstances.mock.calls.map(([options]) => options.workspaceRoot as string);
    expect(roots[0]).not.toBe(roots[1]);
    expect(verifyRun.mock.calls.map(([, root]) => root)).toEqual(roots);
    for (const root of roots) {
      await expect(access(root)).rejects.toThrow();
      await expect(access(join(root, '.env'))).rejects.toThrow();
      await expect(access(join(root, '.openllm'))).rejects.toThrow();
    }
  });
});
