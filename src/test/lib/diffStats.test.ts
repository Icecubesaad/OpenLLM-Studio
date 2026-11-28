import { describe, expect, it } from 'vitest';
import { calculateLineDiffStats, normalizeLineEndings } from '../../lib/coding/diffStats';
import { CODING_TOOLS } from '../../lib/coding/tools';

describe('diffStats', () => {
  it('counts replacements as both removals and additions', () => {
    const stats = calculateLineDiffStats(
      'line 1\nold line\nline 3',
      'line 1\nnew line\nline 3'
    );

    expect(stats).toEqual({ added: 1, removed: 1 });
  });

  it('counts larger edits accurately', () => {
    const stats = calculateLineDiffStats(
      'a\nb\nc\nd',
      'a\nx\ny\nc\nz'
    );

    expect(stats).toEqual({ added: 3, removed: 2 });
  });

  it('normalizes CRLF before diffing', () => {
    expect(normalizeLineEndings('a\r\nb\r\n')).toBe('a\nb\n');
  });
});

describe('coding tool prompts', () => {
  it('does not mention user approval for file edits or writes', () => {
    const descriptions = CODING_TOOLS
      .filter((tool) => tool.name === 'edit_file' || tool.name === 'write_file')
      .map((tool) => tool.description);

    for (const description of descriptions) {
      expect(description.toLowerCase()).not.toContain('approval');
      expect(description.toLowerCase()).not.toContain('accept');
      // "rejected" legitimately appears as tool behavior ("write_file is
      // rejected on existing files") — what must never appear is an ask for
      // user approval before editing.
      expect(description.toLowerCase()).not.toContain('ask the user');
    }
  });
});
