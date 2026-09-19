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

  it('fails a completed task when an expected file is missing', async () => {
    cliRun.mockResolvedValue({
      completed: true,
      summary: 'done',
      steps: 1,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      editedFiles: [],
    });

    const result = await new EvalHarness({
      workspaceRoot: sourceRoot,
      modelName: 'test-model',
      tasks: [],
    }).runTask({
      id: 'missing-output',
      name: 'missing output',
      prompt: 'do nothing',
      expectedFiles: ['result.ts'],
    });

    expect(result.passed).toBe(false);
    expect(result.error).toContain('Missing expected file(s): result.ts');
  });

  it('fails verification with the command and bounded command output', async () => {
    verifyRun.mockResolvedValue({
      exit_code: 2,
      timed_out: false,
      stdout: '',
      stderr: 'TypeScript compilation failed',
    });

    const result = await new EvalHarness({
      workspaceRoot: sourceRoot,
      modelName: 'test-model',
      tasks: [],
    }).runTask({
      id: 'bad-verification',
      name: 'bad verification',
      prompt: 'write output',
      verifyCommand: 'npx tsc --noEmit',
    });

    expect(result.passed).toBe(false);
    expect(result.error).toContain('verifyCommand failed with exit code 2');
    expect(result.error).toContain('npx tsc --noEmit');
    expect(result.error).toContain('TypeScript compilation failed');
    expect(verifyRun).toHaveBeenCalledWith('npx tsc --noEmit', expect.any(String));
  });

  it('rejects unsafe expected paths and empty verification commands clearly', async () => {
    const harness = new EvalHarness({ workspaceRoot: sourceRoot, modelName: 'test-model', tasks: [] });
    const invalidPath = await harness.runTask({
      id: 'unsafe-path',
      name: 'unsafe path',
      prompt: 'write output',
      expectedFiles: ['../outside.txt'],
    });
    expect(invalidPath.passed).toBe(false);
    expect(invalidPath.error).toContain('Invalid expected file path(s)');

    const emptyCommand = await harness.runTask({
      id: 'empty-command',
      name: 'empty command',
      prompt: 'write output',
      verifyCommand: '   ',
    });
    expect(emptyCommand.passed).toBe(false);
    expect(emptyCommand.error).toContain('verifyCommand could not run');
    expect(emptyCommand.error).toContain('non-empty command');
  });
});
