import { describe, it, expect } from 'vitest';
import {
  normalizeSubagentPath,
  newSubagentDedupState,
  subagentDedupCheck,
  recordSubagentToolForDedup,
} from './subagents';

describe('normalizeSubagentPath (ECON-1)', () => {
  const ws = '/c:/users/saadq/downloads/pakvista-cicd';

  it('treats absolute and relative forms of the same file as equal', () => {
    const abs = normalizeSubagentPath('/c:/users/saadq/downloads/pakvista-cicd/Dockerfile', ws);
    const rel = normalizeSubagentPath('Dockerfile', ws);
    expect(abs).toBe(rel);
    expect(abs).toContain('dockerfile');
  });

  it('is case-insensitive and normalizes backslashes', () => {
    const a = normalizeSubagentPath('SRC\\App.ts', ws);
    const b = normalizeSubagentPath('src/app.ts', ws);
    expect(a).toBe(b);
  });
});

describe('subagentDedupCheck (ECON-1)', () => {
  const ws = '/c:/users/saadq/downloads/pakvista-cicd';

  it('short-circuits a re-read of an already-read file', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('read_file', { path: 'Dockerfile' }, state, ws);

    const msg = subagentDedupCheck('read_file', { path: '/c:/users/saadq/downloads/pakvista-cicd/Dockerfile' }, state, ws, new Set());
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('allows a re-read after the file was edited', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('read_file', { path: 'src/app.ts' }, state, ws);

    const edited = new Set([normalizeSubagentPath('src/app.ts', ws)]);
    const msg = subagentDedupCheck('read_file', { path: 'src/app.ts' }, state, ws, edited);
    expect(msg).toBeNull();
  });

  it('short-circuits an identical repeated grep', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('grep', { pattern: 'TODO' }, state, ws);

    const msg = subagentDedupCheck('grep', { pattern: 'TODO' }, state, ws, new Set());
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('allows a different grep pattern', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('grep', { pattern: 'TODO' }, state, ws);

    const msg = subagentDedupCheck('grep', { pattern: 'FIXME' }, state, ws, new Set());
    expect(msg).toBeNull();
  });

  it('does not short-circuit writes or edits', () => {
    const state = newSubagentDedupState();
    const msg = subagentDedupCheck('write_file', { path: 'src/a.ts', content: 'x' }, state, ws, new Set());
    expect(msg).toBeNull();
  });
});
