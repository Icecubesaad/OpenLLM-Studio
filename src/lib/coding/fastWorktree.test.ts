import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AgentBrain } from './agentBrain';
import { FastWorktreeManager, shellQuote } from './fastWorktree';

const terminalRunCommand = vi.fn();

vi.mock('./terminal', () => ({
  // The root-must-match guard probes 'git rev-parse --show-toplevel' with the
  // manager's repoRoot as cwd — answer with that cwd so every per-test mock
  // keeps working without duplicating the probe.
  terminalRunCommand: (command: string, cwd?: string, ...rest: unknown[]) =>
    /rev-parse --show-toplevel/.test(String(command))
      ? Promise.resolve({
          run_id: 'toplevel',
          stdout: (cwd ?? '/repo') + String.fromCharCode(10),
          stderr: '',
          exit_code: 0,
          timed_out: false,
          elapsed_secs: 0,
          truncated: false,
        })
      : terminalRunCommand(command, cwd, ...rest),

}));

function output(stdout = '', exit_code = 0, stderr = '') {
  return {
    run_id: 'test-run',
    stdout,
    stderr,
    exit_code,
    timed_out: false,
    elapsed_secs: 0,
    truncated: false,
  };
}

describe('FastWorktreeManager safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      return output();
    
      // The root-must-match guard probes the repo toplevel; these tests
      // assume the workspace IS the repo root unless a case overrides it.
      if (/rev-parse --show-toplevel/.test(command)) {
        return output('/repo' + String.fromCharCode(92) + 'n');
      }
      return output();
    });
  });

  it('quotes POSIX and PowerShell metacharacters as literal arguments', () => {
    expect(shellQuote("name'; touch pwned", 'linux')).toBe(`'name'"'"'; touch pwned'`);
    expect(shellQuote("name'; Remove-Item pwned", 'windows')).toBe(`'name''; Remove-Item pwned'`);
    expect(() => shellQuote('path$(touch pwned)', 'windows')).toThrow('shell-routing sequences');
  });

  it('does not interpolate hostile repository or dirty-file names into commands', async () => {
    const repoRoot = '/repo root;$(touch pwned)';
    const dirtyFile = 'src/dirty file;touch pwned.ts';
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git diff --name-only')) return output(`${dirtyFile}\0`);
      return output();
    });

    const manager = new FastWorktreeManager(repoRoot);
    const report = await manager.createWorktree("session'; touch pwned", 'agent; echo pwned');
    const commands = terminalRunCommand.mock.calls.map(([command]) => command as string);
    const copyCommand = commands.find((command) => command.startsWith('cp --'));

    expect(copyCommand).toBe(
      `cp -- ${shellQuote(`${repoRoot}/${dirtyFile}`, 'linux')} ${shellQuote(`${report.worktreePath}/${dirtyFile}`, 'linux')}`,
    );
    expect(report.branch).not.toMatch(/[;'$() ]/);
  });

  it('fails acquisition and keeps the failed worktree out of the pool', async () => {
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git worktree add -b')) return output('', 1, 'permission denied');
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    await expect(manager.acquireWorktree('session')).rejects.toThrow(
      'Worktree wt-',
    );
    expect(manager.listWorktrees()).toHaveLength(0);
    expect(
      terminalRunCommand.mock.calls.filter(([command]) => (command as string).startsWith('git worktree add')).length,
    ).toBe(1);
  });

  it('refuses traversal paths reported by git before copying anything back', async () => {
    let mergeStatus = false;
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.includes(' status --porcelain=v1 -z')) {
        mergeStatus = true;
        return output('?? ../outside.txt\0');
      }
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    const report = await manager.createWorktree('session');
    const result = await manager.mergeWorktreeBack(report.worktreePath);

    expect(mergeStatus).toBe(true);
    expect(result).toEqual({
      merged: false,
      filesChanged: [],
      reason: 'unsafe-path:../outside.txt',
    });
    expect(terminalRunCommand.mock.calls.some(([command]) => (command as string).startsWith('cp --'))).toBe(false);
  });

  it('exposes dirty isolated worktrees as awaiting-review records', async () => {
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git -C') && command.includes('status --porcelain=v1 -z')) {
        return output(' M src/changed.ts\0?? notes.txt\0');
      }
      if (command.startsWith('git diff --name-only')) return output();
      if (command.startsWith('git -C') && command.includes('ls-files -z')) return output('src/changed.ts\0');
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    const report = await manager.createWorktree('session');

    expect(manager.markAwaitingReview(report.worktreePath)).toBe(true);
    expect(manager.listWorktrees()[0]).toMatchObject({ status: 'awaiting-review', sessionId: 'session' });
    await expect(manager.getWorktreeChanges(report.worktreePath)).resolves.toEqual({
      safe: true,
      filesChanged: ['src/changed.ts', 'notes.txt'],
      reason: 'changes-found',
    });
  });

  it('blocks merge when the main workspace changed the same path', async () => {
    let statusCalls = 0;
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git diff --name-only')) return output();
      if (command.startsWith('git -C') && command.includes('ls-files -z')) return output('src/changed.ts\0');
      if (command.includes('status --porcelain=v1 -z')) {
        statusCalls++;
        return statusCalls === 1 ? output(' M src/changed.ts\0') : output(' M src/changed.ts\0');
      }
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    const report = await manager.createWorktree('session');
    const result = await manager.mergeWorktreeBack(report.worktreePath);

    expect(result).toEqual({
      merged: false,
      filesChanged: [],
      reason: 'conflict:src/changed.ts',
    });
    expect(terminalRunCommand.mock.calls.some(([command]) => (command as string).startsWith('cp --'))).toBe(false);
  });

  it('keeps the worktree available when a reviewed copy fails', async () => {
    let statusCalls = 0;
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git diff --name-only')) return output();
      if (command.startsWith('git -C') && command.includes('ls-files -z')) return output('src/changed.ts\0');
      if (command.includes('status --porcelain=v1 -z')) {
        statusCalls++;
        return statusCalls === 1 ? output(' M src/changed.ts\0') : output();
      }
      if (command.startsWith('cp --')) return output('', 1, 'copy failed');
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    const report = await manager.createWorktree('session');
    const result = await manager.mergeWorktreeBack(report.worktreePath);

    expect(result.merged).toBe(false);
    expect(result.filesChanged).toEqual([]);
    expect(result.reason).toContain('merge-command-failed:copy merged file src/changed.ts failed');
    expect(manager.listWorktrees()[0]).toBeDefined();
  });

  it('rolls the main workspace back when a later merge copy fails', async () => {
    let statusCalls = 0;
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git diff --name-only')) return output();
      if (command.startsWith('git -C') && command.includes('ls-files -z')) return output('a.txt\0b.txt\0');
      if (command.includes('status --porcelain=v1 -z')) {
        statusCalls++;
        if (statusCalls === 1) return output(' M a.txt\0 M b.txt\0');
        return output();
      }
      if (command.startsWith('cp --') && command.includes('/b.txt')) return output('', 1, 'copy failed');
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    const report = await manager.createWorktree('session');
    const result = await manager.mergeWorktreeBack(report.worktreePath);

    expect(result.merged).toBe(false);
    expect(result.reason).toContain('Rollback restored the main workspace');
    expect(terminalRunCommand.mock.calls.some(([command]) =>
      (command as string).includes('git -C') && (command as string).includes('checkout HEAD'),
    )).toBe(true);
  });

  it('rejects symlink paths before any merge copy', async () => {
    let statusCalls = 0;
    terminalRunCommand.mockImplementation(async (command: string) => {
      if (command === 'uname -s') return output('Linux\n');
      if (command.startsWith('git diff --name-only')) return output();
      if (command.startsWith('git -C') && command.includes('ls-files -z')) return output('link.txt\0');
      if (command.includes('status --porcelain=v1 -z')) {
        statusCalls++;
        return statusCalls === 1 ? output(' M link.txt\0') : output();
      }
      if (command.includes('[ -L')) return output('symlink');
      return output();
    });

    const manager = new FastWorktreeManager('/repo');
    const report = await manager.createWorktree('session');
    const result = await manager.mergeWorktreeBack(report.worktreePath);

    expect(result).toEqual({ merged: false, filesChanged: [], reason: 'symlink-escape:link.txt' });
    expect(terminalRunCommand.mock.calls.some(([command]) => (command as string).startsWith('cp --'))).toBe(false);
  });

  it('does not turn manager failures into a null shared-workspace result', async () => {
    const manager = {
      acquireWorktree: vi.fn().mockRejectedValue(new Error('git unavailable')),
    };
    const brain = { worktrees: manager } as unknown as AgentBrain;

    await expect(AgentBrain.prototype.acquireWorktree.call(brain, 'subagent-1')).rejects.toThrow(
      'git unavailable',
    );
  });
});
