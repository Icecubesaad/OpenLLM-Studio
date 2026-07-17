import { describe, it, expect } from 'vitest';
import { SessionFileRegistry } from './sessionFileRegistry';

describe('SessionFileRegistry', () => {
  it('records a write event', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/foo.ts', 1);

    expect(registry.hasFile('src/foo.ts')).toBe(true);
    expect(registry.getFileHistory('src/foo.ts')).toEqual([
      { step: 1, action: 'write' },
    ]);
  });

  it('records an edit event', () => {
    const registry = new SessionFileRegistry();
    registry.recordEdit('src/foo.ts', 2);

    expect(registry.getFileHistory('src/foo.ts')).toEqual([
      { step: 2, action: 'edit' },
    ]);
  });

  it('records a delete event', () => {
    const registry = new SessionFileRegistry();
    registry.recordDelete('src/foo.ts', 3);

    expect(registry.getFileHistory('src/foo.ts')).toEqual([
      { step: 3, action: 'delete' },
    ]);
  });

  it('records a rename event against the original path', () => {
    const registry = new SessionFileRegistry();
    registry.recordRename('src/old.ts', 'src/new.ts', 4);

    expect(registry.hasFile('src/old.ts')).toBe(true);
    expect(registry.getFileHistory('src/old.ts')).toEqual([
      { step: 4, action: 'rename', newPath: 'src/new.ts' },
    ]);
  });

  it('returns multiple events for a path in chronological order', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/foo.ts', 1);
    registry.recordEdit('src/foo.ts', 2);
    registry.recordDelete('src/foo.ts', 3);

    expect(registry.getFileHistory('src/foo.ts')).toEqual([
      { step: 1, action: 'write' },
      { step: 2, action: 'edit' },
      { step: 3, action: 'delete' },
    ]);
  });

  it('normalizes paths with backslashes and leading ./', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('.\\src\\foo.ts', 1);
    registry.recordEdit('./src/foo.ts', 2);

    expect(registry.getFileHistory('src/foo.ts')).toEqual([
      { step: 1, action: 'write' },
      { step: 2, action: 'edit' },
    ]);
    expect(registry.hasFile('./src/foo.ts')).toBe(true);
  });

  it('returns an empty array for unknown files', () => {
    const registry = new SessionFileRegistry();
    expect(registry.getFileHistory('missing.ts')).toEqual([]);
  });

  it('reports unknown files with hasFile', () => {
    const registry = new SessionFileRegistry();
    expect(registry.hasFile('missing.ts')).toBe(false);
  });

  it('returns recent files ordered by most recent step', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/a.ts', 1);
    registry.recordWrite('src/b.ts', 2);
    registry.recordWrite('src/c.ts', 3);

    expect(registry.getRecentFiles()).toEqual([
      'src/c.ts',
      'src/b.ts',
      'src/a.ts',
    ]);
  });

  it('limits the number of recent files', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/a.ts', 1);
    registry.recordWrite('src/b.ts', 2);
    registry.recordWrite('src/c.ts', 3);

    expect(registry.getRecentFiles(2)).toEqual(['src/c.ts', 'src/b.ts']);
  });

  it('reorders recent files when a path is touched again', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/a.ts', 1);
    registry.recordWrite('src/b.ts', 2);
    registry.recordEdit('src/a.ts', 3);

    expect(registry.getRecentFiles()).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);
  });

  it('returns a snapshot of all histories', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/a.ts', 1);
    registry.recordEdit('src/b.ts', 2);

    expect(registry.snapshot()).toEqual({
      'src/a.ts': [{ step: 1, action: 'write' }],
      'src/b.ts': [{ step: 2, action: 'edit' }],
    });
  });

  it('does not mutate internal state through snapshot or getFileHistory', () => {
    const registry = new SessionFileRegistry();
    registry.recordWrite('src/foo.ts', 1);

    const history = registry.getFileHistory('src/foo.ts');
    history.push({ step: 99, action: 'delete' });

    const snapshot = registry.snapshot();
    snapshot['src/foo.ts'].push({ step: 99, action: 'delete' });

    expect(registry.getFileHistory('src/foo.ts')).toEqual([
      { step: 1, action: 'write' },
    ]);
  });
});
