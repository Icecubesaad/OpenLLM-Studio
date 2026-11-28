import { describe, it, expect } from 'vitest';
import { getContextBudget, parseContextWindow } from './contextBudget';
import { EFFECTIVE_CTX } from './agentConstants';

describe('parseContextWindow', () => {
  it('parses M / K tokens', () => {
    expect(parseContextWindow('1M tokens')).toBe(1_000_000);
    expect(parseContextWindow('200K tokens')).toBe(200_000);
    expect(parseContextWindow('8K tokens')).toBe(8_000);
  });
  it('returns null for unknown specs', () => {
    expect(parseContextWindow('unknown')).toBeNull();
  });
});

describe('getContextBudget', () => {
  it('uses the real cloud model window when known', () => {
    // Claude Sonnet 4.6 is advertised at 1M tokens; the dial must not lie with 20k.
    expect(getContextBudget('claude-sonnet-4-6')).toBe(1_000_000);
    expect(getContextBudget('claude-haiku-4-5-20251001')).toBe(200_000);
    expect(getContextBudget('anthropic/claude-sonnet-4')).toBe(200_000);
    expect(getContextBudget('gpt-4o')).toBe(128_000);
    expect(getContextBudget('gpt-5-latest')).toBe(400_000);
  });
  it('falls back to the local floor for unknown / local models', () => {
    expect(getContextBudget('')).toBe(EFFECTIVE_CTX);
    expect(getContextBudget('llama-3.1-8b-instruct')).toBe(EFFECTIVE_CTX);
    expect(getContextBudget('some-brand-new-model')).toBe(EFFECTIVE_CTX);
  });
  it('uses Settings → Optimization num_ctx for local models', () => {
    expect(getContextBudget('llama-3.1-8b-instruct', 65536)).toBe(65536);
    expect(getContextBudget('local-qwen', 8192)).toBe(8192);
    // Cloud catalog still wins over local override
    expect(getContextBudget('gpt-4o', 8192)).toBe(128_000);
  });
  it('clamps absurd local values into the UI range', () => {
    expect(getContextBudget('local-x', 100)).toBe(2048);
    expect(getContextBudget('local-x', 999_999)).toBe(262144);
  });

  it('honors a 130k-ish settings value (not the 20k default floor)', () => {
    expect(getContextBudget('my-local-gguf', 131072)).toBe(131072);
    expect(getContextBudget('my-local-gguf', 130_000)).toBe(130_000);
  });
});
