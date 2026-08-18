/**
 * Hunk Tracker — track file diffs with agent/external attribution.
 *
 * Modeled on Grok Build's xai-hunk-tracker crate. Provides:
 *   - Source attribution: Agent vs External (user, IDE, other tools)
 *   - Hunk-level tracking (not just file-level)
 *   - LOC accounting (lines added/removed by source)
 *   - Actor pattern (message-passing via method calls)
 *   - Integration with git for diff computation
 */

import { terminalRunCommand } from './terminal';

// ── Types ──

export type HunkSource = 'agent' | 'external';

export interface HunkLocation {
  path: string;
  startLine: number;
  endLine: number;
}

export interface Hunk {
  id: string;
  location: HunkLocation;
  source: HunkSource;
  /** Lines added in this hunk. */
  addedLines: number;
  /** Lines removed in this hunk. */
  removedLines: number;
  /** The actual diff content. */
  diffContent: string;
  timestamp: string;
  /** Agent step that produced this hunk (if agent-sourced). */
  agentStep?: number;
  /** Tool that produced this hunk (if agent-sourced). */
  toolName?: string;
}

export interface FileHunkSummary {
  path: string;
  agentHunks: number;
  externalHunks: number;
  agentAdded: number;
  agentRemoved: number;
  externalAdded: number;
  externalRemoved: number;
}

export interface LocReport {
  totalAdded: number;
  totalRemoved: number;
  agentAdded: number;
  agentRemoved: number;
  externalAdded: number;
  externalRemoved: number;
  filesTouched: number;
}

// ── Hunk Tracker (Actor pattern) ──

export class HunkTracker {
  private hunks: Map<string, Hunk[]> = new Map();
  private workspaceRoot: string;
  private hunkCounter = 0;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  /** Record a hunk produced by the agent. */
  recordAgentHunk(
    path: string,
    startLine: number,
    endLine: number,
    addedLines: number,
    removedLines: number,
    diffContent: string,
    agentStep: number,
    toolName: string,
  ): string {
    const id = `hunk-${++this.hunkCounter}`;
    const hunk: Hunk = {
      id,
      location: { path, startLine, endLine },
      source: 'agent',
      addedLines,
      removedLines,
      diffContent,
      timestamp: new Date().toISOString(),
      agentStep,
      toolName,
    };

    const existing = this.hunks.get(path) ?? [];
    existing.push(hunk);
    this.hunks.set(path, existing);
    return id;
  }

  /** Record a hunk from an external source (user edit, IDE, etc.). */
  recordExternalHunk(
    path: string,
    startLine: number,
    endLine: number,
    addedLines: number,
    removedLines: number,
    diffContent: string,
  ): string {
    const id = `hunk-${++this.hunkCounter}`;
    const hunk: Hunk = {
      id,
      location: { path, startLine, endLine },
      source: 'external',
      addedLines,
      removedLines,
      diffContent,
      timestamp: new Date().toISOString(),
    };

    const existing = this.hunks.get(path) ?? [];
    existing.push(hunk);
    this.hunks.set(path, existing);
    return id;
  }

