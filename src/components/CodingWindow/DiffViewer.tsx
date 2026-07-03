import { normalizeLineEndings } from '../../lib/coding/diffStats';

type DiffLine = {
  type: 'unchanged' | 'added' | 'removed';
  oldLine?: string;
  newLine?: string;
};

export interface DiffViewerProps {
  oldText: string;
  newText: string;
}

/**
 * Compute a minimal line-based diff using a simple longest-common-subsequence
 * alignment. This keeps the component dependency-free (the `diff` package is
 * not installed). The result is a list of rows suitable for side-by-side
 * rendering. Adjacent changed rows can be grouped into hunks by consumers.
 */
function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = normalizeLineEndings(oldText).split('\n');
  const newLines = normalizeLineEndings(newText).split('\n');

  // Handle empty-string cases gracefully.
  if (oldLines.length === 1 && oldLines[0] === '' && newLines.length === 1 && newLines[0] === '') {
    return [];
  }
  if (oldLines.length === 1 && oldLines[0] === '') {
    return newLines.map((line) => ({ type: 'added', newLine: line }));
  }
  if (newLines.length === 1 && newLines[0] === '') {
    return oldLines.map((line) => ({ type: 'removed', oldLine: line }));
  }

  const m = oldLines.length;
  const n = newLines.length;
  // Use a rolling 2-row DP array to keep memory reasonable.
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

  // Backtrack to build the aligned rows.
  const result: DiffLine[] = [];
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
  const oldLineNumberWidth = Math.max(3, rows.filter((r) => r.oldLine !== undefined).length.toString().length);
  const newLineNumberWidth = Math.max(3, rows.filter((r) => r.newLine !== undefined).length.toString().length);

  let oldNum = 0;
  let newNum = 0;

  return (
    <div className="flex flex-col h-full text-[12px] font-mono bg-[#0A0A0A]" data-testid="diff-viewer">
      <div className="flex border-b border-[#2A2A2A]">
        <div className="w-1/2 px-3 py-1.5 text-[#B1ADA1] border-r border-[#2A2A2A]">Before</div>
        <div className="w-1/2 px-3 py-1.5 text-[#B1ADA1]">After</div>
      </div>
      <div className="flex-1 overflow-auto">
        {rows.length === 0 ? (
          <div className="px-3 py-2 text-[#6c6a64]">No changes</div>
        ) : (
          rows.map((row, idx) => {
            if (row.type === 'unchanged') {
              oldNum++;
              newNum++;
            } else if (row.type === 'removed') {
              oldNum++;
            } else {
              newNum++;
            }

            const leftBg = row.type === 'removed' ? 'bg-[#3A1F1F]/60' : 'bg-transparent';
            const rightBg = row.type === 'added' ? 'bg-[#1F3A1F]/60' : 'bg-transparent';
            const leftText = row.type === 'removed' ? 'text-[#E07070]' : 'text-[#B1ADA1]';
            const rightText = row.type === 'added' ? 'text-[#7AC090]' : 'text-[#B1ADA1]';

            return (
              <div key={idx} className="flex border-b border-[#1A1A1A]" data-diff-row={row.type}>
                <div className={`w-1/2 flex border-r border-[#2A2A2A] ${leftBg}`}>
                  <span
                    className="flex-shrink-0 px-2 py-0.5 text-[#6c6a64] select-none border-r border-[#2A2A2A]"
                    style={{ minWidth: `${oldLineNumberWidth + 1}ch` }}
                  >
                    {row.oldLine !== undefined ? oldNum : ''}
                  </span>
                  <span className={`flex-1 px-2 py-0.5 whitespace-pre ${leftText}`}>
                    {row.oldLine ?? ''}
                  </span>
                </div>
                <div className={`w-1/2 flex ${rightBg}`}>
                  <span
                    className="flex-shrink-0 px-2 py-0.5 text-[#6c6a64] select-none border-r border-[#2A2A2A]"
                    style={{ minWidth: `${newLineNumberWidth + 1}ch` }}
                  >
                    {row.newLine !== undefined ? newNum : ''}
                  </span>
                  <span className={`flex-1 px-2 py-0.5 whitespace-pre ${rightText}`}>
                    {row.newLine ?? ''}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
