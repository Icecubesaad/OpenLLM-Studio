import { invoke } from '@tauri-apps/api/core';
import { terminalRunCommand } from './terminal';

export interface Checkpoint {
  /** Snapshot backend used for this checkpoint. */
  type: 'git' | 'filesystem';
  /** Reference used to restore the checkpoint. */
  stashRef: string;
  message: string;
  timestamp: string;
}

export interface CheckpointResult {
  success: boolean;
  checkpoint?: Checkpoint;
  error?: string;
}

const CHECKPOINT_DIR = '.openllm/checkpoints';

/** Directories/files that should never be snapshotted or overwritten. */
const EXCLUDED_NAMES = new Set([
  '.openllm',
  '.git',
  'node_modules',
  'target',
  'dist',
  'build',
  '.venv',
  'venv',
  '__pycache__',
]);

/** Detect whether we are running in a Node-like environment (vitest, tests). */
function isNode(): boolean {
  try {
    return (
      typeof process !== 'undefined' &&
      typeof process.versions === 'object' &&
      process.versions.node != null
    );
  } catch {
    return false;
  }
}

/** Lazily load Node fs only when needed, keeping the browser bundle free of node:fs. */
async function nodeFs(): Promise<typeof import('node:fs').promises> {
  if (!isNode()) throw new Error('Node fs is not available in the browser');
  const mod = await import('node:fs');
  return mod.promises;
}

/** Lazily load Node path only when needed. */
async function nodePath(): Promise<typeof import('node:path')> {
  if (!isNode()) throw new Error('Node path is not available in the browser');
  return import('node:path');
}

/** Lazily load Node child_process only when needed. */
async function nodeChildProcess(): Promise<typeof import('node:child_process')> {
  if (!isNode()) throw new Error('Node child_process is not available in the browser');
  return import('node:child_process');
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
  // Preferred channel: the Rust `run_git_command` invoke (spawns git directly,
  // CREATE_NO_WINDOW, 60s timeout). The branch dropdown and Git view use this
  // channel and it works even when the interactive terminal channel is
  // unavailable (sandboxed Windows environments) — the previous terminal-based
  // implementation silently failed there, breaking every rewind checkpoint.
  try {
    const stdout = await invoke<string>('run_git_command', { workspaceRoot, args });
    // A non-string result (undefined in test mocks / no Tauri runtime) means
    // the invoke did not really run — fall through to a real channel instead
    // of pretending success with empty stdout (which would break hasGitRepo).
    if (typeof stdout !== 'string') {
      throw new Error('run_git_command returned no stdout');
    }
    return { stdout, stderr: '', exitCode: 0 };
  } catch {
    // Fall back to the terminal channel (older deployments / tests).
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
        const { execFile } = await nodeChildProcess();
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
          },
        );
      } catch (fallbackErr) {
        const message = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        return { stdout: '', stderr: message, exitCode: 1 };
      }
    }
  }
}

/** Return true when workspaceRoot is inside a git work tree. */
export async function hasGitRepo(workspaceRoot: string): Promise<boolean> {
  const result = await runGitCommand(workspaceRoot, ['rev-parse', '--is-inside-work-tree']);
  return result.exitCode === 0 && result.stdout.trim() === 'true';
}

/**
 * Copy the contents of a directory into another directory, skipping excluded
 * names. Existing files in the destination are overwritten.
 */
async function copyDirectoryContents(src: string, dst: string): Promise<void> {
  const fs = await nodeFs();
  const path = await nodePath();
  await fs.mkdir(dst, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (EXCLUDED_NAMES.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryContents(srcPath, dstPath);
    } else {
      await fs.copyFile(srcPath, dstPath);
    }
  }
}

/**
 * Synchronize destination directory with the source directory.
 * Copies/overwrites files from src into dst and removes dst entries that do
 * not exist in src. Excluded names are never touched or removed.
 */
async function syncDirectory(src: string, dst: string): Promise<void> {
  const fs = await nodeFs();
  const path = await nodePath();
  await fs.mkdir(dst, { recursive: true });
  const [srcEntries, dstEntries] = await Promise.all([
    fs.readdir(src, { withFileTypes: true }),
    fs.readdir(dst, { withFileTypes: true }),
  ]);
  const srcNames = new Set(srcEntries.map((e) => e.name));

  for (const entry of srcEntries) {
    if (EXCLUDED_NAMES.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      await syncDirectory(srcPath, dstPath);
    } else {
      await fs.copyFile(srcPath, dstPath);
    }
  }

  for (const entry of dstEntries) {
    if (EXCLUDED_NAMES.has(entry.name)) continue;
    if (!srcNames.has(entry.name)) {
      const dstPath = path.join(dst, entry.name);
      await fs.rm(dstPath, { recursive: true, force: true });
    }
  }
}

