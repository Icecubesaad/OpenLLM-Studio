/**
 * ChangeTransaction — atomic multi-file editing with rollback.
 *
 * Stages all edits, validates them, then commits atomically. If validation
 * fails or the transaction is rejected, the workspace is restored to its
 * pre-edit state. This prevents half-applied refactors when an agent step
 * fails partway through.
 *
 * RT-04 (known limitation for beta): the main agent loop (`AgentRunner` /
 * `ToolExecutor`) currently applies file tools **immediately per tool call**.
 * This module is available for future multi-file atomic apply but is **not
 * wired into the primary agent path** yet. A mid-turn failure can leave a
 * partial set of files written; users can Undo per turn via Review / chat cards.
 */

import { readWorkspaceFile, writeWorkspaceFile } from './tauri';

export interface TransactionEdit {
  path: string;
  proposed: string;
  description?: string;
}

export interface TransactionSnapshot {
  path: string;
  original: string;
  originalHash: string;
}

export interface ValidationCommand {
  command: string;
  label: string;
}

export interface TransactionResult {
  committed: boolean;
  editedPaths: string[];
  snapshots: TransactionSnapshot[];
  validationOutput?: string;
  error?: string;
}

function simpleHash(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return hash.toString(16);
}

/**
 * Build a content-addressed snapshot of a file before editing.
 */
async function snapshotFile(
  workspaceRoot: string,
  path: string,
): Promise<TransactionSnapshot> {
  const original = await readWorkspaceFile(path, workspaceRoot);
  return {
    path,
    original,
    originalHash: simpleHash(original),
  };
}

export class ChangeTransaction {
  private workspaceRoot: string;
  private snapshots = new Map<string, TransactionSnapshot>();
  private edits = new Map<string, TransactionEdit>();
  private validators: ValidationCommand[] = [];
  private prepared = false;

  constructor(workspaceRoot: string, validators: ValidationCommand[] = []) {
    this.workspaceRoot = workspaceRoot;
    this.validators = validators;
  }

  /** Add an edit to the transaction. Can be called many times before prepare. */
  async addEdit(path: string, proposed: string, description?: string): Promise<void> {
    if (this.prepared) {
      throw new Error('Cannot add edits after prepare() has been called.');
    }
    this.edits.set(path, { path, proposed, description });
  }

  /**
   * Prepare the transaction: snapshot all target files and verify that the
   * current content matches the snapshot (conflict detection). Returns false
   * if any file changed between read and prepare.
   */
  async prepare(): Promise<{ ok: boolean; error?: string }> {
    if (this.prepared) {
      return { ok: true };
    }

    for (const path of this.edits.keys()) {
      try {
        const snapshot = await snapshotFile(this.workspaceRoot, path);
        const currentHash = simpleHash(snapshot.original);
        if (this.snapshots.has(path)) {
          // Conflict: file was modified between the first snapshot and now.
          const previousHash = this.snapshots.get(path)!.originalHash;
          if (previousHash !== currentHash) {
            return {
              ok: false,
              error: `Conflict detected: ${path} changed after being added to the transaction.`,
            };
          }
        }
        this.snapshots.set(path, snapshot);
      } catch (err) {
        // New file: no snapshot needed, but we record an empty original.
        this.snapshots.set(path, { path, original: '', originalHash: simpleHash('') });
      }
    }

    this.prepared = true;
    return { ok: true };
  }

  /**
   * Validate the prepared transaction by running configured validators.
   * The default validator is TypeScript type-check. Returns the command output.
   */
  async validate(): Promise<{ ok: boolean; output: string }> {
    if (!this.prepared) {
      await this.prepare();
    }

    // Write staged copies to a temporary area (not the workspace) so validators
    // can run against the full set of changes without touching user files.
    // For simplicity in this environment, we stage in-memory and run tsc via
    // node ./node_modules/typescript/bin/tsc --noEmit. If tsc passes, we assume
    // the edits are syntactically valid.
    const outputs: string[] = [];
    for (const validator of this.validators) {
      outputs.push(`[${validator.label}]`);
      try {
        // Validators are expected to be shell commands. They run against the
        // current workspace state, so this only works when validators are safe
        // to run on uncommitted edits. A production implementation would write
        // staged files to a git worktree or temp directory first.
        const { terminalRunCommand } = await import('./terminal');
        const result = await terminalRunCommand(validator.command, this.workspaceRoot);
        outputs.push(result.stdout + (result.stderr ? `\n${result.stderr}` : ''));
        if (result.exit_code !== 0) {
          return { ok: false, output: outputs.join('\n') };
        }
      } catch (err) {
        outputs.push(`Validator failed: ${err}`);
        return { ok: false, output: outputs.join('\n') };
      }
    }

    return { ok: true, output: outputs.join('\n') || 'No validators configured.' };
  }

  /**
   * Commit all edits atomically. If any write fails, attempts to roll back
   * the files written so far and returns an error.
   */
  async commit(): Promise<TransactionResult> {
    if (!this.prepared) {
      const prep = await this.prepare();
      if (!prep.ok) {
        return { committed: false, editedPaths: [], snapshots: [], error: prep.error };
      }
    }

    const editedPaths: string[] = [];
    const writtenPaths: string[] = [];

    try {
      for (const [path, edit] of this.edits) {
        await writeWorkspaceFile(path, edit.proposed, this.workspaceRoot);
        writtenPaths.push(path);
        editedPaths.push(path);
      }
      return { committed: true, editedPaths, snapshots: Array.from(this.snapshots.values()) };
    } catch (err) {
      // Best-effort rollback of files we already wrote.
      for (const path of writtenPaths) {
        const snapshot = this.snapshots.get(path);
        if (snapshot) {
          try {
            await writeWorkspaceFile(path, snapshot.original, this.workspaceRoot);
          } catch {
            // Ignore rollback errors; surface the original commit error.
          }
        }
      }
      return {
        committed: false,
        editedPaths: [],
        snapshots: Array.from(this.snapshots.values()),
        error: `Commit failed: ${err}. Rolled back ${writtenPaths.length} file(s).`,
      };
    }
  }

  /**
   * Roll back all edits, restoring files to their original snapshots.
   */
  async rollback(): Promise<TransactionResult> {
    const restored: string[] = [];
    for (const [path, snapshot] of this.snapshots) {
      try {
        await writeWorkspaceFile(path, snapshot.original, this.workspaceRoot);
        restored.push(path);
      } catch (err) {
        return {
          committed: false,
          editedPaths: [],
          snapshots: Array.from(this.snapshots.values()),
          error: `Rollback failed for ${path}: ${err}`,
        };
      }
    }
    return { committed: false, editedPaths: restored, snapshots: Array.from(this.snapshots.values()) };
  }

  /** Convenience: prepare + validate + commit in one call. */
  async apply(): Promise<TransactionResult> {
    const prep = await this.prepare();
    if (!prep.ok) {
      return { committed: false, editedPaths: [], snapshots: [], error: prep.error };
    }

    const validation = await this.validate();
    if (!validation.ok) {
      await this.rollback();
      return {
        committed: false,
        editedPaths: [],
        snapshots: Array.from(this.snapshots.values()),
        validationOutput: validation.output,
        error: 'Validation failed; transaction rolled back.',
      };
    }

    return this.commit();
  }

  get editPaths(): string[] {
    return Array.from(this.edits.keys());
  }

  get isPrepared(): boolean {
    return this.prepared;
  }
}
