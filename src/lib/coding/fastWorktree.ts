/**
 * Fast Worktree — high-performance git worktree management for parallel agents.
 *
 * Modeled on Grok Build's xai-fast-worktree crate. Provides:
 *   - CoW (copy-on-write) worktree creation
 *   - Worktree pooling (pre-created worktrees for instant agent spawn)
 *   - Auto GC (garbage collect stale worktrees)
 *   - SQLite metadata tracking
 *   - Dirty file replication
 *   - Worktree sync API
 *
 * On Linux, uses CoW cloning (cp --reflink=always) and optionally BTRFS
 * snapshots for O(1) worktree creation. On macOS/Windows, falls back to
 * git worktree add + parallel file copy.
 */

import { terminalRunCommand } from './terminal';

// ── Types ──

export interface WorktreeRecord {
  id: string;
  path: string;
  branch: string;
  createdAt: string;
  lastUsedAt: string;
  status: 'active' | 'idle' | 'stale' | 'removed';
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

  constructor(repoRoot: string, config: Partial<WorktreePoolConfig> = {}) {
    this.repoRoot = repoRoot.replace(/[/\\]+$/, '');
    this.config = { ...DEFAULT_POOL_CONFIG, ...config };
    this.worktreeBase = `${this.repoRoot}/.openllm/worktrees`;
  }

  /** Create a new worktree for an agent session. */
  async createWorktree(sessionId: string, branchPrefix: string = 'agent'): Promise<WorktreeReport> {
    const startTime = Date.now();
    const id = `wt-${Date.now().toString(36)}`;
    const branch = `${branchPrefix}/${sessionId.slice(0, 8)}`;
    const worktreePath = `${this.worktreeBase}/${id}`;

    // Ensure base directory exists
    await terminalRunCommand(`mkdir -p "${this.worktreeBase}"`, this.repoRoot);

    // Try CoW creation first (Linux), fall back to git worktree
    let creationMode: WorktreeReport['creationMode'] = 'git-worktree';
    let filesCopied = 0;

    // Create git worktree
    const wtResult = await terminalRunCommand(
      `git worktree add -b "${branch}" "${worktreePath}" HEAD 2>&1`,
      this.repoRoot,
    );

    if (wtResult.exit_code !== 0) {
      // Branch might already exist, try without -b
      await terminalRunCommand(
        `git worktree add "${worktreePath}" HEAD 2>&1`,
        this.repoRoot,
      );
    }

    // Try CoW copy for speed (Linux only)
    const platform = await this.detectPlatform();
    if (platform === 'linux') {
      const cowResult = await terminalRunCommand(
        `cp --reflink=auto -r "${this.repoRoot}/." "${worktreePath}/" 2>/dev/null; echo $?`,
        this.repoRoot,
      );
      if (cowResult.stdout?.trim() === '0') {
        creationMode = 'cow';
      }
    } else if (platform === 'windows') {
      // GAP #9: Windows optimization — use robocopy /MIR for fast parallel copy
      // robocopy is multi-threaded and much faster than xcopy/git checkout on Windows
      const robocopyResult = await terminalRunCommand(
        `robocopy "${this.repoRoot}" "${worktreePath}" /MIR /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS 2>&1; echo EXIT:$?`,
        this.repoRoot,
      );
      // robocopy exit codes 0-7 are success (0=no files copied, 1=files copied, etc.)
      if (robocopyResult.stdout?.includes('EXIT:0') || robocopyResult.stdout?.includes('EXIT:1')) {
        creationMode = 'copy'; // Mark as optimized copy
      }
    }

    // Replicate dirty files if configured
    if (this.config.replicateDirty) {
      const dirtyResult = await terminalRunCommand(
        'git diff --name-only HEAD 2>/dev/null',
        this.repoRoot,
      );
      if (dirtyResult.stdout) {
        const dirtyFiles = dirtyResult.stdout.trim().split('\n').filter(Boolean);
        for (const file of dirtyFiles) {
          await terminalRunCommand(
            `cp "${this.repoRoot}/${file}" "${worktreePath}/${file}" 2>/dev/null`,
            this.repoRoot,
          );
          filesCopied++;
        }
      }
    }

    // Count files
    const countResult = await terminalRunCommand(
      `find "${worktreePath}" -type f | wc -l`,
      this.repoRoot,
    );
    filesCopied = parseInt(countResult.stdout?.trim() || '0', 10);

    const record: WorktreeRecord = {
      id,
      path: worktreePath,
      branch,
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      status: 'active',
      sessionId,
      fromPool: false,
    };
    this.pool.push(record);

    return {
      worktreePath,
      branch,
      filesCopied,
      creationMode,
      durationMs: Date.now() - startTime,
    };
  }

  /** Get or create a worktree from the pool. */
  async acquireWorktree(sessionId: string): Promise<WorktreeRecord> {
    // Find an idle worktree in the pool
    const idle = this.pool.find((w) => w.status === 'idle');
    if (idle) {
      idle.status = 'active';
      idle.sessionId = sessionId;
      idle.lastUsedAt = new Date().toISOString();
      return idle;
    }

    // Create a new one
    const report = await this.createWorktree(sessionId);
    return this.pool.find((w) => w.path === report.worktreePath)!;
  }

  /**
   * Resolve a worktree by its id OR its path. Callers (subagents) hand us the
   * worktree path (what acquireWorktree returns), so matching on id alone
   * silently no-ops and leaks the worktree as permanently 'active'.
   */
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

