/**
 * Fast Worktree — high-performance git worktree management for parallel agents.
 *
 * Worktree commands run through the terminal IPC, which accepts a shell
 * command string rather than an argv array. Every value supplied to a command
 * is therefore quoted for the shell used by the terminal runner.
 */

import { terminalRunCommand, type CommandOutput } from './terminal';

export type WorktreePlatform = 'linux' | 'macos' | 'windows';

/** Quote a complete shell argument for the platform used by terminal.ts. */
export function shellQuote(value: string, platform: WorktreePlatform): string {
  if (platform === 'windows') {
    // terminal.ts switches to cmd.exe when these sequences appear anywhere in
    // the command text, even inside a PowerShell-quoted argument. Refuse such
    // paths rather than changing shells and weakening the quoting guarantee.
    if (/&&|\|\||\$\(|;;/.test(value)) {
      throw new Error('Windows worktree paths cannot contain shell-routing sequences');
    }
    // terminal_run_command uses PowerShell for standalone Windows commands.
    return `'${value.split("'").join("''")}'`;
  }

  // POSIX shells only treat a single quote as literal inside a single-quoted
  // word when it is closed, escaped, and opened again.
  return `'${value.split("'").join(`'"'"'`)}'`;
}

function safeBranchPart(value: string, fallback: string): string {
  const part = value
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return part || fallback;
}

function normalizeRelativePath(value: string): string {
  return value;
}

function isSafeRelativePath(value: string): boolean {
  const normalized = normalizeRelativePath(value);
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\\') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.includes('\0')
  ) {
    return false;
  }

  return normalized.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

interface WorktreeChange {
  code: string;
  path: string;
}

/** Parse `git status --porcelain=v1 -z` without allowing path text to become syntax. */
function parsePorcelainStatus(output: string): WorktreeChange[] | null {
  if (!output) return [];

  const records = output.split('\0');
  if (records[records.length - 1] === '') records.pop();

  const changes: WorktreeChange[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record || record.length < 4 || record[2] !== ' ') return null;

    const code = record.slice(0, 2);
    let path = record.slice(3);
    if (code.includes('R') || code.includes('C')) {
      const renamedPath = records[++index];
      if (renamedPath === undefined || !renamedPath) return null;

      // A rename is represented as delete-old + add-new for the copy-back
      // operation. A copy only needs the new path.
      if (code.includes('R')) changes.push({ code: 'D ', path });
      path = renamedPath;
      changes.push({ code: 'A ', path });
      continue;
    }

    changes.push({ code, path });
  }

  return changes;
}

