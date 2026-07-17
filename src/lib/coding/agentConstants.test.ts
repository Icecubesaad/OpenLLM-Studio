import { describe, it, expect } from 'vitest';
import { SYSTEM_PROMPT, EFFECTIVE_CTX, applyOutputLimit } from './agentConstants';

describe('SYSTEM_PROMPT edit tool guidance', () => {
  it('instructs apply_patch as default for multi-hunk changes', () => {
    const lower = SYSTEM_PROMPT.toLowerCase();
    expect(lower).toContain('apply_patch is the default');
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

describe('EFFECTIVE_CTX', () => {
  it('is at least the Rust spawn floor', () => {
    expect(EFFECTIVE_CTX).toBeGreaterThanOrEqual(20480);
  });

  it('matches the actual agent context-window floor (-c)', () => {
    // MUST match OptimizationCalculator::calculate num_ctx (optimization.rs
    // test_full_calculation = 20480) so compaction fires before the
    // server silently truncates (L3.5).
    expect(EFFECTIVE_CTX).toBe(20480);
  });
});

describe('applyOutputLimit', () => {
  it('returns text unchanged when under default cap', () => {
    const text = 'a'.repeat(100);
    expect(applyOutputLimit(text)).toBe(text);
  });

  it('truncates using default cap of 15000', () => {
    const text = 'a'.repeat(20000);
    const result = applyOutputLimit(text);
    expect(result.length).toBeLessThan(text.length);
    expect(result.startsWith('a')).toBe(true);
    expect(result.endsWith('a')).toBe(true);
    expect(result).toContain('... (');
  });

  it('truncates using custom cap', () => {
    const text = 'b'.repeat(5000);
    const customCap = 2000;
    const result = applyOutputLimit(text, customCap);
    expect(result.length).toBeLessThan(text.length);
    expect(result.startsWith('b')).toBe(true);
    expect(result.endsWith('b')).toBe(true);
    expect(result).toContain('... (');
  });

  it('returns text unchanged when under custom cap', () => {
    const text = 'c'.repeat(1000);
    expect(applyOutputLimit(text, 2000)).toBe(text);
  });

  it('uses default cap when cap is undefined', () => {
    const text = 'a'.repeat(20000);
    expect(applyOutputLimit(text)).toBe(applyOutputLimit(text, 15000));
  });
});
