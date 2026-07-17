import { describe, expect, it } from 'vitest';
import { inferVerificationCommands, runVerificationGate, VERIFICATION_COMMANDS } from './verification';
import type { ProjectContext } from './projectDetector';

function ctx(partial: Partial<ProjectContext> = {}): ProjectContext {
  return {
    language: 'TypeScript',
    framework: null,
    entryPoint: null,
    packageManager: 'npm',
    buildCommand: null,
    testCommand: null,
    ...partial,
  };
}

describe('inferVerificationCommands', () => {
  it('maps .ts files to tsc --noEmit', () => {
    const result = inferVerificationCommands(['src/foo.ts', 'src/bar.ts'], ctx());
    expect(result.map((r) => r.command)).toEqual(['tsc --noEmit']);
  });

  it('maps .tsx files to tsc --noEmit', () => {
    const result = inferVerificationCommands(['src/foo.tsx'], ctx());
    expect(result.map((r) => r.command)).toEqual(['tsc --noEmit']);
  });

  it('maps .rs files to cargo check', () => {
    const result = inferVerificationCommands(['src/lib.rs'], ctx({ language: 'Rust' }));
    expect(result.map((r) => r.command)).toEqual(['cargo check']);
  });

  it('maps .py files to pytest', () => {
    const result = inferVerificationCommands(['src/lib.py'], ctx({ language: 'Python' }));
    expect(result.map((r) => r.command)).toEqual(['pytest']);
  });

  it('prefers project testCommand for .py when available', () => {
    const result = inferVerificationCommands(['src/lib.py'], ctx({ language: 'Python', testCommand: 'python -m pytest tests/' }));
    expect(result.map((r) => r.command)).toEqual(['python -m pytest tests/']);
  });

  it('maps .go files to go build', () => {
    const result = inferVerificationCommands(['main.go'], ctx({ language: 'Go' }));
    expect(result.map((r) => r.command)).toEqual(['go build']);
  });

  it('deduplicates commands across multiple extensions mapping to the same command', () => {
    const result = inferVerificationCommands(['src/a.ts', 'src/b.tsx'], ctx());
    expect(result.map((r) => r.command)).toEqual(['tsc --noEmit']);
  });

  it('returns multiple distinct commands for a mixed-language batch', () => {
    const result = inferVerificationCommands(
      ['src/a.ts', 'src/lib.rs', 'main.py'],
      ctx(),
    );
    expect(result.map((r) => r.command)).toEqual([
      'tsc --noEmit',
      'cargo check',
      'pytest',
    ]);
  });

  it('ignores files with unknown extensions', () => {
    const result = inferVerificationCommands(['README.md', 'src/foo.bin'], ctx());
    expect(result).toEqual([]);
  });

  it('ignores files without extensions', () => {
    const result = inferVerificationCommands(['Makefile', 'Dockerfile'], ctx());
    expect(result).toEqual([]);
  });
});

describe('VERIFICATION_COMMANDS', () => {
  it('exposes the expected cheapest commands', () => {
    expect(VERIFICATION_COMMANDS['.ts'](ctx())).toBe('tsc --noEmit');
    expect(VERIFICATION_COMMANDS['.rs'](ctx({ language: 'Rust' }))).toBe('cargo check');
    expect(VERIFICATION_COMMANDS['.py'](ctx({ language: 'Python' }))).toBe('pytest');
    expect(VERIFICATION_COMMANDS['.go'](ctx({ language: 'Go' }))).toBe('go build');
  });
});

describe('runVerificationGate command selection', () => {
  it('skips verification entirely when paths have no inferable commands (no default tsc)', async () => {
    const result = await runVerificationGate({
      workspaceRoot: process.cwd(),
      paths: ['README.md', 'docs/notes.txt'],
    });
    expect(result.passed).toBe(true);
    expect(result.results).toEqual([]);
    expect(result.summary).toMatch(/No verification commands applicable/i);
  });

  it('does not run anything when neither paths nor commands are provided', async () => {
    const result = await runVerificationGate({
      workspaceRoot: process.cwd(),
    });
    expect(result.passed).toBe(true);
    expect(result.results).toEqual([]);
  });
});