function commandFailure(action: string, result: CommandOutput): Error {
  const detail = (result.stderr || result.stdout || `exit code ${result.exit_code}`).trim().slice(0, 400);
  return new Error(`${action} failed${detail ? `: ${detail}` : ''}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Types ──

export interface WorktreeRecord {
  id: string;
  path: string;
  branch: string;
  createdAt: string;
  lastUsedAt: string;
  status: 'active' | 'idle' | 'stale' | 'awaiting-review' | 'removed';
  /** Agent session ID using this worktree, if any. */
  sessionId: string | null;
  /** Whether this worktree was created from the pool. */
  fromPool: boolean;
}

export interface WorktreePoolConfig {
  /** Number of worktrees to keep pre-created. */
  poolSize: number;
  /** Maximum age in seconds before a worktree is considered stale. */
  maxAgeSecs: number;
  /** Whether to auto-GC stale worktrees. */
  autoGc: boolean;
  /** GC interval in seconds. */
  gcIntervalSecs: number;
  /** Whether to replicate dirty files from the main worktree. */
  replicateDirty: boolean;
  /** Whether to copy ignored files (node_modules, etc.). */
  copyIgnored: boolean;
}

export const DEFAULT_POOL_CONFIG: WorktreePoolConfig = {
  poolSize: 3,
  maxAgeSecs: 3600,
  autoGc: true,
  gcIntervalSecs: 300,
  replicateDirty: true,
  copyIgnored: false,
};

export interface WorktreeReport {
  worktreePath: string;
  branch: string;
  filesCopied: number;
  creationMode: 'cow' | 'git-worktree' | 'copy';
  durationMs: number;
}

// ── Worktree Manager ──

export class FastWorktreeManager {
  private repoRoot: string;
  private config: WorktreePoolConfig;
  private pool: WorktreeRecord[] = [];
  private worktreeBase: string;
  private idSequence = 0;
  private platformPromise: Promise<WorktreePlatform> | null = null;

  constructor(repoRoot: string, config: Partial<WorktreePoolConfig> = {}) {
    const trimmedRoot = repoRoot.replace(/[/\\]+$/, '');
    this.repoRoot = trimmedRoot || (repoRoot.startsWith('/') ? '/' : repoRoot);
    if (!this.repoRoot) throw new Error('A repository root is required for worktree management');
    this.config = { ...DEFAULT_POOL_CONFIG, ...config };
    this.worktreeBase = `${this.repoRoot}/.openllm/worktrees`;
  }

  private nextWorktreeId(): string {
    this.idSequence++;
    return `wt-${Date.now().toString(36)}-${this.idSequence.toString(36)}`;
  }

  private async getPlatform(): Promise<WorktreePlatform> {
    if (!this.platformPromise) this.platformPromise = this.detectPlatform();
    return this.platformPromise;
  }

  private async runChecked(command: string, action: string): Promise<CommandOutput> {
    const result = await terminalRunCommand(command, this.repoRoot);
    if (result.exit_code !== 0) throw commandFailure(action, result);
    return result;
  }

  private mkdirCommand(platform: WorktreePlatform, path: string): string {
    const quoted = shellQuote(path, platform);
    return platform === 'windows'
      ? `New-Item -ItemType Directory -Force -Path ${quoted}`
      : `mkdir -p ${quoted}`;
  }

  private copyCommand(platform: WorktreePlatform, source: string, destination: string): string {
    const quotedSource = shellQuote(source, platform);
    const quotedDestination = shellQuote(destination, platform);
    return platform === 'windows'
      ? `Copy-Item -LiteralPath ${quotedSource} -Destination ${quotedDestination} -Force`
      : `cp -- ${quotedSource} ${quotedDestination}`;
  }

  private removePathCommand(platform: WorktreePlatform, path: string): string {
    const quoted = shellQuote(path, platform);
    return platform === 'windows'
      ? `Remove-Item -LiteralPath ${quoted} -Recurse -Force -ErrorAction SilentlyContinue`
      : `rm -rf -- ${quoted}`;
  }

  /** Check the path and its parents without dereferencing a symlink. */
  private symlinkCheckCommand(platform: WorktreePlatform, path: string): string {
    const quoted = shellQuote(path, platform);
    if (platform === 'windows') {
      return `$item = Get-Item -LiteralPath ${quoted} -Force -ErrorAction SilentlyContinue; ` +
        `if ($null -ne $item -and $null -ne $item.LinkType) { 'symlink' } else { 'safe' }`;
    }
    return `p=${quoted}; while [ "$p" != "/" ] && [ "$p" != "." ]; do ` +
      `if [ -L "$p" ]; then printf symlink; exit 0; fi; p=$(dirname -- "$p"); ` +
      `done; printf safe`;
  }

  private restoreMainPathCommand(platform: WorktreePlatform, path: string): string {
    const root = shellQuote(this.repoRoot, platform);
    const relative = shellQuote(path, platform);
    const destination = shellQuote(`${this.repoRoot}/${path}`, platform);
    if (platform === 'windows') {
      return `git -C ${root} checkout HEAD -- ${relative}; ` +
        `if ($LASTEXITCODE -ne 0) { Remove-Item -LiteralPath ${destination} -Recurse -Force -ErrorAction SilentlyContinue }`;
    }
    return `git -C ${root} checkout HEAD -- ${relative} >/dev/null 2>&1 || rm -rf -- ${destination}`;
  }

  private parentPath(path: string): string {
    const separator = path.lastIndexOf('/');
    return separator > 0 ? path.slice(0, separator) : this.repoRoot;
  }

  /** Create a new worktree for an agent session. */
  async createWorktree(
    sessionId: string,
    branchPrefix: string = 'agent',
    options?: { replicateDirty?: boolean },
  ): Promise<WorktreeReport> {
    const startTime = Date.now();
    const id = this.nextWorktreeId();
    const branch = `${safeBranchPart(branchPrefix, 'agent')}/${id}-${safeBranchPart(sessionId.slice(0, 8), 'session')}`;
    const worktreePath = `${this.worktreeBase}/${id}`;
    const platform = await this.getPlatform();
    let worktreeAdded = false;

    try {
      // `git worktree add` resolves upward: run inside a plain (non-repo)
      // workspace it silently checks out the nearest PARENT repository — the
      // worktree then contains the entire outer repo, and agents "edit files"
      // in that copy instead of the real workspace. Require the workspace to
      // BE the repo root; otherwise fail closed into the loud shared fallback.
      const toplevel = await terminalRunCommand(
        'git rev-parse --show-toplevel',
        this.repoRoot,
      );
      if (toplevel.exit_code !== 0) {
        throw new Error('workspace is not inside a git repository');
      }
      const toplevelPath = (toplevel.stdout || '').trim().replace(/[/\\]+$/, '');
      const sameRoot =
        toplevelPath === this.repoRoot ||
        (toplevelPath.toLowerCase() === this.repoRoot.toLowerCase());
      if (!sameRoot) {
        throw new Error(
          `workspace ${this.repoRoot} is not the repository root (${toplevelPath}) — refusing to check out the outer repo into a worktree`,
        );
      }
      await this.runChecked(
        this.mkdirCommand(platform, this.worktreeBase),
        'create worktree directory',
      );

      // Do not fall back to a detached worktree after this fails. A detached
      // fallback made a failed branch setup look successful and hid isolation
      // failures from the caller.
      await this.runChecked(
        `git worktree add -b ${shellQuote(branch, platform)} ${shellQuote(worktreePath, platform)} HEAD`,
        'create git worktree',
      );
      worktreeAdded = true;

      if (options?.replicateDirty ?? this.config.replicateDirty) {
        const dirtyResult = await this.runChecked(
          'git diff --name-only -z --diff-filter=ACMR --no-renames HEAD',
          'list dirty files',
        );
        const dirtyFiles = dirtyResult.stdout.split('\0').filter(Boolean);
        for (const rawFile of dirtyFiles) {
          if (!isSafeRelativePath(rawFile)) {
            throw new Error(`refusing unsafe dirty path: ${JSON.stringify(rawFile)}`);
          }

          const file = normalizeRelativePath(rawFile);
          const source = `${this.repoRoot}/${file}`;
          const destination = `${worktreePath}/${file}`;
          const sourceLink = await terminalRunCommand(
            this.symlinkCheckCommand(platform, source),
            this.repoRoot,
          );
          if (sourceLink.exit_code !== 0 || /symlink/i.test(sourceLink.stdout || '')) {
            throw new Error(`refusing symlink dirty path: ${file}`);
          }
          await this.runChecked(
            this.mkdirCommand(platform, this.parentPath(destination)),
            `prepare dirty file ${file}`,
          );
          await this.runChecked(
            this.copyCommand(platform, source, destination),
            `replicate dirty file ${file}`,
          );
        }
      }

      const countResult = await this.runChecked(
        `git -C ${shellQuote(worktreePath, platform)} ls-files -z`,
        'count worktree files',
      );
      const filesCopied = countResult.stdout.split('\0').filter(Boolean).length;

      const now = new Date().toISOString();
      const record: WorktreeRecord = {
        id,
        path: worktreePath,
        branch,
        createdAt: now,
        lastUsedAt: now,
        status: 'active',
        sessionId,
        fromPool: false,
      };
      this.pool.push(record);

      return {
        worktreePath,
        branch,
        filesCopied,
        creationMode: 'git-worktree',
        durationMs: Date.now() - startTime,
      };
    } catch (error) {
      if (worktreeAdded) {
        await this.cleanupFailedWorktree(worktreePath, branch, platform);
      }
      throw new Error(`Worktree ${id} creation failed: ${errorMessage(error)}`);
    }
  }

  private async cleanupFailedWorktree(
    worktreePath: string,
    branch: string,
    platform: WorktreePlatform,
  ): Promise<void> {
    try {
      await terminalRunCommand(
        `git worktree remove --force ${shellQuote(worktreePath, platform)}`,
        this.repoRoot,
      );
    } catch {
      // Preserve the original creation failure; cleanup is best effort.
    }
    try {
      await terminalRunCommand(
        `git branch -D ${shellQuote(branch, platform)}`,
        this.repoRoot,
      );
    } catch {
      // A leftover branch is safe; it cannot point an agent at the main tree.
    }
  }

  /** Get or create a worktree from the pool. */
  async acquireWorktree(sessionId: string): Promise<WorktreeRecord> {
    const idle = this.pool.find((w) => w.status === 'idle');
    if (idle) {
      const clean = await this.isWorktreeClean(idle);
      if (!clean) {
        idle.status = 'awaiting-review';
        throw new Error(`Worktree ${idle.id} was not clean when acquired; it remains isolated for review`);
      }
      idle.status = 'active';
      idle.sessionId = sessionId;
      idle.lastUsedAt = new Date().toISOString();
      return { ...idle };
    }

    const report = await this.createWorktree(sessionId);
    const record = this.pool.find((w) => w.path === report.worktreePath);
    if (!record) throw new Error('Worktree was created without a tracked record');
    return { ...record };
  }

  private async isWorktreeClean(worktree: WorktreeRecord): Promise<boolean> {
    const platform = await this.getPlatform();
    const status = await terminalRunCommand(
      `git -C ${shellQuote(worktree.path, platform)} status --porcelain=v1 -z --untracked-files=all`,
      this.repoRoot,
    );
    return status.exit_code === 0 && !status.stdout;
  }

  /** Resolve a worktree by its id OR its path. */
  private resolveWorktree(idOrPath: string): WorktreeRecord | undefined {
    return this.pool.find((w) => w.id === idOrPath || w.path === idOrPath);
  }

  /** Release a worktree back to the pool (matches by id or path). */
  releaseWorktree(worktreeId: string): void {
    const wt = this.resolveWorktree(worktreeId);
    if (wt) {
      wt.status = 'idle';
      wt.sessionId = null;
      wt.lastUsedAt = new Date().toISOString();
    }
  }

  /** Keep dirty work isolated until an explicit user decision is made. */
  markAwaitingReview(worktreeId: string): boolean {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return false;
    wt.status = 'awaiting-review';
    wt.lastUsedAt = new Date().toISOString();
    return true;
  }

  /** Remove a worktree without ever force-deleting its branch. */
  async removeWorktree(worktreeId: string, opts?: { force?: boolean }): Promise<boolean> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return false;

    const platform = await this.getPlatform();
    const status = await terminalRunCommand(
      `git -C ${shellQuote(wt.path, platform)} status --porcelain=v1 -z --untracked-files=all`,
      this.repoRoot,
    );
    if (status.exit_code !== 0) return false;
    if (status.stdout.trim().length > 0 && !opts?.force) return false;

    const removed = await terminalRunCommand(
      `git worktree remove${opts?.force ? ' --force' : ''} ${shellQuote(wt.path, platform)}`,
      this.repoRoot,
    );
    if (removed.exit_code !== 0) return false;

    // Branch deletion is deliberately non-forcing. A failed -d leaves the
    // branch intact rather than destroying unmerged work.
    await terminalRunCommand(
      `git branch -d ${shellQuote(wt.branch, platform)}`,
      this.repoRoot,
    );
    wt.status = 'removed';
    this.pool = this.pool.filter((w) => w.id !== wt.id);
    return true;
  }

  /** Garbage collect stale worktrees. */
  async gc(): Promise<{ removed: number; kept: number }> {
    const now = Date.now();
    let removed = 0;

    for (const wt of [...this.pool]) {
      const age = (now - new Date(wt.lastUsedAt).getTime()) / 1000;
      if (age > this.config.maxAgeSecs && (wt.status === 'idle' || wt.status === 'stale')) {
        if (await this.removeWorktree(wt.id)) removed++;
      }
    }

    return { removed, kept: this.pool.length };
  }

  /** Pre-warm the pool with idle worktrees. */
  async warmPool(): Promise<number> {
    const idleCount = this.pool.filter((w) => w.status === 'idle').length;
    const needed = Math.max(0, this.config.poolSize - idleCount);

    for (let i = 0; i < needed; i++) {
      // Pool entries must start clean. Parent dirty files are intentionally not
      // copied into an idle slot; otherwise the next acquire would inherit a
      // previous session's unreviewed state.
      const report = await this.createWorktree(
        `pool-${Date.now()}-${i}`,
        'pool',
        { replicateDirty: false },
      );
      const wt = this.pool.find((w) => w.path === report.worktreePath);
      if (wt) {
        wt.status = 'idle';
        wt.sessionId = null;
        wt.fromPool = true;
      }
    }

    return needed;
  }

  /** Sync a worktree with the latest changes from the main branch. */
  async syncWorktree(worktreeId: string): Promise<boolean> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return false;

    const platform = await this.getPlatform();
    const merge = await terminalRunCommand(
      `git -C ${shellQuote(wt.path, platform)} merge --ff-only origin/main`,
      this.repoRoot,
    );
    if (merge.exit_code === 0) return true;

    const rebase = await terminalRunCommand(
      `git -C ${shellQuote(wt.path, platform)} rebase origin/main`,
      this.repoRoot,
    );
    return rebase.exit_code === 0;
  }

  /** Get the diff between a worktree and the main branch. */
  async getWorktreeDiff(worktreeId: string): Promise<string> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return '';

    const platform = await this.getPlatform();
    const result = await terminalRunCommand(
      `git -C ${shellQuote(wt.path, platform)} diff HEAD`,
      this.repoRoot,
    );

    return result.stdout || '';
  }

  /** Inspect dirty paths without copying anything into the main workspace. */
  async getWorktreeChanges(worktreeId: string): Promise<{
    safe: boolean;
    filesChanged: string[];
    reason: string;
  }> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return { safe: false, filesChanged: [], reason: 'worktree-not-found' };

    const platform = await this.getPlatform();
    const status = await terminalRunCommand(
      `git -C ${shellQuote(wt.path, platform)} status --porcelain=v1 -z --untracked-files=all`,
      this.repoRoot,
    );
    if (status.exit_code !== 0) return { safe: false, filesChanged: [], reason: 'worktree-status-failed' };
    const changes = parsePorcelainStatus(status.stdout || '');
    if (!changes) return { safe: false, filesChanged: [], reason: 'unsafe-worktree-status' };
    for (const change of changes) {
      if (!isSafeRelativePath(change.path)) {
        return { safe: false, filesChanged: [], reason: `unsafe-path:${change.path}` };
      }
    }
    return {
      safe: true,
      filesChanged: changes.map((change) => normalizeRelativePath(change.path)),
      reason: changes.length > 0 ? 'changes-found' : 'no-changes',
    };
  }

  /**
   * Merge a worktree's changes back into the main workspace.
   *
   * Every changed path is validated before any copy occurs. Main-workspace
   * conflicts and command failures return an explicit non-merged result so a
   * caller cannot mistake a partial or unsafe copy for success.
   */
  async mergeWorktreeBack(worktreeId: string): Promise<{
    merged: boolean;
    filesChanged: string[];
    reason: string;
  }> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return { merged: false, filesChanged: [], reason: 'worktree-not-found' };

    const platform = await this.getPlatform();
    const status = await terminalRunCommand(
      `git -C ${shellQuote(wt.path, platform)} status --porcelain=v1 -z --untracked-files=all`,
      this.repoRoot,
    );
    if (status.exit_code !== 0) {
      return { merged: false, filesChanged: [], reason: 'worktree-status-failed' };
    }

    const changes = parsePorcelainStatus(status.stdout || '');
    if (!changes) return { merged: false, filesChanged: [], reason: 'unsafe-worktree-status' };
    if (changes.length === 0) return { merged: true, filesChanged: [], reason: 'no-changes' };

    const mainStatus = await terminalRunCommand(
      `git -C ${shellQuote(this.repoRoot, platform)} status --porcelain=v1 -z --untracked-files=all`,
      this.repoRoot,
    );
    if (mainStatus.exit_code !== 0) {
      return { merged: false, filesChanged: [], reason: 'main-status-failed' };
    }

    const mainChanges = parsePorcelainStatus(mainStatus.stdout || '');
    if (!mainChanges) return { merged: false, filesChanged: [], reason: 'unsafe-main-status' };
    const mainDirty = new Set(mainChanges.map((change) => normalizeRelativePath(change.path)));

    const normalizedChanges = changes.map((change) => ({
      code: change.code,
      path: normalizeRelativePath(change.path),
    }));
    for (const change of normalizedChanges) {
      if (!isSafeRelativePath(change.path)) {
        return { merged: false, filesChanged: [], reason: `unsafe-path:${change.path}` };
      }
      if (mainDirty.has(change.path)) {
        return { merged: false, filesChanged: [], reason: `conflict:${change.path}` };
      }
      // Never copy through a symlink. A path can be lexically inside the
      // worktree while resolving to a target outside it.
      const source = `${wt.path}/${change.path}`;
      const destination = `${this.repoRoot}/${change.path}`;
      for (const [location, path] of [['worktree', source], ['workspace', destination]] as const) {
        const link = await terminalRunCommand(this.symlinkCheckCommand(platform, path), this.repoRoot);
        if (link.exit_code !== 0) {
          return { merged: false, filesChanged: [], reason: `symlink-check-failed:${location}:${change.path}` };
        }
        if (/symlink/i.test(link.stdout || '')) {
          return { merged: false, filesChanged: [], reason: `symlink-escape:${change.path}` };
        }
      }
    }

    const filesChanged: string[] = [];
    const touched: WorktreeChange[] = [];
    try {
      for (const change of normalizedChanges) {
        const source = `${wt.path}/${change.path}`;
        const destination = `${this.repoRoot}/${change.path}`;
        touched.push(change);
        if (change.code.includes('D')) {
          await this.runChecked(
            this.removePathCommand(platform, destination),
            `remove merged file ${change.path}`,
          );
        } else {
          await this.runChecked(
            this.mkdirCommand(platform, this.parentPath(destination)),
            `prepare merged file ${change.path}`,
          );
          await this.runChecked(
            this.copyCommand(platform, source, destination),
            `copy merged file ${change.path}`,
          );
        }
        filesChanged.push(change.path);
      }
    } catch (error) {
      return {
        merged: false,
        filesChanged,
        reason: `merge-command-failed:${errorMessage(error)}${await this.rollbackMergedPaths(platform, touched)}`,
      };
    }

    // A merged worktree must not be returned to the idle pool with the same
    // edits still present. Keep it unavailable if native cleanup fails.
    try {
      await this.runChecked(
        `git -C ${shellQuote(wt.path, platform)} reset --hard HEAD`,
        'clean merged worktree index',
      );
      await this.runChecked(
        `git -C ${shellQuote(wt.path, platform)} clean -fd -- .`,
        'clean merged worktree files',
      );
      if (!await this.isWorktreeClean(wt)) {
        wt.status = 'awaiting-review';
        return { merged: false, filesChanged, reason: 'merge-cleanup-failed:worktree-remains-dirty' };
      }
    } catch (error) {
      wt.status = 'awaiting-review';
      return { merged: false, filesChanged, reason: `merge-cleanup-failed:${errorMessage(error)}` };
    }

    return { merged: true, filesChanged, reason: 'ok' };
  }

  /** Restore every main-workspace path touched by a failed merge. Main paths
   * are checked for conflicts before copying, so HEAD is the safe baseline;
   * newly-added paths are removed when checkout has no tree entry. */
  private async rollbackMergedPaths(platform: WorktreePlatform, touched: WorktreeChange[]): Promise<string> {
    const errors: string[] = [];
    for (const change of [...touched].reverse()) {
      const result = await terminalRunCommand(
        this.restoreMainPathCommand(platform, change.path),
        this.repoRoot,
      );
      if (result.exit_code !== 0) {
        errors.push(`${change.path}: ${(result.stderr || result.stdout || 'restore failed').trim()}`);
      }
    }
    return errors.length > 0
      ? ` Rollback incomplete: ${errors.join('; ')}`
      : ' Rollback restored the main workspace.';
  }

  /** List all worktrees. */
  listWorktrees(): WorktreeRecord[] {
    return this.pool.map((worktree) => ({ ...worktree }));
  }

  /** Get stats. */
  getStats(): { total: number; active: number; idle: number; stale: number } {
    return {
      total: this.pool.length,
      active: this.pool.filter((w) => w.status === 'active').length,
      idle: this.pool.filter((w) => w.status === 'idle').length,
      stale: this.pool.filter((w) => w.status === 'stale').length,
    };
  }

  private async detectPlatform(): Promise<WorktreePlatform> {
    const result = await terminalRunCommand('uname -s', this.repoRoot);
    if (result.exit_code !== 0) return 'windows';
    const os = result.stdout?.trim() || '';
    if (os.includes('Linux')) return 'linux';
    if (os.includes('Darwin')) return 'macos';
    return 'windows';
  }
}

/** Create a worktree manager for a repository. */
export function getWorktreeManager(
  repoRoot: string,
  config?: Partial<WorktreePoolConfig>,
): FastWorktreeManager {
  return new FastWorktreeManager(repoRoot, config);
}
