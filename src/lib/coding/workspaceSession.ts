/**
 * Workspace Session Management — file state tracking, checkpoint store,
 * session recovery, and swap policy.
 *
 * Modeled on Grok Build's xai-grok-workspace session module. Provides:
 *   - FileStateTracker: tracks which files the agent has read/written/created
 *   - CheckpointStore: persistent checkpoint management (beyond git stash)
 *   - SessionRecovery: recover agent state after crash/restart
 *   - SwapPolicy: context swap strategy when switching between tasks
 *   - FolderTrust: trust level management per workspace
 */


// ── File State Tracking ──

export type FileAction = 'read' | 'write' | 'create' | 'delete' | 'rename';

export interface FileStateEntry {
  path: string;
  action: FileAction;
  timestamp: string;
  /** Content hash before the agent touched it (for rewind). */
  hashBefore?: string;
  /** Content hash after the agent's last write. */
  hashAfter?: string;
  /** Whether this file existed before the session. */
  preExisted: boolean;
}

export class FileStateTracker {
  private entries: Map<string, FileStateEntry> = new Map();

  constructor(_workspaceRoot: string) {
  }

  track(path: string, action: FileAction, hashBefore?: string, hashAfter?: string): void {
    const existing = this.entries.get(path);
    this.entries.set(path, {
      path,
      action,
      timestamp: new Date().toISOString(),
      hashBefore: hashBefore ?? existing?.hashBefore,
      hashAfter,
      preExisted: existing?.preExisted ?? action !== 'create',
    });
  }

  getTrackedFiles(): FileStateEntry[] {
    return [...this.entries.values()];
  }

  getModifiedFiles(): FileStateEntry[] {
    return [...this.entries.values()].filter(
      (e) => e.action === 'write' || e.action === 'create' || e.action === 'delete',
    );
  }

  getReadFiles(): FileStateEntry[] {
    return [...this.entries.values()].filter((e) => e.action === 'read');
  }

  /** Files the agent created that didn't exist before. */
  getCreatedFiles(): string[] {
    return [...this.entries.values()]
      .filter((e) => e.action === 'create' && !e.preExisted)
      .map((e) => e.path);
  }

  /** Generate a rewind plan: what to undo to restore pre-session state. */
  generateRewindPlan(): Array<{ path: string; action: 'restore' | 'delete'; hashBefore?: string }> {
    const plan: Array<{ path: string; action: 'restore' | 'delete'; hashBefore?: string }> = [];
    for (const entry of this.entries.values()) {
      if (entry.action === 'create' && !entry.preExisted) {
        plan.push({ path: entry.path, action: 'delete' });
      } else if (entry.action === 'write' || entry.action === 'delete') {
        plan.push({ path: entry.path, action: 'restore', hashBefore: entry.hashBefore });
      }
    }
    return plan;
  }

  clear(): void {
    this.entries.clear();
  }

  toJSON(): FileStateEntry[] {
    return this.getTrackedFiles();
  }

  fromJSON(entries: FileStateEntry[]): void {
    this.entries.clear();
    for (const e of entries) {
      this.entries.set(e.path, e);
    }
  }
}

// ── Checkpoint Store ──

export interface CheckpointRecord {
  id: string;
  promptIndex: number;
  message: string;
  timestamp: string;
  /** Git stash ref or commit SHA. */
  gitRef: string;
  /** Tracked file state at checkpoint time. */
  fileState: FileStateEntry[];
  /** Agent step count at checkpoint. */
  stepCount: number;
  /** Whether this checkpoint has been restored from. */
  restoredFrom: boolean;
}