  /** Scan git diff and attribute hunks. Agent hunks are those matching
   *  recorded agent edits; everything else is external. */
  async scanGitDiff(): Promise<number> {
    const result = await terminalRunCommand(
      'git diff --unified=0 HEAD 2>/dev/null',
      this.workspaceRoot,
    );

    if (!result.stdout) return 0;

    const diffLines = result.stdout.split('\n');
    let currentFile = '';
    let added = 0;
    let removed = 0;
    let hunkStart = 0;
    let hunkEnd = 0;
    let hunkContent: string[] = [];
    let scanned = 0;

    const flushHunk = () => {
      if (currentFile && hunkContent.length > 0) {
        // Check if this hunk matches a known agent edit
        const isAgent = this.isKnownAgentEdit(currentFile, hunkStart, hunkEnd);
        if (isAgent) {
          // Already recorded
        } else {
          this.recordExternalHunk(
            currentFile,
            hunkStart,
            hunkEnd,
            added,
            removed,
            hunkContent.join('\n'),
          );
          scanned++;
        }
      }
      hunkContent = [];
      added = 0;
      removed = 0;
    };

    for (const line of diffLines) {
      if (line.startsWith('diff --git')) {
        flushHunk();
        const match = line.match(/b\/(.+)$/);
        currentFile = match ? match[1] : '';
      } else if (line.startsWith('@@')) {
        flushHunk();
        const match = line.match(/@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
        if (match) {
          hunkStart = parseInt(match[1], 10);
          hunkEnd = hunkStart + parseInt(match[2] ?? '1', 10) - 1;
        }
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        added++;
        hunkContent.push(line);
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removed++;
        hunkContent.push(line);
      }
    }
    flushHunk();

    return scanned;
  }

  private isKnownAgentEdit(path: string, startLine: number, endLine: number): boolean {
    const fileHunks = this.hunks.get(path) ?? [];
    return fileHunks.some(
      (h) =>
        h.source === 'agent' &&
        h.location.startLine <= endLine &&
        h.location.endLine >= startLine,
    );
  }

  // ── Queries ──

  /** Get all hunks for a file. */
  getHunksForFile(path: string): Hunk[] {
    return this.hunks.get(path) ?? [];
  }

  /** Get all tracked files. */
  getTrackedFiles(): string[] {
    return [...this.hunks.keys()];
  }

  /** Get per-file summary. */
  getFileSummaries(): FileHunkSummary[] {
    const summaries: FileHunkSummary[] = [];
    for (const [path, hunks] of this.hunks) {
      const agentHunks = hunks.filter((h) => h.source === 'agent');
      const externalHunks = hunks.filter((h) => h.source === 'external');
      summaries.push({
        path,
        agentHunks: agentHunks.length,
        externalHunks: externalHunks.length,
        agentAdded: agentHunks.reduce((s, h) => s + h.addedLines, 0),
        agentRemoved: agentHunks.reduce((s, h) => s + h.removedLines, 0),
        externalAdded: externalHunks.reduce((s, h) => s + h.addedLines, 0),
        externalRemoved: externalHunks.reduce((s, h) => s + h.removedLines, 0),
      });
    }
    return summaries;
  }

  /** Get LOC report. */
  getLocReport(): LocReport {
    let agentAdded = 0;
    let agentRemoved = 0;
    let externalAdded = 0;
    let externalRemoved = 0;

    for (const hunks of this.hunks.values()) {
      for (const hunk of hunks) {
        if (hunk.source === 'agent') {
          agentAdded += hunk.addedLines;
          agentRemoved += hunk.removedLines;
        } else {
          externalAdded += hunk.addedLines;
          externalRemoved += hunk.removedLines;
        }
      }
    }

    return {
      totalAdded: agentAdded + externalAdded,
      totalRemoved: agentRemoved + externalRemoved,
      agentAdded,
      agentRemoved,
      externalAdded,
      externalRemoved,
      filesTouched: this.hunks.size,
    };
  }

  /** Get hunks by agent step. */
  getHunksByStep(step: number): Hunk[] {
    const result: Hunk[] = [];
    for (const hunks of this.hunks.values()) {
      for (const hunk of hunks) {
        if (hunk.agentStep === step) result.push(hunk);
      }
    }
    return result;
  }

  /** Format a summary for injection into agent context. */
  formatSummary(): string {
    const report = this.getLocReport();
    if (report.filesTouched === 0) return '';

    const lines = [
      `<change_attribution>`,
      `Files touched: ${report.filesTouched}`,
      `Agent: +${report.agentAdded} -${report.agentRemoved}`,
      `External: +${report.externalAdded} -${report.externalRemoved}`,
      `</change_attribution>`,
    ];
    return lines.join('\n');
  }

  /** Clear all tracked hunks. */
  clear(): void {
    this.hunks.clear();
    this.hunkCounter = 0;
  }
}

/** Create a hunk tracker for a workspace. */
export function getHunkTracker(workspaceRoot: string): HunkTracker {
  return new HunkTracker(workspaceRoot);
}
