import { describe, it, expect } from 'vitest';
import {
  computeLineDiff,
  groupDiffIntoHunks,
  rebuildFromHunkSelection,
  rejectHunkContent,
} from './DiffViewer';

function applyRows(
  oldText: string,
  rows: Array<{ type: 'unchanged' | 'added' | 'removed'; content: string }>,
): string {
  const out: string[] = [];
  for (const r of rows) {
    if (r.type !== 'removed') out.push(r.content);
  }
  void oldText;
  return out.join('\n');
}

describe('computeLineDiff', () => {
  it('marks identical texts fully unchanged with correct line numbers', () => {
    const rows = computeLineDiff('a\nb\nc', 'a\nb\nc');
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.type === 'unchanged')).toBe(true);
    expect(rows[0]).toMatchObject({ oldLine: 1, newLine: 1 });
    expect(rows[2]).toMatchObject({ oldLine: 3, newLine: 3 });
  });

  it('detects a single-line change as remove+add', () => {
    const rows = computeLineDiff('a\nb\nc', 'a\nB\nc');
    expect(rows.filter((r) => r.type === 'unchanged')).toHaveLength(2);
    expect(rows.some((r) => r.type === 'removed' && r.content === 'b')).toBe(true);
    expect(rows.some((r) => r.type === 'added' && r.content === 'B')).toBe(true);
  });

  it('round-trips: applying added/unchanged rows rebuilds the new text', () => {
    const oldText = 'l1\nl2\nl3\nl4\nl5';
    const newText = 'l1\nl2 changed\nl3\nl4\nl5 added';
    const rows = computeLineDiff(oldText, newText);
    expect(applyRows(oldText, rows)).toBe(newText);
  });

  it('handles non-trivial interleavings (the old 2-row backtrack failed these)', () => {
    const oldText = 'a\nb\nc\nd\ne\nf';
    const newText = 'a\nx\nc\ny\ne\nz';
    const rows = computeLineDiff(oldText, newText);
    expect(applyRows(oldText, rows)).toBe(newText);
    // Unchanged anchors must keep both line numbers in order.
    const unchanged = rows.filter((r) => r.type === 'unchanged');
    expect(unchanged.map((r) => r.content)).toEqual(['a', 'c', 'e']);
    const olds = unchanged.map((r) => r.oldLine);
    const news = unchanged.map((r) => r.newLine);
    expect([...olds].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(olds);
    expect([...news].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(news);
  });

  it('falls back to prefix/suffix for huge inputs without hanging', () => {
    const oldText = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
    const newText = `changed\n${oldText}`;
    const rows = computeLineDiff(oldText, newText);
    expect(rows.length).toBeGreaterThan(0);
    expect(applyRows(oldText, rows)).toBe(newText);
  });
});

describe('hunk helpers', () => {
  it('groups contiguous changes and rebuilds per-hunk selection', () => {
    const oldText = 'a\nb\nc\nd';
    const newText = 'a\nB\nc\nD';
    const rows = computeLineDiff(oldText, newText);
    const hunks = groupDiffIntoHunks(rows);
    expect(hunks).toHaveLength(2);
    expect(rebuildFromHunkSelection(oldText, newText, new Set([0]))).toBe('a\nB\nc\nd');
    expect(rebuildFromHunkSelection(oldText, newText, new Set([0, 1]))).toBe(newText);
    expect(rejectHunkContent(oldText, newText, 0)).toBe('a\nb\nc\nD');
  });
});
