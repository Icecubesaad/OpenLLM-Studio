import { describe, it, expect } from 'vitest';
import { estimateRoi, formatBytes, hardwareFit, quickstart, shortHash } from './enterpriseUtils';

describe('enterprise report helpers', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('shortens hashes without losing the tail', () => {
    expect(shortHash(null)).toBe('—');
    expect(shortHash('abcdef1234567890', 4, 4)).toBe('abcd…7890');
    expect(shortHash('short', 8, 4)).toBe('short');
  });

  it('gives conservative fit advice for CPU-only machines', () => {
    const fit = hardwareFit({ vram_gb: 0, ram_gb: 8, gpu_backend: 'cpu_only' });
    expect(fit.verdict).toBe('light');
    expect(fit.notes.join(' ')).toMatch(/CPU/);
    expect(fit.recommendedModel).toMatch(/Qwen/);
  });

  it('recommends a mid-size model when VRAM is ample', () => {
    expect(hardwareFit({ vram_gb: 16, ram_gb: 32, gpu_backend: 'nvidia' }).verdict).toBe('good');
  });

  it('computes break-even only when local is cheaper', () => {
    const saving = estimateRoi({
      hardwareUpfront: 2400,
      hoursPerMonth: 40,
      powerKw: 0.25,
      electricityRate: 0.15,
      cloudMonthly: 200,
      lifespanMonths: 36,
    });
    expect(saving.localMonthly).toBeCloseTo(68.1667, 3);
    expect(saving.monthlySaving).toBeGreaterThan(0);
    expect(saving.breakEvenMonths).toBeGreaterThan(0);
    expect(saving.annualSaving).toBeCloseTo(saving.monthlySaving * 12);

    const losing = estimateRoi({
      hardwareUpfront: 5000,
      hoursPerMonth: 0,
      powerKw: 0,
      electricityRate: 0,
      cloudMonthly: 1,
      lifespanMonths: 36,
    });
    expect(losing.breakEvenMonths).toBeNull();
  });

  it('embeds the key exactly once per snippet and normalises the base URL', () => {
    const snippets = quickstart('http://127.0.0.1:9876/', 'ollm_live_TESTKEY');
    expect(snippets.curl).toContain('http://127.0.0.1:9876/v1/chat/completions');
    expect(snippets.curl.match(/ollm_live_TESTKEY/g)).toHaveLength(1);
    expect(snippets.python).toContain('ollm_live_TESTKEY');
    expect(snippets.openai).toContain('http://127.0.0.1:9876/v1');
    expect(snippets.openai).toContain('ollm_live_TESTKEY');
  });
});
