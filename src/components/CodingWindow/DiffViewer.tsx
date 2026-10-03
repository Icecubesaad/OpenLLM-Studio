import { useMemo, type ReactNode } from 'react';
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
  /** Collapse long unchanged runs (Cursor-style). Default 3 context lines. */
  contextLines?: number;
}

/**
 * Minimal syntax tint for code in diffs — keywords / strings / comments.
 * Not a full highlighter; enough green/red rows stay readable with structure cues.
 */
function highlightCodeLine(line: string, tone: 'added' | 'removed' | 'unchanged'): ReactNode {
  const base =
    tone === 'added' ? 'text-[#5fd3b3]' : tone === 'removed' ? 'text-[#e07070]' : 'text-[#8d9cac]';
  // Tokenize roughly: strings, comments, keywords, numbers, rest
  const parts: Array<{ text: string; className: string }> = [];
  const re =
    /(\/\/.*$|\/\*[\s\S]*?\*\/|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|class|import|export|from|async|await|new|type|interface|extends|implements|public|private|static|void|null|undefined|true|false|this|try|catch|throw|switch|case|break|continue|default|of|in|as|typeof|keyof|readonly)\b|\b\d+\.?\d*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) {
      parts.push({ text: line.slice(last, m.index), className: base });
    }
    const tok = m[0];
    let cls = base;
    if (tok.startsWith('//') || tok.startsWith('#') || tok.startsWith('/*')) {
      cls = tone === 'unchanged' ? 'text-[#627181]' : 'text-[#627181]';
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      cls = tone === 'added' ? 'text-[#A8D8B8]' : tone === 'removed' ? 'text-[#F0AFAF]' : 'text-[#B8A9C9]';
    } else if (/^\d/.test(tok)) {
      cls = tone === 'added' ? 'text-[#C2E5CE]' : tone === 'removed' ? 'text-[#F5C8C8]' : 'text-[#D8B98A]';
    } else if (/^[a-z]/.test(tok)) {
      // keyword
      cls = tone === 'added' ? 'text-[#8FCFA4]' : tone === 'removed' ? 'text-[#E88A8A]' : 'text-[#8FA8C4]';
    }
    parts.push({ text: tok, className: cls });
    last = m.index + tok.length;
  }
  if (last < line.length) {
    parts.push({ text: line.slice(last), className: base });
  }
  if (parts.length === 0) {
    return <span className={base}>{line || ' '}</span>;
  }
  return (
    <>
      {parts.map((p, i) => (
        <span key={i} className={p.className}>
          {p.text}
        </span>
      ))}
    </>
  );
}

/**
 * Above this many lines on either side, skip O(m×n) LCS and use a cheaper
 * prefix/suffix line-level fallback (UX-14/15 — avoids jank on large files).
 */
export const MAX_LCS_LINES = 2000;

/**
 * Cheap fallback: match common prefix + suffix, treat the middle as a full
 * replace. Linear time; good enough for large-file review without freezing UI.
 */
function computePrefixSuffixDiff(oldLines: string[], newLines: string[]): DiffLine[] {
  const m = oldLines.length;
  const n = newLines.length;
  let prefix = 0;
  while (prefix < m && prefix < n && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    oldLines[m - 1 - suffix] === newLines[n - 1 - suffix]
  ) {
    suffix += 1;
  }
  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    result.push({ type: 'unchanged', oldLine: i + 1, newLine: i + 1, content: oldLines[i] });
  }
  for (let i = prefix; i < m - suffix; i++) {
    result.push({ type: 'removed', oldLine: i + 1, content: oldLines[i] });
  }
  for (let i = prefix; i < n - suffix; i++) {
    result.push({ type: 'added', newLine: i + 1, content: newLines[i] });
  }
  for (let k = 0; k < suffix; k++) {
    const oi = m - suffix + k;
    const ni = n - suffix + k;
    result.push({ type: 'unchanged', oldLine: oi + 1, newLine: ni + 1, content: oldLines[oi] });
  }
  return result;
}