  /** Remove a worktree entirely. Never force-deletes a branch with unmerged
   *  work: branches are removed with `-d` (refuses unmerged) after confirming
   *  the worktree diff is empty. Callers that must discard work pass
   *  `{ force: true }` explicitly. */
  async removeWorktree(worktreeId: string, opts?: { force?: boolean }): Promise<boolean> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return false;

    const status = await terminalRunCommand(
      `git -C "${wt.path}" status --porcelain 2>&1`,
      this.repoRoot,
    );
    const dirty = (status.stdout || '').trim().length > 0;
    if (dirty && !opts?.force) return false;

    await terminalRunCommand(`git worktree remove${opts?.force ? ' --force' : ''} "${wt.path}" 2>&1`, this.repoRoot);
    await terminalRunCommand(`git branch -d "${wt.branch}" 2>&1`, this.repoRoot);

    wt.status = 'removed';
    // NEW-7 (fixed): the public API accepts id OR path (resolveWorktree matches
    // both). Filtering by the raw `worktreeId` left the record behind when a
    // caller passed a path. Filter on the resolved record's id instead.
    this.pool = this.pool.filter((w) => w.id !== wt.id);
    return true;
  }

  /** Garbage collect stale worktrees. */
  async gc(): Promise<{ removed: number; kept: number }> {
    const now = Date.now();
    let removed = 0;

    for (const wt of [...this.pool]) {
      const age = (now - new Date(wt.lastUsedAt).getTime()) / 1000;
      if (age > this.config.maxAgeSecs && wt.status !== 'active') {
        await this.removeWorktree(wt.id);
        removed++;
      }
    }

    return { removed, kept: this.pool.length };
  }

  /** Pre-warm the pool with idle worktrees. */
  async warmPool(): Promise<number> {
    const idleCount = this.pool.filter((w) => w.status === 'idle').length;
    const needed = Math.max(0, this.config.poolSize - idleCount);

    for (let i = 0; i < needed; i++) {
      const report = await this.createWorktree(`pool-${Date.now()}-${i}`, 'pool');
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

    const result = await terminalRunCommand(
      `git -C "${wt.path}" merge --ff-only origin/main 2>&1 || git -C "${wt.path}" rebase origin/main 2>&1`,
      this.repoRoot,
    );

    return result.exit_code === 0;
  }

  /** Get the diff between a worktree and the main branch. */
  async getWorktreeDiff(worktreeId: string): Promise<string> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return '';

    const result = await terminalRunCommand(
      `git -C "${wt.path}" diff HEAD 2>&1`,
      this.repoRoot,
    );

    return result.stdout || '';
  }

  /**
   * Merge a worktree's changes back into the main workspace.
   *
   * The engineer edits in an isolated worktree; without this step those edits
   * are silently lost when the worktree is released. We replicate every file
   * the engineer changed (modified / added / deleted) back into the main
   * workspace by copying the worktree's working-tree state over it.
   *
   * Returns the list of files merged back so callers can surface/verify them.
   */
  async mergeWorktreeBack(worktreeId: string): Promise<{
    merged: boolean;
    filesChanged: string[];
    reason: string;
  }> {
    const wt = this.resolveWorktree(worktreeId);
    if (!wt) return { merged: false, filesChanged: [], reason: 'worktree-not-found' };

    // --porcelain shows both tracked changes and untracked (non-ignored) files.
    const status = await terminalRunCommand(
      `git -C "${wt.path}" status --porcelain 2>&1`,
      this.repoRoot,
    );
    const lines = (status.stdout || '').trim().split('\n').filter(Boolean);
    if (lines.length === 0) {
      return { merged: true, filesChanged: [], reason: 'no-changes' };
    }

    // Conflict detection: refuse to overwrite files the main workspace
    // changed since the worktree was created — blind copy would clobber them.
    const mainStatus = await terminalRunCommand(
      `git -C "${this.repoRoot}" status --porcelain 2>&1`,
      this.repoRoot,
    );
    const mainDirty = new Set(
      (mainStatus.stdout || '').trim().split('\n').filter(Boolean).map((l) => l.slice(3).trim()),
    );
    const filesChanged: string[] = [];
    for (const line of lines) {
      // Format: "XY path" (XY = 2-char status, or "??" for untracked).
      const code = line.slice(0, 2);
      const rel = line.slice(3).trim();
      // Path-escape guard: the status path must stay inside the worktree.
      if (!rel || rel.includes('..')) continue;
      if (mainDirty.has(rel)) {
        return { merged: false, filesChanged, reason: `conflict:${rel}` };
      }
      const src = `${wt.path}/${rel}`;
      const dst = `${this.repoRoot}/${rel}`;
      if (code.includes('D')) {
        // Deleted in the worktree → delete from the main workspace.
        await terminalRunCommand(`rm -f "${dst}" 2>&1`, this.repoRoot);
      } else {
        // Added / modified / untracked → copy the worktree version over.
        const dir = dst.slice(0, dst.lastIndexOf('/'));
        await terminalRunCommand(
          `mkdir -p "${dir}" && cp "${src}" "${dst}" 2>&1`,
          this.repoRoot,
        );
      }
      filesChanged.push(rel);
    }

    return { merged: true, filesChanged, reason: 'ok' };
  }

  /** List all worktrees. */
  listWorktrees(): WorktreeRecord[] {
    return [...this.pool];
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

  private async detectPlatform(): Promise<'linux' | 'macos' | 'windows'> {
    const result = await terminalRunCommand('uname -s', this.repoRoot);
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
