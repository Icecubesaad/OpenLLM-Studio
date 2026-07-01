/** Actions that can be recorded against a file in a session. */
export type FileAction = 'write' | 'edit' | 'delete' | 'rename';

/** A single recorded event for a file path. */
export interface FileEvent {
  /** The step number in the run when the event occurred. */
  step: number;
  /** The action performed on the file. */
  action: FileAction;
  /** For rename events, the path the file was renamed to. */
  newPath?: string;
}

/** Normalizes a path to use forward slashes and strips a leading "./". */
function normalizePath(input: string): string {
  let path = input.replace(/\\/g, '/');
  while (path.startsWith('./')) {
    path = path.slice(2);
  }
  return path;
}

/** Tracks every file an agent writes, edits, deletes, or renames during a run. */
export class SessionFileRegistry {
  private history: Map<string, FileEvent[]> = new Map();

  /** Records that a file was written. */
  recordWrite(path: string, step: number): void {
    this.record(path, { step, action: 'write' });
  }

  /** Records that a file was edited. */
  recordEdit(path: string, step: number): void {
    this.record(path, { step, action: 'edit' });
  }

  /** Records that a file was deleted. */
  recordDelete(path: string, step: number): void {
    this.record(path, { step, action: 'delete' });
  }

  /**
   * Records that a file was renamed.
   * Events are recorded against the original path; the event includes the new path.
   */
  recordRename(oldPath: string, newPath: string, step: number): void {
    const normalizedOld = normalizePath(oldPath);
    const normalizedNew = normalizePath(newPath);
    const event: FileEvent = { step, action: 'rename', newPath: normalizedNew };
    this.record(normalizedOld, event);
  }

  /** Returns all recorded events for a given path, oldest first. */
  getFileHistory(path: string): FileEvent[] {
    return [...(this.history.get(normalizePath(path)) ?? [])];
  }

  /** Returns true if the registry has any recorded event for the path. */
  hasFile(path: string): boolean {
    const events = this.history.get(normalizePath(path));
    return events !== undefined && events.length > 0;
  }

  /**
   * Returns file paths with recorded events, sorted from most recently
   * touched to least recently touched.
   */
  getRecentFiles(limit?: number): string[] {
    const entries = Array.from(this.history.entries()).filter(([, events]) => events.length > 0);

    entries.sort((a, b) => {
      const lastA = a[1][a[1].length - 1].step;
      const lastB = b[1][b[1].length - 1].step;
      return lastB - lastA;
    });

    const paths = entries.map(([path]) => path);
    return limit === undefined ? paths : paths.slice(0, limit);
  }

  /** Returns a snapshot mapping each path to its full event history. */
  snapshot(): Record<string, FileEvent[]> {
    const result: Record<string, FileEvent[]> = {};
    for (const entry of Array.from(this.history.entries())) {
      result[entry[0]] = [...entry[1]];
    }
    return result;
  }

  private record(path: string, event: FileEvent): void {
    const normalized = normalizePath(path);
    const events = this.history.get(normalized) ?? [];
    events.push(event);
    this.history.set(normalized, events);
  }
}