/**
 * Compute a minimal line-based diff using a simple longest-common-subsequence
 * alignment. Returns a list of unified rows with optional old/new line numbers.
 * Large inputs fall back to prefix/suffix line-level diff (not word-level).
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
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

  // UX-14/15: O(m×n) LCS janks on multi-thousand-line files.
  if (m > MAX_LCS_LINES || n > MAX_LCS_LINES) {
    return computePrefixSuffixDiff(oldLines, newLines);
  }

  // Full LCS table. The old 2-row DP + backtrack against dp[(i-1)%2] read
  // stale rows (only the last two survived the forward pass), producing wrong
  // hunks on non-trivial diffs whenever the backtrack walked above those two
  // rows. m*n is capped at 4M cells (~32MB); larger inputs use the
  // prefix/suffix fallback.
  if (m * n > 4_000_000) {
    return computePrefixSuffixDiff(oldLines, newLines);
  }
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = 1; i <= m; i++) {
    const curr = dp[i];
    const prev = dp[i - 1];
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
    } else if (j > 0 && (i === 0 || dp[i - 1][j] <= dp[i][j - 1])) {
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

/**
 * Tag each diff row with its hunk index (-1 for unchanged context).
 * Hunk indices match `groupDiffIntoHunks`.
 */
export function annotateDiffHunks(rows: DiffLine[]): Array<DiffLine & { hunkIndex: number }> {
  let hunkIndex = -1;
  let inHunk = false;
  return rows.map((row) => {
    if (row.type === 'unchanged') {
      inHunk = false;
      return { ...row, hunkIndex: -1 };
    }
    if (!inHunk) {
      hunkIndex += 1;
      inHunk = true;
    }
    return { ...row, hunkIndex };
  });
}

/**
 * Rebuild file content from a line diff, treating selected hunks as kept
 * (proposed side) and the rest as discarded (original side).
 *
 * - `keepHunks` = set of hunk indices to take from the proposed/new side
 * - All other change hunks take the original/old side
 */
export function rebuildFromHunkSelection(
  oldText: string,
  newText: string,
  keepHunks: ReadonlySet<number>,
): string {
  const rows = annotateDiffHunks(computeLineDiff(oldText, newText));
  const out: string[] = [];
  for (const row of rows) {
    if (row.type === 'unchanged') {
      out.push(row.content);
      continue;
    }
    const keep = keepHunks.has(row.hunkIndex);
    if (row.type === 'removed') {
      // Original line: keep only when we are NOT taking the proposed change.
      if (!keep) out.push(row.content);
    } else if (row.type === 'added') {
      // Proposed line: keep only when we ARE taking the proposed change.
      if (keep) out.push(row.content);
    }
  }
  return out.join('\n');
}

/**
 * Reject a single hunk: undo that hunk's changes while keeping others.
 * Returns the new on-disk content (partial proposed).
 */
export function rejectHunkContent(
  original: string,
  proposed: string,
  hunkIndex: number,
): string {
  const rows = annotateDiffHunks(computeLineDiff(original, proposed));
  const totalHunks = rows.reduce((max, r) => Math.max(max, r.hunkIndex), -1) + 1;
  if (hunkIndex < 0 || hunkIndex >= totalHunks) return proposed;
  const keep = new Set<number>();
  for (let i = 0; i < totalHunks; i++) {
    if (i !== hunkIndex) keep.add(i);
  }
  return rebuildFromHunkSelection(original, proposed, keep);
}

/**
 * Accept a single hunk into the baseline: fold that hunk into `original`
 * so later reject-all only undoes remaining hunks. Returns the new original
 * baseline (proposed is unchanged / still full file on disk).
 */
export function acceptHunkIntoBaseline(
  original: string,
  proposed: string,
  hunkIndex: number,
): string {
  const rows = annotateDiffHunks(computeLineDiff(original, proposed));
  const totalHunks = rows.reduce((max, r) => Math.max(max, r.hunkIndex), -1) + 1;
  if (hunkIndex < 0 || hunkIndex >= totalHunks) return original;
  // Keep only the accepted hunk from proposed; everything else stays original.
  return rebuildFromHunkSelection(original, proposed, new Set([hunkIndex]));
}

