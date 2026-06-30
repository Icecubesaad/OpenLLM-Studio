import { describe, it, expect } from 'vitest';
import { SYSTEM_PROMPT } from './agentConstants';

describe('SYSTEM_PROMPT edit tool guidance', () => {
  it('instructs apply_patch as default for multi-hunk changes', () => {
    const lower = SYSTEM_PROMPT.toLowerCase();
    expect(lower).toContain('prefer apply_patch');
    expect(lower).toContain('multi-hunk');
  });

  it('limits edit_file to single surgical edits', () => {
    const lower = SYSTEM_PROMPT.toLowerCase();
    expect(lower).toContain('single');
    expect(lower).toContain('surgical');
  });

  it('gives concrete examples for choosing each tool', () => {
    const lower = SYSTEM_PROMPT.toLowerCase();
    expect(lower).toContain('single 3-line fix');
    expect(lower).toContain('edit_file');
    expect(lower).toContain('apply_patch');
  });
});