export class CheckpointStore {
  private checkpoints: CheckpointRecord[] = [];
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  async create(
    promptIndex: number,
    message: string,
    fileState: FileStateTracker,
    stepCount: number,
  ): Promise<CheckpointRecord> {
    // Non-destructive snapshot via checkpoint.ts (`git stash create` keeps a
    // dangling commit without touching the working tree). The old push +
    // immediate pop raced concurrent runs on positional `stash@{0}` and
    // silently discarded pop failures — a failed pop lost user edits.
    const { createCheckpoint } = await import('./checkpoint');
    const created = await createCheckpoint(
      this.workspaceRoot,
      `openllm-checkpoint-${promptIndex}`,
    );
    if (!created.success || !created.checkpoint || !created.checkpoint.stashRef) {
      throw new Error(created.error || 'Unable to create a valid workspace checkpoint');
    }

    const record: CheckpointRecord = {
      id: `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      promptIndex,
      message,
      timestamp: new Date().toISOString(),
      gitRef: created.checkpoint.stashRef,
      fileState: fileState.toJSON(),
      stepCount,
      restoredFrom: false,
    };

    this.checkpoints.push(record);
    return record;
  }

  async restore(checkpointId: string): Promise<boolean> {
    const cp = this.checkpoints.find((c) => c.id === checkpointId);
    if (!cp) return false;

    // SHA-pinned restore (`git checkout <sha> -- .`): no positional stash ref,
    // no apply/pop failure mode. A failed restore returns false instead of
    // marking the checkpoint restored.
    if (cp.gitRef !== 'none') {
      const { undoCheckpoint } = await import('./checkpoint');
      const result = await undoCheckpoint(this.workspaceRoot, cp.gitRef);
      if (!result.success) return false;
    }

    cp.restoredFrom = true;
    return true;
  }

  list(): CheckpointRecord[] {
    return [...this.checkpoints].sort((a, b) => b.promptIndex - a.promptIndex);
  }

  getLatest(): CheckpointRecord | null {
    return this.checkpoints.length > 0
      ? this.checkpoints[this.checkpoints.length - 1]
      : null;
  }

  getByPromptIndex(index: number): CheckpointRecord | null {
    return this.checkpoints.find((c) => c.promptIndex === index) || null;
  }

  clear(): void {
    this.checkpoints = [];
  }
}

// ── Session Recovery ──

export interface SessionSnapshot {
  sessionId: string;
  workspaceRoot: string;
  timestamp: string;
  stepCount: number;
  fileState: FileStateEntry[];
  checkpoints: CheckpointRecord[];
  /** Last N messages for context recovery. */
  recentMessages: Array<{ role: string; content: string }>;
  /** Agent phase at time of snapshot. */
  phase: string;
  /** The live todo list, so a crash doesn't lose a long run's plan. */
  todos?: string[];
  /** Last completed tool step (for resume context). */
  lastStep?: number;
  /** Why the previous runner stopped. Interrupted/failed runs remain resumable. */
  outcome?: 'completed' | 'failed' | 'interrupted';
}

export class SessionRecovery {
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  /** Save a session snapshot for crash recovery. */
  async saveSnapshot(snapshot: SessionSnapshot): Promise<void> {
    const path = `${this.workspaceRoot}/.openllm/session-snapshot.json`;
    const content = JSON.stringify(snapshot, null, 2);
    // Use dynamic import for Node.js environments
    try {
      const { writeWorkspaceFile } = await import('./tauri');
      await writeWorkspaceFile('.openllm/session-snapshot.json', content, this.workspaceRoot);
    } catch {
      // Fallback: try Node.js fs
      try {
        const fs = await import('node:fs/promises');
        const pathModule = await import('node:path');
        const dir = pathModule.dirname(path);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path, content, 'utf-8');
      } catch {
        // Silently fail — recovery is best-effort
      }
    }
  }

  /** Load the most recent session snapshot, if any. */
  async loadSnapshot(): Promise<SessionSnapshot | null> {
    try {
      const { readWorkspaceFile } = await import('./tauri');
      const raw = await readWorkspaceFile('.openllm/session-snapshot.json', this.workspaceRoot);
      return JSON.parse(raw) as SessionSnapshot;
    } catch {
      try {
        const fs = await import('node:fs/promises');
        const path = `${this.workspaceRoot}/.openllm/session-snapshot.json`;
        const raw = await fs.readFile(path, 'utf-8');
        return JSON.parse(raw) as SessionSnapshot;
      } catch {
        return null;
      }
    }
  }

  /** Check if a recoverable session exists. */
  async hasRecoverableSession(): Promise<boolean> {
    const snapshot = await this.loadSnapshot();
    if (!snapshot) return false;
    // Only recover if the snapshot is less than 1 hour old
    const age = Date.now() - new Date(snapshot.timestamp).getTime();
    return age < 60 * 60 * 1000;
  }

  /** Clear the recovery snapshot. Deletes via the workspace channel first
   *  (works in the Tauri runtime); falls back to node:fs for tests/Node. */
  async clearSnapshot(): Promise<void> {
    try {
      const { deleteWorkspacePath } = await import('./tauri');
      await deleteWorkspacePath('.openllm/session-snapshot.json', this.workspaceRoot);
      return;
    } catch {
      // Fall through to node:fs below.
    }
    try {
      const fs = await import('node:fs/promises');
      const path = `${this.workspaceRoot}/.openllm/session-snapshot.json`;
      await fs.unlink(path);
    } catch {
      // Ignore
    }
  }
}

// ── Swap Policy ──

export type SwapStrategy = 'keep-all' | 'keep-recent' | 'summarize' | 'fresh';

export interface SwapPolicy {
  strategy: SwapStrategy;
  /** Number of recent messages to keep when strategy is 'keep-recent'. */
  keepRecentCount: number;
  /** Whether to preserve system messages across swaps. */
  preserveSystem: boolean;
}

export const DEFAULT_SWAP_POLICY: SwapPolicy = {
  strategy: 'keep-recent',
  keepRecentCount: 20,
  preserveSystem: true,
};

export function applySwapPolicy(
  messages: Array<{ role: string; content: string }>,
  policy: SwapPolicy,
): Array<{ role: string; content: string }> {
  switch (policy.strategy) {
    case 'keep-all':
      return messages;

    case 'keep-recent': {
      const system = policy.preserveSystem
        ? messages.filter((m) => m.role === 'system')
        : [];
      const nonSystem = messages.filter((m) => m.role !== 'system');
      const recent = nonSystem.slice(-policy.keepRecentCount);
      return [...system, ...recent];
    }

    case 'summarize': {
      const system = policy.preserveSystem
        ? messages.filter((m) => m.role === 'system')
        : [];
      const nonSystem = messages.filter((m) => m.role !== 'system');
      if (nonSystem.length <= 5) return messages;

      // Keep first 2 and last 3, summarize the middle
      const head = nonSystem.slice(0, 2);
      const tail = nonSystem.slice(-3);
      const middle = nonSystem.slice(2, -3);
      const summary = `[${middle.length} messages summarized — conversation continued]`;
      return [...system, ...head, { role: 'system', content: summary }, ...tail];
    }

    case 'fresh':
      return messages.filter((m) => m.role === 'system');

    default:
      return messages;
  }
}

// ── Folder Trust ──

export type FolderTrustLevel = 'trusted' | 'untrusted' | 'unknown';

export interface FolderTrustRecord {
  path: string;
  trust: FolderTrustLevel;
  timestamp: string;
  /** Whether the user explicitly set this trust level. */
  explicit: boolean;
}

export class FolderTrust {
  private records: Map<string, FolderTrustRecord> = new Map();

  setTrust(path: string, trust: FolderTrustLevel, explicit: boolean = true): void {
    this.records.set(this.normalizePath(path), {
      path,
      trust,
      timestamp: new Date().toISOString(),
      explicit,
    });
  }

  getTrust(path: string): FolderTrustLevel {
    const record = this.records.get(this.normalizePath(path));
    return record?.trust ?? 'unknown';
  }

  isTrusted(path: string): boolean {
    return this.getTrust(path) === 'trusted';
  }

  private normalizePath(path: string): string {
    return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }
}
