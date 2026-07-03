import type { PendingEdit } from '../../lib/coding/types';
import { DiffViewer, groupDiffIntoHunks } from './DiffViewer';
import { normalizeLineEndings } from '../../lib/coding/diffStats';

export interface PendingEditsPanelProps {
  edits: PendingEdit[];
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
  onAcceptHunk: (editId: string, hunkIndex: number) => void;
  onRejectHunk: (editId: string, hunkIndex: number) => void;
}

interface HunkInfo {
  hunkIndex: number;
  startRow: number;
  endRow: number;
  addedCount: number;
  removedCount: number;
}

function buildHunks(oldText: string, newText: string): HunkInfo[] {
  const oldLines = normalizeLineEndings(oldText).split('\n');
  const newLines = normalizeLineEndings(newText).split('\n');

  // Fallback empty handling.
  if (oldLines.length === 1 && oldLines[0] === '' && newLines.length === 1 && newLines[0] === '') {
    return [];
  }

  const rows = (() => {
    if (oldLines.length === 1 && oldLines[0] === '') {
      return newLines.map((line) => ({ type: 'added' as const, newLine: line }));
    }
    if (newLines.length === 1 && newLines[0] === '') {
      return oldLines.map((line) => ({ type: 'removed' as const, oldLine: line }));
    }

    const m = oldLines.length;
    const n = newLines.length;
    const dp: number[][] = [Array(n + 1).fill(0), Array(n + 1).fill(0)];

    for (let i = 1; i <= m; i++) {
      const curr = dp[i % 2];
      const prev = dp[(i - 1) % 2];
      curr[0] = 0;
      for (let j = 1; j <= n; j++) {
        if (oldLines[i - 1] === newLines[j - 1]) {
          curr[j] = prev[j - 1] + 1;
        } else {
          curr[j] = Math.max(prev[j], curr[j - 1]);
        }
      }
    }

    const result: { type: 'unchanged' | 'added' | 'removed'; oldLine?: string; newLine?: string }[] = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
        result.unshift({ type: 'unchanged', oldLine: oldLines[i - 1], newLine: newLines[j - 1] });
        i--;
        j--;
      } else if (j > 0 && (i === 0 || dp[(i - 1) % 2][j] <= dp[i % 2][j - 1])) {
        result.unshift({ type: 'added', newLine: newLines[j - 1] });
        j--;
      } else if (i > 0) {
        result.unshift({ type: 'removed', oldLine: oldLines[i - 1] });
        i--;
      }
    }
    return result;
  })();

  const hunks = groupDiffIntoHunks(rows);
  let rowCursor = 0;
  return hunks.map((hunk, hunkIndex) => {
    const startRow = rowCursor;
    const endRow = rowCursor + hunk.length - 1;
    rowCursor += hunk.length;
    // Count separators (unchanged rows) between hunks.
    if (hunkIndex < hunks.length - 1) {
      while (rowCursor < rows.length && rows[rowCursor].type === 'unchanged') {
        rowCursor++;
      }
    }
    const addedCount = hunk.filter((r) => r.type === 'added').length;
    const removedCount = hunk.filter((r) => r.type === 'removed').length;
    return { hunkIndex, startRow, endRow, addedCount, removedCount };
  });
}

export function PendingEditsPanel({
  edits,
  onAccept,
  onReject,
  onAcceptHunk,
  onRejectHunk,
}: PendingEditsPanelProps) {
  if (edits.length === 0) return null;

  return (
    <div className="flex flex-col h-full bg-[#0A0A0A]" data-testid="pending-edits-panel">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[rgba(250,249,245,0.06)]">
        <div className="flex items-center gap-2">
          <span className="w-1 h-1 rounded-full bg-[#C15F3C]" />
          <span className="text-[10px] font-semibold text-[#a09d96] tracking-[0.15em] uppercase">
            Pending Edits
          </span>
          <span className="text-[10px] text-[#6c6a64] font-mono">({edits.length})</span>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {edits.map((edit) => {
          const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
          const hunks = buildHunks(edit.original, edit.proposed);

          return (
            <div
              key={edit.id}
              className="rounded-xl border border-[rgba(250,249,245,0.10)] bg-[#111111] overflow-hidden"
              data-testid={`pending-edit-card-${edit.id}`}
            >
              {/* Card header */}
              <div className="flex items-center justify-between px-3 py-2 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.06)]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[#C15F3C] text-xs font-medium">PENDING EDIT</span>
                  <span className="text-white text-sm truncate" title={edit.path}>
                    {fileName}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button
                    onClick={() => onReject(edit.id)}
                    className="click-scale px-3 py-1.5 text-xs font-medium bg-[#2A1F1F] hover:bg-[#3A2A2A] text-[#B1ADA1] hover:text-[#E07070] border border-[#E07070]/20 rounded-lg transition-all flex items-center gap-1"
                    data-testid={`reject-edit-${edit.id}`}
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                    Reject All
                  </button>
                  <button
                    onClick={() => onAccept(edit.id)}
                    className="click-scale px-3 py-1.5 text-xs font-medium bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all flex items-center gap-1 shadow-[0_4px_12px_-4px_rgba(193,95,60,0.4)]"
                    data-testid={`accept-edit-${edit.id}`}
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                    Accept All
                  </button>
                </div>
              </div>

              {/* Description */}
              {edit.description && (
                <div className="px-3 py-1.5 bg-[#0F0F0F] border-b border-[rgba(250,249,245,0.06)]">
                  <p className="text-[#B1ADA1] text-xs">{edit.description}</p>
                </div>
              )}

              {/* Diff */}
              <div className="h-64 border-b border-[rgba(250,249,245,0.06)]">
                <DiffViewer oldText={edit.original} newText={edit.proposed} />
              </div>

              {/* Hunk actions */}
              {hunks.length > 0 && (
                <div className="px-3 py-2 space-y-1.5 bg-[#0F0F0F]">
                  <div className="text-[10px] font-semibold text-[#a09d96] uppercase tracking-wider">
                    Hunks ({hunks.length})
                  </div>
                  {hunks.map((hunk) => (
                    <div
                      key={hunk.hunkIndex}
                      className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-[#1a1a18] border border-[rgba(250,249,245,0.06)]"
                      data-testid={`hunk-${edit.id}-${hunk.hunkIndex}`}
                    >
                      <span className="text-[11px] text-[#B1ADA1]">
                        Lines {hunk.startRow + 1}–{hunk.endRow + 1}
                        <span className="ml-2 text-[10px] font-mono">
                          <span className="text-[#7AC090]">+{hunk.addedCount}</span>
                          {' '}
                          <span className="text-[#E07070]">-{hunk.removedCount}</span>
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => onRejectHunk(edit.id, hunk.hunkIndex)}
                          className="click-scale px-2 py-0.5 text-[10px] font-medium rounded bg-[#2A1F1F] hover:bg-[#3A2A2A] text-[#B1ADA1] hover:text-[#E07070] border border-[#E07070]/20 transition-all"
                          data-testid={`reject-hunk-${edit.id}-${hunk.hunkIndex}`}
                        >
                          Reject
                        </button>
                        <button
                          onClick={() => onAcceptHunk(edit.id, hunk.hunkIndex)}
                          className="click-scale px-2 py-0.5 text-[10px] font-medium rounded bg-[#C15F3C] hover:bg-[#A84E2F] text-white transition-all"
                          data-testid={`accept-hunk-${edit.id}-${hunk.hunkIndex}`}
                        >
                          Accept
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
