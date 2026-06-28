export function reindentReplacement(replace: string, targetIndent: string): string {
  if (!targetIndent) return replace;
  const lines = replace.replace(/\r\n/g, '\n').split('\n');
  const indentOf = (l: string) => l.length - l.trimStart().length;
  let baseIndent = Infinity;
  for (const line of lines) {
    if (line.trim() === '') continue;
    baseIndent = Math.min(baseIndent, indentOf(line));
  }
  if (!isFinite(baseIndent)) baseIndent = 0;
  return lines
    .map((line) => {
      if (line.trim() === '') return line;
      const stripped = line.slice(Math.min(indentOf(line), baseIndent));
      return targetIndent + stripped;
    })
    .join('\n');
}

export function fuzzyFindByAnchors(
  original: string,
  search: string,
  fallbackIndent: string
): { start: number; end: number; indent: string } | null {
  const origLines = original.replace(/\r\n/g, '\n').split('\n');
  const searchLines = search.replace(/\r\n/g, '\n').split('\n').filter(l => l.trim());
  if (searchLines.length === 0) return null;

  const firstAnchor = searchLines[0].trim();
  const lastAnchor = searchLines[searchLines.length - 1].trim();
  if (!firstAnchor || !lastAnchor) return null;

  const firstIdx = origLines.findIndex(l => l.trim() === firstAnchor);
  if (firstIdx === -1) return null;

  const lastIdx = origLines.findIndex((l, i) => i > firstIdx && l.trim() === lastAnchor);
  if (lastIdx === -1) return null;

  const startLine = firstIdx;
  const endLine = lastIdx + 1;
  const indent = origLines[startLine]?.match(/^\s*/)?.[0] || fallbackIndent;

  const startOffset = origLines.slice(0, startLine).join('\n').length + (startLine > 0 ? 1 : 0);
  const endOffset = origLines.slice(0, endLine).join('\n').length;

  return { start: startOffset, end: endOffset, indent };
}

function levenshteinDist(a: string, b: string): number {
  const MAX_LEN = 200;
  if (a.length > MAX_LEN) a = a.slice(0, MAX_LEN);
  if (b.length > MAX_LEN) b = b.slice(0, MAX_LEN);
  const matrix: number[] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = i;
  for (let i = 1; i <= a.length; i++) {
    let prev = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(
        matrix[j] + 1,
        prev + 1,
        matrix[j - 1] + cost
      );
      matrix[j - 1] = prev;
      prev = val;
    }
    matrix[b.length] = prev;
  }
  return matrix[b.length];
}

export function fuzzyFindByLevenshtein(
  original: string,
  search: string
): { start: number; end: number; indent: string } | null {
  const origLines = original.replace(/\r\n/g, '\n').split('\n');
  let searchLines = search.replace(/\r\n/g, '\n').split('\n');

  const sStart = searchLines.findIndex(l => l.trim() !== '');
  const sEnd = searchLines.length - 1 - [...searchLines].reverse().findIndex(l => l.trim() !== '');
  if (sStart === -1 || sEnd < sStart) return null;
  searchLines = searchLines.slice(sStart, sEnd + 1);
  if (searchLines.length === 0) return null;

  const slen = searchLines.length;
  let bestScore = Infinity;
  let bestStart = -1;
  let bestIndent = '';

  for (let i = 0; i + slen <= origLines.length; i++) {
    let totalScore = 0;
    let matchedAll = true;
    for (let j = 0; j < slen; j++) {
      const orig = origLines[i + j].trim();
      const searchLine = searchLines[j].trim();
      if (orig.length < 3 && searchLine.length < 3) continue;
      const maxLen = Math.max(orig.length, searchLine.length);
      const dist = levenshteinDist(orig, searchLine);
      if (dist > maxLen * 0.3) { matchedAll = false; break; }
      totalScore += dist;
    }
    if (matchedAll && totalScore < bestScore) {
      bestScore = totalScore;
      bestStart = i;
      bestIndent = origLines[i]?.match(/^\s*/)?.[0] || '';
    }
  }

  if (bestStart === -1) return null;

  const startOffset = origLines.slice(0, bestStart).join('\n').length + (bestStart > 0 ? 1 : 0);
  const endOffset = origLines.slice(0, bestStart + slen).join('\n').length;
  return { start: startOffset, end: endOffset, indent: bestIndent };
}