type RenderItem =
  | { kind: 'row'; row: DiffLine; idx: number }
  | { kind: 'skip'; count: number; key: string };

/** Collapse long unchanged runs, keep `contextLines` around changes. */
function collapseUnchanged(rows: DiffLine[], contextLines: number): RenderItem[] {
  const changeIdx = new Set<number>();
  rows.forEach((r, i) => {
    if (r.type !== 'unchanged') changeIdx.add(i);
  });
  if (changeIdx.size === 0) {
    return rows.map((row, idx) => ({ kind: 'row' as const, row, idx }));
  }
  const keep = new Set<number>();
  for (const i of changeIdx) {
    for (let k = Math.max(0, i - contextLines); k <= Math.min(rows.length - 1, i + contextLines); k++) {
      keep.add(k);
    }
  }
  const out: RenderItem[] = [];
  let i = 0;
  while (i < rows.length) {
    if (keep.has(i)) {
      out.push({ kind: 'row', row: rows[i], idx: i });
      i++;
    } else {
      let j = i;
      while (j < rows.length && !keep.has(j)) j++;
      out.push({ kind: 'skip', count: j - i, key: `skip-${i}` });
      i = j;
    }
  }
  return out;
}

export function DiffViewer({ oldText, newText, contextLines = 3 }: DiffViewerProps) {
  const rows = useMemo(() => computeLineDiff(oldText, newText), [oldText, newText]);
  const items = useMemo(() => collapseUnchanged(rows, contextLines), [rows, contextLines]);

  return (
    <div className="flex flex-col h-full min-w-0 text-[12px] font-mono bg-[#070b10] rounded-lg overflow-hidden border border-[rgba(214,228,243,0.06)]" data-testid="diff-viewer">
      <div className="flex-1 overflow-auto min-w-0">
        <div className="w-max min-w-full">
        {rows.length === 0 ? (
          <div className="px-3 py-2 text-[#627181]">No changes</div>
        ) : (
          items.map((item) => {
            if (item.kind === 'skip') {
              return (
                <div
                  key={item.key}
                  className="px-3 py-1 text-[11px] text-[#627181] bg-[rgba(214,228,243,0.02)] border-b border-[rgba(214,228,243,0.04)] text-center"
                >
                  {item.count} unmodified line{item.count === 1 ? '' : 's'}
                </div>
              );
            }
            const { row, idx } = item;
            const isAdded = row.type === 'added';
            const isRemoved = row.type === 'removed';
            return (
              <div
                key={idx}
                className={`flex border-b border-[rgba(214,228,243,0.04)] ${
                  isAdded
                    ? 'bg-[rgba(122,192,144,0.1)] border-l-2 border-l-[#5fd3b3]'
                    : isRemoved
                    ? 'bg-[rgba(224,112,112,0.1)] border-l-2 border-l-[#e07070]'
                    : 'border-l-2 border-l-transparent'
                }`}
                data-diff-row={row.type}
              >
                <span className="flex-shrink-0 w-9 text-right px-1 py-0.5 text-[10px] text-[#627181] select-none border-r border-[rgba(214,228,243,0.05)]">
                  {row.oldLine ?? ''}
                </span>
                <span className="flex-shrink-0 w-9 text-right px-1 py-0.5 text-[10px] text-[#627181] select-none border-r border-[rgba(214,228,243,0.05)]">
                  {row.newLine ?? ''}
                </span>
                <span
                  className={`flex-shrink-0 w-4 text-center py-0.5 select-none ${
                    isAdded ? 'text-[#5fd3b3]' : isRemoved ? 'text-[#e07070]' : 'text-transparent'
                  }`}
                >
                  {isAdded ? '+' : isRemoved ? '−' : ' '}
                </span>
                <span className="flex-1 px-2 py-0.5 whitespace-pre">
                  {highlightCodeLine(row.content, isAdded ? 'added' : isRemoved ? 'removed' : 'unchanged')}
                </span>
              </div>
            );
          })
        )}
        </div>
      </div>
    </div>
  );
}
