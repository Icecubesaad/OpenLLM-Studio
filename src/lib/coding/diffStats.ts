export interface LineDiffStats {
  added: number;
  removed: number;
}

export function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n/g, '\n');
}

export function calculateLineDiffStats(original: string, proposed: string): LineDiffStats {
  const before = normalizeLineEndings(original).split('\n');
  const after = normalizeLineEndings(proposed).split('\n');

  if (before.length === 1 && before[0] === '') {
    return {
      added: after.length === 1 && after[0] === '' ? 0 : after.length,
      removed: 0,
    };
  }

  const rows = before.length;
  const cols = after.length;
  // Cap the O(m*n) table like DiffViewer: stats are display-only, so fall back
  // to a linear prefix/suffix count on huge files instead of allocating GBs.
  if (rows * cols > 4_000_000) {
    let prefix = 0;
    while (prefix < rows && prefix < cols && before[prefix] === after[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < rows - prefix &&
      suffix < cols - prefix &&
      before[rows - 1 - suffix] === after[cols - 1 - suffix]
    ) {
      suffix++;
    }
    return { added: cols - prefix - suffix, removed: rows - prefix - suffix };
  }
  const lcs: number[][] = Array.from({ length: rows + 1 }, () => Array(cols + 1).fill(0));

  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j]
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;

  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      i++;
      j++;
      continue;
    }

    if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      removed++;
      i++;
    } else {
      added++;
      j++;
    }
  }

  removed += rows - i;
  added += cols - j;

  return { added, removed };
}
