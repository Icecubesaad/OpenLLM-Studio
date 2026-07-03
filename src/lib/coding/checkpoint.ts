import { terminalRunCommand } from './terminal';

export interface Checkpoint {
  stashRef: string;
  message: string;
  timestamp: string;
}

export interface CheckpointResult {
  success: boolean;
  checkpoint?: Checkpoint;
  error?: string;
}

/** Escape a shell argument for git commands run through the terminal channel. */
function shellEscape(arg: string): string {
  if (/^[\w./-]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

async function runGitCommand(
  workspaceRoot: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const command = ['git', ...args.map(shellEscape)].join(' ');

  try {
    const output = await terminalRunCommand(command, workspaceRoot);
    return {
      stdout: output.stdout ?? '',
      stderr: output.stderr ?? '',
      exitCode: output.exit_code ?? 0,
    };
  } catch {
    // Fall back to Node child_process for tests / non-Tauri environments.
    try {
      const { execFile } = await import('node:child_process');
      return await new Promise<{ stdout: string; stderr: string; exitCode: number }>(
        (resolve, reject) => {
          execFile('git', args, { cwd: workspaceRoot }, (err, out, errOut) => {
            if (err) {
              reject(err);
            } else {
              resolve({
                stdout: out.toString(),
                stderr: errOut.toString(),
                exitCode: 0,
              });
            }
          });
        }
      );
    } catch (fallbackErr) {
      const message = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      return { stdout: '', stderr: message, exitCode: 1 };
    }
  }
}

/** Return true when workspaceRoot is inside a git work tree. */
export async function hasGitRepo(workspaceRoot: string): Promise<boolean> {
  const result = await runGitCommand(workspaceRoot, ['rev-parse', '--is-inside-work-tree']);
  return result.exitCode === 0 && result.stdout.trim() === 'true';
}

/** Create a stash snapshot of the current working tree without modifying it. */
export async function createCheckpoint(
  workspaceRoot: string,
  message?: string,
): Promise<CheckpointResult> {
  const repo = await hasGitRepo(workspaceRoot);
  if (!repo) {
    return { success: false, error: 'Workspace is not a git repository' };
  }

  const checkpointMessage = message?.trim() || `agent-checkpoint-${Date.now()}`;
  const result = await runGitCommand(workspaceRoot, ['stash', 'create', checkpointMessage]);

  if (result.exitCode !== 0) {
    return {
      success: false,
      error: `git stash create failed: ${(result.stderr || result.stdout).trim()}`,
    };
  }

  const stashRef = result.stdout.trim();
  if (!stashRef) {
    return { success: false, error: 'git stash create returned an empty ref' };
  }

  return {
    success: true,
    checkpoint: {
      stashRef,
      message: checkpointMessage,
      timestamp: new Date().toISOString(),
    },
  };
}

/** Restore the working tree to a previously created checkpoint. */
export async function undoCheckpoint(
  workspaceRoot: string,
  stashRef: string,
): Promise<{ success: boolean; error?: string }> {
  const repo = await hasGitRepo(workspaceRoot);
  if (!repo) {
    return { success: false, error: 'Workspace is not a git repository' };
  }

  if (!stashRef || !/^[0-9a-f]{7,64}$/i.test(stashRef)) {
    return { success: false, error: 'Invalid stash ref' };
  }

  const storeMessage = `agent-undo-${Date.now()}`;
  const storeResult = await runGitCommand(workspaceRoot, [
    'stash',
    'store',
    '-m',
    storeMessage,
    stashRef,
  ]);

  if (storeResult.exitCode !== 0) {
    return {
      success: false,
      error: `git stash store failed: ${(storeResult.stderr || storeResult.stdout).trim()}`,
    };
  }

  const popResult = await runGitCommand(workspaceRoot, ['stash', 'pop', 'stash@{0}']);
  if (popResult.exitCode === 0) {
    return { success: true };
  }

  // Fallback: apply the stash tree directly to the working tree.
  const checkoutResult = await runGitCommand(workspaceRoot, [
    'checkout',
    stashRef,
    '--',
    '.',
  ]);

  if (checkoutResult.exitCode !== 0) {
    return {
      success: false,
      error: `Failed to restore checkpoint: ${(
        checkoutResult.stderr ||
        checkoutResult.stdout ||
        popResult.stderr ||
        popResult.stdout
      ).trim()}`,
    };
  }

  return { success: true };
}
