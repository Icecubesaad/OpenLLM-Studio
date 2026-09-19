import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from './toolExecutor';

const files = new Map<string, string>();
const readWorkspaceFile = vi.fn(async (path: string) => {
  const content = files.get(path);
  if (content === undefined) throw new Error('file not found');
  return content;
});
const writeWorkspaceFile = vi.fn(async (path: string, content: string) => {
  files.set(path, content);
});
const terminalRunCommand = vi.fn(async () => ({
  run_id: 'native-run',
  stdout: 'native',
  stderr: '',
  exit_code: 0,
  timed_out: false,
  elapsed_secs: 0,
  truncated: false,
}));
const terminalStartProcess = vi.fn(async () => 'capability');
const terminalReadProcessOutput = vi.fn(async () => '[running]');
const terminalKillProcess = vi.fn(async () => undefined);
const terminalKillOwnedProcesses = vi.fn(async () => 1);

vi.mock('./tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tauri')>();
  return {
    ...actual,
    readWorkspaceFile: (...args: unknown[]) => readWorkspaceFile(...(args as [string])),
    writeWorkspaceFile: (...args: unknown[]) => writeWorkspaceFile(...(args as [string, string])),
    listWorkspaceFiles: vi.fn().mockRejectedValue(new Error('not a directory')),
    createWorkspaceDirectory: vi.fn().mockResolvedValue(undefined),
    runLinter: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('./terminal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./terminal')>();
  return {
    ...actual,
    terminalRunCommand: (...args: unknown[]) => terminalRunCommand(...args),
    terminalStartProcess: (...args: unknown[]) => terminalStartProcess(...args),
    terminalReadProcessOutput: (...args: unknown[]) => terminalReadProcessOutput(...args),
    terminalKillProcess: (...args: unknown[]) => terminalKillProcess(...args),
    terminalKillOwnedProcesses: (...args: unknown[]) => terminalKillOwnedProcesses(...args),
    listenToCommandOutput: vi.fn(async () => () => undefined),
    listenToCommandStatus: vi.fn(async () => () => undefined),
    listenToCommandExit: vi.fn(async () => () => undefined),
  };
});

function batchArgs(paths: Array<[string, string, string]>): Record<string, unknown> {
  return {
    patches: JSON.stringify(paths.map(([path, search, replace]) => ({
      path,
      diff: `===search===\n${search}\n===replace===\n${replace}`,
      description: `update ${path}`,
    }))),
  };
}

