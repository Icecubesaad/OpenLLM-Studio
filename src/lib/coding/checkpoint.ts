import { invoke } from '../tauriInvoke';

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

/** Checkpoint refs are capabilities, not arbitrary git object IDs. Keep the
 * issued set per workspace so undo_checkpoint cannot restore an unrelated
 * commit supplied by the model. The set is mirrored to localStorage so
 * persisted rewind points stay usable after an app restart. */
const issuedCheckpointRefs = new Map<string, Set<string>>();

const CHECKPOINT_REF_STORE_PREFIX = 'openllm.checkpoint-refs.';
const MAX_PERSISTED_CHECKPOINT_REFS = 200;

function loadPersistedRefs(key: string): Set<string> {
  const refs = new Set<string>();
  if (typeof localStorage === 'undefined') return refs;
  try {
    const raw = localStorage.getItem(`${CHECKPOINT_REF_STORE_PREFIX}${key}`);
    if (!raw) return refs;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      for (const ref of parsed) {
        if (typeof ref === 'string' && ref) refs.add(ref);
      }
    }
  } catch {
    // Corrupt store — start from an empty set.
  }
  return refs;
}

function persistRefs(key: string, refs: Set<string>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    // Bound growth: drop oldest (insertion order) beyond the cap.
    const values = Array.from(refs);
    const trimmed = values.length > MAX_PERSISTED_CHECKPOINT_REFS
      ? values.slice(values.length - MAX_PERSISTED_CHECKPOINT_REFS)
      : values;
    localStorage.setItem(`${CHECKPOINT_REF_STORE_PREFIX}${key}`, JSON.stringify(trimmed));
  } catch {
    // Storage unavailable — in-memory capability checks still apply.
  }
}

function refsForWorkspace(workspaceRoot: string): Set<string> {
  const key = checkpointWorkspaceKey(workspaceRoot);
  let refs = issuedCheckpointRefs.get(key);
  if (!refs) {
    refs = loadPersistedRefs(key);
    issuedCheckpointRefs.set(key, refs);
  }
  return refs;
}

function checkpointWorkspaceKey(workspaceRoot: string): string {
  return workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

function issueCheckpointRef(workspaceRoot: string, ref: string): void {
  const key = checkpointWorkspaceKey(workspaceRoot);
  const refs = refsForWorkspace(workspaceRoot);
  refs.add(ref);
  issuedCheckpointRefs.set(key, refs);
  persistRefs(key, refs);
}

function wasCheckpointRefIssued(workspaceRoot: string, ref: string): boolean {
  return refsForWorkspace(workspaceRoot).has(ref);
}

function consumeCheckpointRef(workspaceRoot: string, ref: string): void {
  const key = checkpointWorkspaceKey(workspaceRoot);
  const refs = refsForWorkspace(workspaceRoot);
  if (!refs) return;
  refs.delete(ref);
  persistRefs(key, refs);
  if (refs.size === 0) issuedCheckpointRefs.delete(key);
}

async function invalidateRestoredWorkspace(workspaceRoot: string): Promise<void> {
  try {
    const { invalidateHybridIndex } = await import('./hybridIndex');
    invalidateHybridIndex(workspaceRoot);
  } catch {
    // Cache invalidation is best effort; restore success must not be hidden.
  }
}

/** Serialize checkpoint operations per workspace so refs/stash cannot move
 * between the push, apply, and exact ref cleanup steps. */
const checkpointLocks = new Map<string, Promise<void>>();

async function withCheckpointLock<T>(workspaceRoot: string, operation: () => Promise<T>): Promise<T> {
  const key = checkpointWorkspaceKey(workspaceRoot);
  const previous = checkpointLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.then(() => current);
  checkpointLocks.set(key, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (checkpointLocks.get(key) === queued) checkpointLocks.delete(key);
  }
}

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
  // Secret material must never enter a snapshot or an auto-stage: a checkpoint
  // restore (or a `git add --all`) would otherwise copy/stage it verbatim.
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'credentials.json',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  'secrets.yaml',
  'secrets.yml',
  'secrets.json',
]);

/** Glob-style secret suffixes a name-set cannot cover (e.g. `*.pem`). */
const EXCLUDED_SUFFIXES = ['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks'];

