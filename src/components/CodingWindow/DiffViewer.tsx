import { normalizeLineEndings } from '../../lib/coding/diffStats';

type DiffLine = {
  type: 'unchanged' | 'added' | 'removed';
  oldLine?: number;
  newLine?: number;
  content: string;
};

export interface DiffViewerProps {
  oldText: string;
  newText: string;
}

/**
 * Compute a minimal line-based diff using a simple longest-common-subsequence
 * alignment. Returns a list of unified rows with optional old/new line numbers.
 */
function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = normalizeLineEndings(oldText).split('\n');
  const newLines = normalizeLineEndings(newText).split('\n');

  if (oldLines.length === 1 && oldLines[0] === '' && newLines.length === 1 && newLines[0] === '') {
    return [];
  }
  if (oldLines.length === 1 && oldLines[0] === '') {
    return newLines.map((line, idx) => ({ type: 'added' as const, newLine: idx + 1, content: line }));
  }
  if (newLines.length === 1 && newLines[0] === '') {
    return oldLines.map((line, idx) => ({ type: 'removed' as const, oldLine: idx + 1, content: line }));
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

  const result: DiffLine[] = [];
  let i = m;
  let j = n;
  let oldNum = m;
  let newNum = n;

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      result.unshift({ type: 'unchanged', oldLine: oldNum, newLine: newNum, content: oldLines[i - 1] });
      i--;
      j--;
      oldNum--;
      newNum--;
    } else if (j > 0 && (i === 0 || dp[(i - 1) % 2][j] <= dp[i % 2][j - 1])) {
      result.unshift({ type: 'added', newLine: newNum, content: newLines[j - 1] });
      j--;
      newNum--;
    } else if (i > 0) {
      result.unshift({ type: 'removed', oldLine: oldNum, content: oldLines[i - 1] });
      i--;
      oldNum--;
    }
  }

  return result;
}

/** Group a flat list of diff rows into hunks of contiguous changes. */
export function groupDiffIntoHunks(rows: DiffLine[]): DiffLine[][] {
  const hunks: DiffLine[][] = [];
  let current: DiffLine[] = [];
  for (const row of rows) {
    if (row.type === 'unchanged') {
      if (current.length > 0) {
        hunks.push(current);
        current = [];
      }
    } else {
      current.push(row);
    }
  }
  if (current.length > 0) {
    hunks.push(current);
  }
  return hunks;
}

export function DiffViewer({ oldText, newText }: DiffViewerProps) {
  const rows = computeLineDiff(oldText, newText);

  return (
    <div className="flex flex-col h-full text-[12px] font-mono bg-[#0A0A0A]" data-testid="diff-viewer">
      <div className="flex-1 overflow-auto">
        {rows.length === 0 ? (
          <div className="px-3 py-2 text-[#6c6a64]">No changes</div>
        ) : (
          rows.map((row, idx) => {
            const isAdded = row.type === 'added';
            const isRemoved = row.type === 'removed';
            return (
              <div
                key={idx}
                className={`flex border-b border-[#1A1A1A] ${
                  isAdded
                    ? 'bg-[#1F3A1F]/30 border-l-2 border-l-[#7AC090]'
                    : isRemoved
                    ? 'bg-[#3A1F1F]/30 border-l-2 border-l-[#E07070]'
                    : ''
                }`}
                data-diff-row={row.type}
              >
                <span className="flex-shrink-0 w-10 text-right px-1.5 py-0.5 text-[#6c6a64] select-none border-r border-[#2A2A2A]">
                  {row.oldLine ?? ''}
                </span>
                <span className="flex-shrink-0 w-10 text-right px-1.5 py-0.5 text-[#6c6a64] select-none border-r border-[#2A2A2A]">
                  {row.newLine ?? ''}
                </span>
                <span
                  className={`flex-1 px-2 py-0.5 whitespace-pre ${
                    isAdded ? 'text-[#7AC090]' : isRemoved ? 'text-[#E07070]' : 'text-[#B1ADA1]'
                  }`}
                >
                  {row.content}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