describe('ToolExecutor cancellation safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    files.clear();
    terminalRunCommand.mockResolvedValue({
      run_id: 'native-run',
      stdout: 'native',
      stderr: '',
      exit_code: 0,
      timed_out: false,
      elapsed_secs: 0,
      truncated: false,
    });
    terminalStartProcess.mockResolvedValue('capability');
    terminalReadProcessOutput.mockResolvedValue('[running]');
    terminalKillProcess.mockResolvedValue(undefined);
    terminalKillOwnedProcesses.mockResolvedValue(1);
  });

  it('kills an approved foreground command when its AbortSignal fires', async () => {
    const controller = new AbortController();
    let reads = 0;
    terminalReadProcessOutput.mockImplementation(async () => {
      reads += 1;
      if (reads === 1) controller.abort();
      return '[running]';
    });

    const executor = new ToolExecutor('/workspace');
    executor.setAbortSignal(controller.signal);
    const result = await executor.runApprovedCommand('sleep 30');

    expect(result).toContain('cancelled');
    expect(terminalRunCommand).not.toHaveBeenCalled();
    expect(terminalStartProcess).toHaveBeenCalledTimes(1);
    expect(terminalKillProcess).toHaveBeenCalledWith(
      expect.stringMatching(/^agent-command-/),
      '/workspace',
      'capability',
    );
  });

  it('restores files already written when a later batch patch fails', async () => {
    files.set('/workspace/a.txt', 'a-original');
    files.set('/workspace/b.txt', 'b-original');
    writeWorkspaceFile.mockImplementation(async (path: string, content: string) => {
      if (path === '/workspace/b.txt' && content === 'b-updated') {
        throw new Error('disk full');
      }
      files.set(path, content);
    });

    const executor = new ToolExecutor('/workspace');
    const result = await executor.executeTool(
      'batch_patch',
      batchArgs([
        ['a.txt', 'a-original', 'a-updated'],
        ['b.txt', 'b-original', 'b-updated'],
      ]),
      { applyMutations: true },
    );

    expect(result.result).toContain('ROLLBACK');
    expect(result.result).toContain('disk full');
    expect(files.get('/workspace/a.txt')).toBe('a-original');
    expect(files.get('/workspace/b.txt')).toBe('b-original');
    expect(executor.getAllEdits()).toEqual([]);
  });

  it('restores a partial batch when cancellation arrives after a write', async () => {
    const controller = new AbortController();
    files.set('/workspace/a.txt', 'a-original');
    files.set('/workspace/b.txt', 'b-original');
    writeWorkspaceFile.mockImplementation(async (path: string, content: string) => {
      files.set(path, content);
      if (path === '/workspace/a.txt' && content === 'a-updated') controller.abort();
    });

    const executor = new ToolExecutor('/workspace');
    executor.setAbortSignal(controller.signal);
    const result = await executor.executeTool(
      'batch_patch',
      batchArgs([
        ['a.txt', 'a-original', 'a-updated'],
        ['b.txt', 'b-original', 'b-updated'],
      ]),
      { applyMutations: true },
    );

    expect(result.result).toContain('ROLLBACK');
    expect(result.result).toContain('stopped by user');
    expect(files.get('/workspace/a.txt')).toBe('a-original');
    expect(files.get('/workspace/b.txt')).toBe('b-original');
    expect(executor.getAllEdits()).toEqual([]);
  });

  it('rolls back only the current same-path version, preserving an earlier edit', async () => {
    files.set('/workspace/src/a.txt', 'version-a');
    const executor = new ToolExecutor('/workspace');

    executor.beginStep(1);
    await executor.executeTool(
      'write_file',
      { path: 'src/a.txt', content: 'version-b\n', overwrite: true },
      { applyMutations: true },
    );
    executor.endStep();

    executor.beginStep(2);
    await executor.executeTool(
      'write_file',
      { path: 'src/a.txt', content: 'version-c\n', overwrite: true },
      { applyMutations: true },
    );

    expect(files.get('/workspace/src/a.txt')).toBe('version-c\n');
    expect(executor.getAllEdits()).toHaveLength(1);
    expect(executor.getAllEdits()[0].editCount).toBe(2);

    expect(await executor.rollbackStep()).toBe(1);
    expect(files.get('/workspace/src/a.txt')).toBe('version-b\n');
    expect(executor.getAllEdits()).toHaveLength(1);
    expect(executor.getAllEdits()[0].proposed).toBe('version-b\n');
    expect(executor.getAllEdits()[0].editCount).toBe(1);
  });

  it('clears a terminal capability even when native cleanup fails', async () => {
    terminalKillOwnedProcesses.mockRejectedValueOnce(new Error('process service stopped'));
    const executor = new ToolExecutor('/workspace');
    executor.setRunId('run-a');
    await executor.executeTool('start_process', { id: 'server', command: 'sleep 30' });

    await expect(executor.killOwnedProcesses('run-a')).rejects.toThrow('process service stopped');
    const result = await executor.executeTool('read_process_output', { id: 'server' });
    expect(result.result).toContain('no process capability');
    terminalStartProcess.mockClear();
    await executor.executeTool('start_process', { id: 'server-2', command: 'sleep 30' });
    expect(terminalStartProcess).toHaveBeenLastCalledWith(
      'server-2',
      'sleep 30',
      '/workspace',
      '/workspace',
      undefined,
    );
  });
});
