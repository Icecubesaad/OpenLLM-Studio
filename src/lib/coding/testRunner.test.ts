import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import {
  detectTestFramework,
  buildTestCommand,
  parseTestSummary,
  runTests,
  type TestFramework,
} from './testRunner';
import { readWorkspaceFile } from './tauri';
import { terminalRunCommand } from './terminal';

vi.mock('./tauri', () => ({
  readWorkspaceFile: vi.fn(),
}));

vi.mock('./terminal', () => ({
  terminalRunCommand: vi.fn(),
}));

vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

import { spawn } from 'child_process';

function mockPackageJson(pkg: Record<string, unknown>) {
  vi.mocked(readWorkspaceFile).mockImplementation(async (path: string) => {
    if (path.endsWith('package.json')) {
      return JSON.stringify(pkg);
    }
    throw new Error('ENOENT');
  });
}

function mockFileMap(files: Record<string, string>) {
  vi.mocked(readWorkspaceFile).mockImplementation(async (path: string) => {
    const key = Object.keys(files).find((k) => path.endsWith(k));
    if (key) return files[key];
    throw new Error('ENOENT');
  });
}

describe('detectTestFramework', () => {
  beforeEach(() => {
    vi.mocked(readWorkspaceFile).mockReset();
  });

  it('detects vitest from devDependencies', async () => {
    mockPackageJson({ devDependencies: { vitest: '^1.0.0' } });
    expect((await detectTestFramework('/repo')).framework).toBe('vitest');
  });

  it('detects jest from a test script', async () => {
    mockPackageJson({ scripts: { test: 'jest --coverage' } });
    expect((await detectTestFramework('/repo')).framework).toBe('jest');
  });

  it('detects mocha from dependency', async () => {
    mockPackageJson({ devDependencies: { mocha: '^10.0.0' } });
    expect((await detectTestFramework('/repo')).framework).toBe('mocha');
  });

  it('detects playwright from dependency', async () => {
    mockPackageJson({ devDependencies: { '@playwright/test': '^1.0.0' } });
    expect((await detectTestFramework('/repo')).framework).toBe('playwright');
  });

  it('detects pytest from pyproject.toml when no package.json', async () => {
    vi.mocked(readWorkspaceFile).mockImplementation(async (path: string) => {
      if (path.endsWith('package.json')) throw new Error('ENOENT');
      if (path.endsWith('pyproject.toml')) return '[tool.pytest.ini_options]';
      throw new Error('ENOENT');
    });
    expect((await detectTestFramework('/repo')).framework).toBe('pytest');
  });

  it('detects cargo from Cargo.toml', async () => {
    vi.mocked(readWorkspaceFile).mockImplementation(async (path: string) => {
      if (path.endsWith('package.json')) throw new Error('ENOENT');
      if (path.endsWith('Cargo.toml')) return '[package]';
      throw new Error('ENOENT');
    });
    expect((await detectTestFramework('/repo')).framework).toBe('cargo');
  });

  it('detects jest config file when package.json has no clues', async () => {
    mockFileMap({
      'package.json': '{}',
      'jest.config.js': 'module.exports = {};',
    });
    expect((await detectTestFramework('/repo')).framework).toBe('jest');
  });

  it('returns unknown when nothing matches', async () => {
    vi.mocked(readWorkspaceFile).mockRejectedValue(new Error('ENOENT'));
    expect((await detectTestFramework('/repo')).framework).toBe('unknown');
  });
});

describe('buildTestCommand', () => {
  it.each<[TestFramework, string | undefined, string]>([
    ['vitest', undefined, 'npx vitest run'],
    ['vitest', 'src/lib', 'npx vitest run src/lib'],
    ['jest', 'utils', 'npx jest utils'],
    ['mocha', 'test/*.js', 'npx mocha test/*.js'],
    ['playwright', 'e2e/login', 'npx playwright test e2e/login'],
    ['cargo', 'auth', 'cargo test auth'],
    ['cargo', undefined, 'cargo test'],
    ['pytest', 'tests/', 'python -m pytest tests/'],
    ['unknown', undefined, 'npm test'],
  ])('builds command for %s with filter %s', async (framework, filter, expected) => {
    expect(await buildTestCommand(framework, filter)).toBe(expected);
  });
});

