import { describe, expect, it } from 'vitest';
import { applyInlineReplacement } from './InlineEditModal';

describe('applyInlineReplacement', () => {
  it('applies a replacement to the current editor buffer', () => {
    expect(
      applyInlineReplacement('const value = 1;\n', 'const value = 1;', 'const value = 2;'),
    ).toBe('const value = 2;\n');
  });

  it('does not manufacture a result when a dirty buffer no longer contains the selection', () => {
    expect(applyInlineReplacement('const value = 3;\n', 'const value = 1;', 'const value = 2;')).toBeNull();
  });
});