export function findSearchMatch(
  original: string,
  search: string
): { start: number; end: number; indent: string } | null {
  // 1. Exact match
  const idx = original.indexOf(search);
  if (idx !== -1) {
    return { start: idx, end: idx + search.length, indent: '' };
  }

  // 2. Normalize line endings + trailing whitespace per line
  const normalize = (s: string) =>
    s.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
  const origNorm = normalize(original);
  const searchNorm = normalize(search);
  const idx2 = origNorm.indexOf(searchNorm);
  if (idx2 !== -1) {
    const linesBefore = origNorm.slice(0, idx2).split('\n').length - 1;
    const searchLineCount = searchNorm.split('\n').length;
    const origLines = original.split('\n');
    const startOffset = origLines.slice(0, linesBefore).join('\n').length + (linesBefore > 0 ? 1 : 0);
    const endLine = linesBefore + searchLineCount;
    const endOffset = origLines.slice(0, endLine).join('\n').length;
    return { start: startOffset, end: endOffset, indent: '' };
  }

  // 3. Indentation-tolerant: trimmed lines must match; capture indent prefix
  const searchLines = search.replace(/\r\n/g, '\n').split('\n');
  const sStart = searchLines.findIndex((l) => l.trim() !== '');
  const sEnd = searchLines.length - 1 - [...searchLines].reverse().findIndex((l) => l.trim() !== '');
  if (sStart === -1) return null;
  const trimmedSearch = searchLines.slice(sStart, sEnd + 1).map((l) => l.trim());

  const origLines = original.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i + trimmedSearch.length <= origLines.length; i++) {
    let matchOk = true;
    let indent: string | null = null;
    for (let j = 0; j < trimmedSearch.length; j++) {
      const oLine = origLines[i + j];
      const sLine = trimmedSearch[j];
      if (sLine === '') {
        if (oLine.trim() !== '') { matchOk = false; break; }
        continue;
      }
      const idxInOrig = oLine.indexOf(sLine);
      if (idxInOrig === -1 || oLine.trim() !== sLine) {
        matchOk = false;
        break;
      }
      const lineIndent = oLine.slice(0, oLine.length - oLine.trimStart().length);
      if (indent === null) indent = lineIndent;
    }
    if (matchOk) {
      const startOffset = origLines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0);
      const endOffset = origLines.slice(0, i + trimmedSearch.length).join('\n').length;
      return { start: startOffset, end: endOffset, indent: indent || '' };
    }
  }

  // 4. Whitespace-collapsed
  const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim();
  const searchCollapsed = collapseWs(search);
  const origCollapsed = collapseWs(original);
  if (searchCollapsed.length > 10) {
    const wsIdx = origCollapsed.indexOf(searchCollapsed);
    if (wsIdx !== -1) {
      const prefix = origCollapsed.slice(0, wsIdx);
      const linesBefore = prefix.split(' ').filter(Boolean).length;
      if (linesBefore < origLines.length) {
        const indent = origLines[linesBefore]?.match(/^\s*/)?.[0] || '';
        return fuzzyFindByAnchors(original, search, indent);
      }
    }
  }

  // 5. Escape-normalized
  const unescape = (s: string) =>
    s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\');
  const searchUnescaped = unescape(search);
  const idx5 = original.indexOf(searchUnescaped);
  if (idx5 !== -1) {
    return { start: idx5, end: idx5 + searchUnescaped.length, indent: '' };
  }

  // 6. Line-anchored Levenshtein
  return fuzzyFindByLevenshtein(original, search);
}