function isExcludedName(name: string): boolean {
  if (EXCLUDED_NAMES.has(name)) return true;
  const lower = name.toLowerCase();
  return EXCLUDED_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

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

/** Lazily load Node child_process for explicit unit-test-only Git fixtures. */
async function nodeChildProcess(): Promise<typeof import('node:child_process')> {
  if (!isNode()) throw new Error('Node child_process is not available in the browser');
  return import('node:child_process');
}

async function runGitCommand(
  workspaceRoot: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  // Production checkpoints must use the Rust command with its workspace and
  // argument policy. Never fall back to the generic terminal channel: doing so
  // would let a failed policy command become an arbitrary shell command.
  try {
    const stdout = await invoke<string>('run_checkpoint_git_command', { workspaceRoot, args });
    // A non-string result means the command did not really run.
    if (typeof stdout !== 'string') {
      throw new Error('run_checkpoint_git_command returned no stdout');
    }
    return { stdout, stderr: '', exitCode: 0 };
  } catch (error) {
    // Node-only tests use a direct execFile fixture. This branch is explicitly
    // unavailable to bundled/runtime code and is never a terminal fallback.
    if (isNode() && process.env.NODE_ENV === 'test') {
      try {
        const { execFile } = await nodeChildProcess();
        return await new Promise<{ stdout: string; stderr: string; exitCode: number }>(
          (resolve) => {
            execFile('git', args, { cwd: workspaceRoot }, (err, out, errOut) => {
              resolve({
                stdout: out.toString(),
                stderr: errOut.toString() || (err instanceof Error ? err.message : ''),
                exitCode: err ? 1 : 0,
              });
            });
          },
        );
      } catch (fallbackErr) {
        const message = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        return { stdout: '', stderr: message, exitCode: 1 };
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    return { stdout: '', stderr: message, exitCode: 1 };
  }
}

function isCommitRef(ref: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(ref);
}

function isFilesystemCheckpointRef(ref: string): boolean {
  return /^fs-[A-Za-z0-9-]+$/.test(ref);
}

async function readStashRef(workspaceRoot: string): Promise<string | null> {
  const result = await runGitCommand(workspaceRoot, ['rev-parse', '--verify', 'refs/stash']);
  const ref = result.stdout.trim();
  return result.exitCode === 0 && isCommitRef(ref) ? ref : null;
}

/** Restore refs/stash exactly as it was before a temporary snapshot. */
async function restoreStashRef(
  workspaceRoot: string,
  previous: string | null,
  temporary: string,
): Promise<{ success: boolean; error?: string }> {
  const args = previous
    ? ['update-ref', 'refs/stash', previous, temporary]
    : ['update-ref', '-d', 'refs/stash', temporary];
  const result = await runGitCommand(workspaceRoot, args);
  if (result.exitCode !== 0) {
    return {
      success: false,
      error: (result.stderr || result.stdout).trim() || 'git update-ref failed',
    };
  }
  return { success: true };
}

interface TemporaryGitSnapshot {
  ref: string | null;
  previousStash: string | null;
}

async function createTemporaryGitSnapshot(
  workspaceRoot: string,
  message: string,
  keepIndex = false,
): Promise<{ success: boolean; snapshot?: TemporaryGitSnapshot; error?: string }> {
  const previousStash = await readStashRef(workspaceRoot);
  const args = [
    'stash',
    'push',
    '--include-untracked',
    ...(keepIndex ? ['--keep-index'] : []),
    '--message',
    message,
    '--',
    ...gitPathspecArgs(),
  ];
  const result = await runGitCommand(workspaceRoot, args);
  if (result.exitCode !== 0) {
    return {
      success: false,
      error: `git stash push failed: ${(result.stderr || result.stdout).trim()}`,
    };
  }

  const currentStash = await readStashRef(workspaceRoot);
  // No new ref means there were no eligible changes. An unchanged ref means
  // the repository already had a stash and the push was a no-op.
  if (!currentStash || currentStash === previousStash) {
    return { success: true, snapshot: { ref: null, previousStash } };
  }
  return { success: true, snapshot: { ref: currentStash, previousStash } };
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
    if (isExcludedName(entry.name)) continue;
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
    if (isExcludedName(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      try {
        if (!(await fs.stat(dstPath)).isDirectory()) {
          await fs.rm(dstPath, { recursive: true, force: true });
        }
      } catch {
        // The destination entry may not exist yet.
      }
      await syncDirectory(srcPath, dstPath);
    } else {
      try {
        if ((await fs.stat(dstPath)).isDirectory()) {
          await fs.rm(dstPath, { recursive: true, force: true });
        }
      } catch {
        // The destination entry may not exist yet.
      }
      await fs.copyFile(srcPath, dstPath);
    }
  }

  for (const entry of dstEntries) {
    if (isExcludedName(entry.name)) continue;
    if (!srcNames.has(entry.name)) {
      const dstPath = path.join(dst, entry.name);
      await fs.rm(dstPath, { recursive: true, force: true });
    }
  }
}

function gitPathIsExcluded(filePath: string): boolean {
  const parts = filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);
  return parts.some((part) => isExcludedName(part));
}

function splitGitPaths(output: string): string[] {
  return output.split('\0').filter(Boolean);
}

function gitPathspecArgs(): string[] {
  return [
    '.',
    ...Array.from(EXCLUDED_NAMES).map((name) => `:(exclude)${name}`),
    ...EXCLUDED_SUFFIXES.map((suffix) => `:(exclude)*${suffix}`),
  ];
}

function gitCleanArgs(): string[] {
  return [
    'clean',
    '-fd',
    ...Array.from(EXCLUDED_NAMES).flatMap((name) => ['-e', name]),
    ...EXCLUDED_SUFFIXES.flatMap((suffix) => ['-e', `*${suffix}`]),
  ];
}

/**
 * Create a snapshot of the current working tree without modifying it.
 *
 * - If the workspace is a git repository, creates a temporary stash commit
 *   containing tracked and untracked files, then returns its SHA. The stash is
 *   applied back and dropped so creating a checkpoint remains non-destructive.
 * - Otherwise, copies the workspace contents into `.openllm/checkpoints`.
 */
export async function createCheckpoint(
  workspaceRoot: string,
  message?: string,
): Promise<CheckpointResult> {
  return withCheckpointLock(workspaceRoot, async () => {
    const checkpointMessage = message?.trim() || `agent-checkpoint-${Date.now()}`;
    const timestamp = new Date().toISOString();

    const repo = await hasGitRepo(workspaceRoot);
    if (repo) {
      const temporary = await createTemporaryGitSnapshot(
        workspaceRoot,
        checkpointMessage,
        true,
      );
      if (!temporary.success || !temporary.snapshot) {
        return { success: false, error: temporary.error || 'Failed to create checkpoint snapshot' };
      }

      let stashRef: string;
      if (!temporary.snapshot.ref) {
        const headResult = await runGitCommand(workspaceRoot, ['rev-parse', 'HEAD']);
        if (headResult.exitCode !== 0 || !isCommitRef(headResult.stdout.trim())) {
          return {
            success: false,
            error: `git rev-parse HEAD failed: ${(headResult.stderr || headResult.stdout).trim()}`,
          };
        }
        stashRef = headResult.stdout.trim();
      } else {
        stashRef = temporary.snapshot.ref;
        const restoreResult = await runGitCommand(workspaceRoot, [
          'stash',
          'apply',
          '--index',
          stashRef,
        ]);
        if (restoreResult.exitCode !== 0) {
          return {
            success: false,
            error: `Failed to restore worktree after checkpoint: ${(restoreResult.stderr || restoreResult.stdout).trim()}`,
          };
        }

        const cleanup = await restoreStashRef(
          workspaceRoot,
          temporary.snapshot.previousStash,
          stashRef,
        );
        if (!cleanup.success) {
          return {
            success: false,
            error: `Checkpoint was created but its temporary stash could not be removed safely: ${cleanup.error}`,
          };
        }
      }

      if (!isCommitRef(stashRef)) {
        return { success: false, error: 'Git checkpoint did not produce a valid commit ref' };
      }

      issueCheckpointRef(workspaceRoot, stashRef);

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
    const id = `fs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const snapshotPath = path.join(checkpointsRoot, id);
    try {
      await fs.mkdir(checkpointsRoot, { recursive: true });
      await fs.mkdir(snapshotPath, { recursive: true });
      await copyDirectoryContents(workspaceRoot, snapshotPath);
    } catch (error) {
      await fs.rm(snapshotPath, { recursive: true, force: true }).catch(() => undefined);
      return {
        success: false,
        error: `Failed to create filesystem checkpoint: ${error}`,
      };
    }

    issueCheckpointRef(workspaceRoot, id);
    return {
      success: true,
      checkpoint: {
        type: 'filesystem',
        stashRef: id,
        message: checkpointMessage,
        timestamp,
      },
    };
  });
}

/**
 * Restore the working tree to a previously created checkpoint.
 *
 * - Git stash checkpoints reset to the stash base and apply the complete stash,
 *   restoring tracked and untracked files (including the index state).
 * - Clean git checkpoints restore tracked files directly from their commit.
 * - Filesystem checkpoints are restored by copying the saved snapshot back and
 *   removing files that were created after the snapshot.
 */
export async function undoCheckpoint(
  workspaceRoot: string,
  stashRef: string,
): Promise<{ success: boolean; error?: string }> {
  return withCheckpointLock(workspaceRoot, async () => {
    if (!stashRef) {
      return { success: false, error: 'Invalid checkpoint ref' };
    }

    if (!wasCheckpointRefIssued(workspaceRoot, stashRef)) {
      return { success: false, error: 'Checkpoint ref was not issued by create_checkpoint' };
    }

    // Filesystem checkpoints are identified by a generated, non-traversable ref.
    if (stashRef.startsWith('fs-')) {
      if (!isFilesystemCheckpointRef(stashRef)) {
        return { success: false, error: 'Invalid filesystem checkpoint ref' };
      }
      if (!isNode()) {
        return {
          success: false,
          error: 'Filesystem checkpoints are not supported in the browser runtime; use a git workspace.',
        };
      }

      const path = await nodePath();
      const fs = await nodeFs();
      const checkpointsRoot = path.join(workspaceRoot, CHECKPOINT_DIR);
      const snapshotPath = path.join(checkpointsRoot, stashRef);
      const backupPath = path.join(
        checkpointsRoot,
        `restore-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      );
      try {
        const stat = await fs.stat(snapshotPath);
        if (!stat.isDirectory()) {
          return { success: false, error: 'Filesystem checkpoint not found' };
        }
      } catch {
        return { success: false, error: 'Filesystem checkpoint not found' };
      }

      // Keep a local rollback snapshot until the restore has completed. A
      // partial copy must not leave the workspace in an unknown state.
      try {
        await copyDirectoryContents(workspaceRoot, backupPath);
        await syncDirectory(snapshotPath, workspaceRoot);
        await fs.rm(snapshotPath, { recursive: true, force: true });
        await fs.rm(backupPath, { recursive: true, force: true });
        await invalidateRestoredWorkspace(workspaceRoot);
        consumeCheckpointRef(workspaceRoot, stashRef);
        return { success: true };
      } catch (error) {
        let rollbackError = '';
        try {
          await syncDirectory(backupPath, workspaceRoot);
        } catch (rollback) {
          rollbackError = ` Rollback also failed: ${rollback}`;
        }
        await fs.rm(backupPath, { recursive: true, force: true }).catch(() => undefined);
        return {
          success: false,
          error: `Failed to restore filesystem checkpoint: ${error}.${rollbackError}`,
        };
      }
    }

    // Git checkpoint.
    const repo = await hasGitRepo(workspaceRoot);
    if (!repo) {
      return { success: false, error: 'Workspace is not a git repository' };
    }

    if (!isCommitRef(stashRef)) {
      return { success: false, error: 'Invalid stash ref' };
    }

    const commitCheck = await runGitCommand(workspaceRoot, ['cat-file', '-e', `${stashRef}^{commit}`]);
    if (commitCheck.exitCode !== 0) {
      return { success: false, error: 'Invalid checkpoint commit ref' };
    }

    const safety = await createTemporaryGitSnapshot(
      workspaceRoot,
      `openllm-restore-safety-${Date.now()}`,
    );
    if (!safety.success || !safety.snapshot) {
      return { success: false, error: safety.error || 'Could not create restore safety snapshot' };
    }

    const failAndRollback = async (error: string): Promise<{ success: boolean; error?: string }> => {
      if (!safety.snapshot?.ref) return { success: false, error };
      const restored = await runGitCommand(workspaceRoot, [
        'stash',
        'apply',
        '--index',
        safety.snapshot.ref,
      ]);
      const cleanup = restored.exitCode === 0
        ? await restoreStashRef(workspaceRoot, safety.snapshot.previousStash, safety.snapshot.ref)
        : { success: false, error: 'safety snapshot apply failed' };
      const rollbackDetails = restored.exitCode !== 0
        ? ` Rollback failed: ${(restored.stderr || restored.stdout).trim()}`
        : !cleanup.success
          ? ` Rollback succeeded but its temporary ref could not be cleaned up: ${cleanup.error}`
          : '';
      return { success: false, error: `${error}${rollbackDetails}` };
    };

  const snapshotFilesResult = await runGitCommand(workspaceRoot, [
    'ls-tree',
    '-r',
    '-z',
    '--name-only',
    stashRef,
  ]);
  if (snapshotFilesResult.exitCode !== 0) {
    return failAndRollback(`Invalid checkpoint ref: ${(snapshotFilesResult.stderr || snapshotFilesResult.stdout).trim()}`);
  }
  const snapshotFiles = new Set(splitGitPaths(snapshotFilesResult.stdout));

  const currentFilesResult = await runGitCommand(workspaceRoot, ['ls-files', '-z']);
  if (currentFilesResult.exitCode !== 0) {
    return failAndRollback(`Failed to inspect tracked files before checkpoint restore: ${(currentFilesResult.stderr || currentFilesResult.stdout).trim()}`);
  }

  // Remove tracked paths added after the checkpoint before checkout, so a new
  // directory/file shape cannot block a path from the snapshot tree.
  for (const filePath of splitGitPaths(currentFilesResult.stdout)) {
    if (snapshotFiles.has(filePath) || gitPathIsExcluded(filePath)) continue;
    const removeResult = await runGitCommand(workspaceRoot, ['rm', '-f', '--', filePath]);
    if (removeResult.exitCode !== 0) {
      return failAndRollback(`Failed to remove file created after checkpoint: ${(removeResult.stderr || removeResult.stdout).trim()}`);
    }
  }

  // Remove untracked files before checkout so they cannot block a tracked file
  // that was deleted or renamed after the checkpoint.
  const cleanResult = await runGitCommand(workspaceRoot, gitCleanArgs());
  if (cleanResult.exitCode !== 0) {
    return failAndRollback(`Failed to remove files created after checkpoint: ${(cleanResult.stderr || cleanResult.stdout).trim()}`);
  }

  // `git stash show` distinguishes a stash commit from a clean checkpoint
  // whose ref is simply HEAD. Applying a stash from its first parent is
  // important: checking out the stash tree first would apply its tracked diff
  // twice and would lose the checkpoint's staged/unstaged distinction.
  const stashLikeResult = await runGitCommand(workspaceRoot, [
    'stash',
    'show',
    '--no-patch',
    stashRef,
  ]);

  if (stashLikeResult.exitCode === 0) {
    const parentResult = await runGitCommand(workspaceRoot, [
      'rev-parse',
      `${stashRef}^1`,
    ]);
    if (parentResult.exitCode !== 0 || !parentResult.stdout.trim()) {
      return failAndRollback(`Failed to find checkpoint base: ${(parentResult.stderr || parentResult.stdout).trim()}`);
    }

    const checkoutBaseResult = await runGitCommand(workspaceRoot, [
      'checkout',
      parentResult.stdout.trim(),
      '--',
      ...gitPathspecArgs(),
    ]);
    if (checkoutBaseResult.exitCode !== 0) {
      return failAndRollback(`Failed to prepare checkpoint restore: ${(checkoutBaseResult.stderr || checkoutBaseResult.stdout).trim()}`);
    }

    const applyResult = await runGitCommand(workspaceRoot, [
      'stash',
      'apply',
      '--index',
      stashRef,
    ]);
    if (applyResult.exitCode !== 0) {
      return failAndRollback(`Failed to restore checkpoint: ${(applyResult.stderr || applyResult.stdout).trim()}`);
    }
  } else {
    const checkoutResult = await runGitCommand(workspaceRoot, [
      'checkout',
      stashRef,
      '--',
      ...gitPathspecArgs(),
    ]);

    if (checkoutResult.exitCode !== 0) {
      return failAndRollback(`Failed to restore checkpoint: ${(checkoutResult.stderr || checkoutResult.stdout).trim()}`);
    }
  }

  if (safety.snapshot.ref) {
    const cleanup = await restoreStashRef(
      workspaceRoot,
      safety.snapshot.previousStash,
      safety.snapshot.ref,
    );
    if (!cleanup.success) {
      return {
        success: false,
        error: `Checkpoint restored, but its temporary safety snapshot could not be removed: ${cleanup.error}`,
      };
    }
  }
  await invalidateRestoredWorkspace(workspaceRoot);
  consumeCheckpointRef(workspaceRoot, stashRef);
  return { success: true };
  });
}
