import { describe, it, expect } from 'vitest';
import { ToolExecutor } from './toolExecutor';

// M3: recentFileReads must stay bounded across a long session so memory and
// the subagent context seed don't grow without limit. Without eviction a
// session reading thousands of files leaks memory and bloats every seed.
describe('ToolExecutor session read tracking is bounded (M3)', () => {
  const workspaceRoot = '/workspace';

  it('caps the number of remembered reads', () => {
    const executor = new ToolExecutor(workspaceRoot);
    // Track far more reads than any reasonable cap.
    for (let i = 0; i < 5000; i++) {
      executor.trackFileRead(`${workspaceRoot}/src/file-${i}.ts`);
    }
    const reads = executor.getSessionReadFiles();
    // Must be bounded, not 5000.
    expect(reads.length).toBeLessThan(5000);
    // A sane cap exists and is respected.
    expect(reads.length).toBeLessThanOrEqual(2000);
  });

  it('still recognizes recently read files after eviction (LRU keeps newest)', () => {
    const executor = new ToolExecutor(workspaceRoot);
    for (let i = 0; i < 5000; i++) {
      executor.trackFileRead(`${workspaceRoot}/src/file-${i}.ts`);
    }
    // The most recent read must still be recognized.
    expect(executor.hasSessionRead(`${workspaceRoot}/src/file-4999.ts`)).toBe(true);
  });

  it('does not keep the oldest reads once over capacity', () => {
    const executor = new ToolExecutor(workspaceRoot);
    for (let i = 0; i < 5000; i++) {
      executor.trackFileRead(`${workspaceRoot}/src/file-${i}.ts`);
    }
    // The very oldest entry should have been evicted.
    expect(executor.hasSessionRead(`${workspaceRoot}/src/file-0.ts`)).toBe(false);
  });
});