describe('parseTestSummary', () => {
  it('parses vitest output', () => {
    const stdout = 'Test Files  3 passed (3)\nTests  12 passed (12)\nDuration 1.2s';
    expect(parseTestSummary(stdout, 'vitest')).toEqual({
      passed: 12,
      failed: 0,
      skipped: 0,
      summary: 'passed 12, failed 0, skipped 0',
    });
  });

  it('parses vitest output with skipped tests', () => {
    const stdout = 'Tests  10 passed, 2 skipped (12)';
    expect(parseTestSummary(stdout, 'vitest')).toEqual({
      passed: 10,
      failed: 0,
      skipped: 2,
      summary: 'passed 10, failed 0, skipped 2',
    });
  });

  it('parses jest output', () => {
    const stdout = 'Tests:       5 passed, 1 failed, 2 skipped, 8 total';
    expect(parseTestSummary(stdout, 'jest')).toEqual({
      passed: 5,
      failed: 1,
      skipped: 2,
      summary: 'passed 5, failed 1, skipped 2',
    });
  });

  it('falls back to trimmed output for unsupported frameworks', () => {
    const stdout = 'running 2 tests\ntest foo ... ok\ntest bar ... ok';
    expect(parseTestSummary(stdout, 'cargo')).toEqual({
      passed: 0,
      failed: 0,
      skipped: 0,
      summary: 'running 2 tests\ntest foo ... ok\ntest bar ... ok',
    });
  });
});

describe('runTests', () => {
  beforeEach(() => {
    vi.mocked(terminalRunCommand).mockReset();
    vi.mocked(spawn).mockReset();
  });

  it('runs detected command through terminalRunCommand', async () => {
    mockPackageJson({ devDependencies: { vitest: '^1.0.0' } });
    vi.mocked(terminalRunCommand).mockResolvedValue({
      run_id: '1',
      stdout: 'Tests  4 passed (4)',
      stderr: '',
      exit_code: 0,
      timed_out: false,
      elapsed_secs: 2,
      truncated: false,
    });

    const result = await runTests('/repo', { filter: 'src/lib/coding' });

    expect(result.framework).toBe('vitest');
    expect(result.command).toBe('npx vitest run src/lib/coding');
    expect(result.exitCode).toBe(0);
    expect(result.passed).toBe(4);
    expect(result.failed).toBe(0);
    expect(terminalRunCommand).toHaveBeenCalledWith('npx vitest run src/lib/coding', '/repo', 120);
  });

  it('falls back to child_process.spawn when terminalRunCommand fails', async () => {
    mockPackageJson({ devDependencies: { jest: '^29.0.0' } });
    vi.mocked(terminalRunCommand).mockRejectedValue(new Error('tauri unavailable'));

    const stdoutEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();
    const child = {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      kill: vi.fn(),
      on: vi.fn((event: string, handler: (code?: number) => void) => {
        if (event === 'close') {
          setTimeout(() => {
            stdoutEmitter.emit('data', Buffer.from('Tests: 3 passed, 1 failed, 0 skipped'));
            stderrEmitter.emit('data', Buffer.from('some warning'));
            handler(1);
          }, 5);
        }
      }),
    };
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const result = await runTests('/repo', { timeoutSecs: 30 });

    expect(result.framework).toBe('jest');
    expect(result.exitCode).toBe(1);
    expect(result.passed).toBe(3);
    expect(result.failed).toBe(1);
    expect(spawn).toHaveBeenCalledWith('npx jest', [], { cwd: '/repo', shell: true });
  });
});