/**
 * Create a snapshot of the current working tree without modifying it.
 *
 * - If the workspace is a git repository, creates a git stash commit and
 *   returns its SHA.
 * - Otherwise, copies the workspace contents into `.openllm/checkpoints`.
 */
export async function createCheckpoint(
  workspaceRoot: string,
  message?: string,
): Promise<CheckpointResult> {
  const checkpointMessage = message?.trim() || `agent-checkpoint-${Date.now()}`;
  const timestamp = new Date().toISOString();

  const repo = await hasGitRepo(workspaceRoot);
  if (repo) {
    const result = await runGitCommand(workspaceRoot, [
      'stash',
      'create',
      checkpointMessage,
    ]);

    if (result.exitCode !== 0) {
      return {
        success: false,
        error: `git stash create failed: ${(result.stderr || result.stdout).trim()}`,
      };
    }

    let stashRef = result.stdout.trim();

    // `git stash create` returns an empty string when the working tree is
    // clean. In that case the current HEAD is already a perfect snapshot.
    if (!stashRef) {
      const headResult = await runGitCommand(workspaceRoot, ['rev-parse', 'HEAD']);
      if (headResult.exitCode !== 0) {
        return {
          success: false,
          error: `git rev-parse HEAD failed: ${(headResult.stderr || headResult.stdout).trim()}`,
        };
      }
      stashRef = headResult.stdout.trim();
    }

    if (!stashRef) {
      return { success: false, error: 'git stash create returned an empty ref' };
    }

    return {
      success: true,
      checkpoint: {
        type: 'git',
        stashRef,
        message: checkpointMessage,
        timestamp,
      },
    };
  }

  // Filesystem fallback for non-git workspaces (Node/tests only).
  if (!isNode()) {
    return {
      success: false,
      error: 'Filesystem checkpoints are not supported in the browser runtime; use a git workspace.',
    };
  }

  const path = await nodePath();
  const fs = await nodeFs();
  const checkpointsRoot = path.join(workspaceRoot, CHECKPOINT_DIR);
  await fs.mkdir(checkpointsRoot, { recursive: true });

  const id = `fs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const snapshotPath = path.join(checkpointsRoot, id);
  await fs.mkdir(snapshotPath, { recursive: true });
  await copyDirectoryContents(workspaceRoot, snapshotPath);

  return {
    success: true,
    checkpoint: {
      type: 'filesystem',
      stashRef: id,
      message: checkpointMessage,
      timestamp,
    },
  };
}

/**
 * Restore the working tree to a previously created checkpoint.
 *
 * - Git checkpoints are restored with `git checkout <stashRef> -- .`.
 * - Filesystem checkpoints are restored by copying the saved snapshot back and
 *   removing files that were created after the snapshot.
 */
export async function undoCheckpoint(
  workspaceRoot: string,
  stashRef: string,
): Promise<{ success: boolean; error?: string }> {
  if (!stashRef) {
    return { success: false, error: 'Invalid checkpoint ref' };
  }

  // Filesystem checkpoints are identified by their 'fs-' prefix.
  if (stashRef.startsWith('fs-')) {
    if (!isNode()) {
      return {
        success: false,
        error: 'Filesystem checkpoints are not supported in the browser runtime; use a git workspace.',
      };
    }

    const path = await nodePath();
    const fs = await nodeFs();
    const snapshotPath = path.join(workspaceRoot, CHECKPOINT_DIR, stashRef);
    try {
      const stat = await fs.stat(snapshotPath);
      if (!stat.isDirectory()) {
        return { success: false, error: 'Filesystem checkpoint not found' };
      }
    } catch {
      return { success: false, error: 'Filesystem checkpoint not found' };
    }

    await syncDirectory(snapshotPath, workspaceRoot);
    await fs.rm(snapshotPath, { recursive: true, force: true });
    return { success: true };
  }

  // Git checkpoint.
  const repo = await hasGitRepo(workspaceRoot);
  if (!repo) {
    return { success: false, error: 'Workspace is not a git repository' };
  }

  if (!/^[0-9a-f]{7,64}$/i.test(stashRef)) {
    return { success: false, error: 'Invalid stash ref' };
  }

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
        checkoutResult.stderr || checkoutResult.stdout
      ).trim()}`,
    };
  }

  return { success: true };
}
