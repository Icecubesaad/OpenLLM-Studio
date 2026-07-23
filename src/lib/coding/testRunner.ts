import * as codingTauri from './tauri';
import { terminalRunCommand } from './terminal';

export type TestFramework = 'vitest' | 'jest' | 'mocha' | 'playwright' | 'cargo' | 'pytest' | 'unknown';

export interface TestRunResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  summary: string;
  passed: number;
  failed: number;
  skipped: number;
  framework: TestFramework;
}

interface PackageJson {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
  workspaces?: string[] | { packages?: string[] };
}

function joinPath(...parts: string[]): string {
  return parts.map((p) => p.replace(/[\\/]+$/, '')).join('/').replace(/\\/g, '/');
}

async function fileExists(workspaceRoot: string, path: string): Promise<boolean> {
  try {
    await codingTauri.readWorkspaceFile(joinPath(workspaceRoot, path), workspaceRoot);
    return true;
  } catch {
    return false;
  }
}

async function readPackageJson(workspaceRoot: string): Promise<PackageJson | null> {
  try {
    const raw = await codingTauri.readWorkspaceFile(joinPath(workspaceRoot, 'package.json'), workspaceRoot);
    return JSON.parse(raw) as PackageJson;
  } catch {
    return null;
  }
}

function hasScriptUsing(scripts: Record<string, string> | undefined, framework: string): boolean {
  if (!scripts) return false;
  return Object.values(scripts).some((cmd) => cmd.toLowerCase().includes(framework.toLowerCase()));
}

function hasDependency(deps: Record<string, string> | undefined, name: string): boolean {
  if (!deps) return false;
  return Object.prototype.hasOwnProperty.call(deps, name);
}

export async function detectTestFramework(workspaceRoot: string): Promise<{ framework: TestFramework; subdir: string }> {
  // Check root package.json first.
  const rootPkg = await readPackageJson(workspaceRoot);
  if (rootPkg) {
    const framework = detectFrameworkFromPackageJson(rootPkg);
    if (framework) return { framework, subdir: '' };
  }

  // Monorepo: check workspace subdirectories for test frameworks.
  // Look for common workspace patterns: server/, client/, packages/*, apps/*
  const workspaceCandidates = [
    'server', 'client', 'backend', 'frontend',
  ];
  // Also check npm/yarn/pnpm workspaces field if present.
  if (rootPkg?.workspaces) {
    const globs = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : rootPkg.workspaces.packages || [];
    for (const g of globs) {
      // Handle simple patterns like "packages/*" or "apps/*"
      const dir = g.replace(/\/\*$/, '');
      if (dir && !dir.includes('*')) workspaceCandidates.push(dir);
    }
  }

  for (const subdir of workspaceCandidates) {
    const pkg = await readPackageJson(joinPath(workspaceRoot, subdir));
    if (pkg) {
      const framework = detectFrameworkFromPackageJson(pkg);
      if (framework) return { framework, subdir };
    }
  }

  // Check for config files at root level.
  const vitestConfigs = ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mjs', 'vitest.config.cjs'];
  for (const cfg of vitestConfigs) {
    if (await fileExists(workspaceRoot, cfg)) return { framework: 'vitest', subdir: '' };
  }

  const jestConfigs = ['jest.config.js', 'jest.config.ts', 'jest.config.json', 'jest.config.mjs', 'jest.config.cjs'];
  for (const cfg of jestConfigs) {
    if (await fileExists(workspaceRoot, cfg)) return { framework: 'jest', subdir: '' };
  }

  if (await fileExists(workspaceRoot, 'Cargo.toml')) return { framework: 'cargo', subdir: '' };
  if (await fileExists(workspaceRoot, 'pyproject.toml')) return { framework: 'pytest', subdir: '' };
  if (await fileExists(workspaceRoot, 'setup.py')) return { framework: 'pytest', subdir: '' };
  if (await fileExists(workspaceRoot, 'requirements.txt')) return { framework: 'pytest', subdir: '' };

  return { framework: 'unknown', subdir: '' };
}

function detectFrameworkFromPackageJson(pkg: PackageJson): TestFramework | null {
  const scripts = pkg.scripts ?? {};
  const devDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (hasScriptUsing(scripts, 'vitest') || hasDependency(devDeps, 'vitest')) return 'vitest';
  if (hasScriptUsing(scripts, 'jest') || hasDependency(devDeps, 'jest')) return 'jest';
  if (hasScriptUsing(scripts, 'mocha') || hasDependency(devDeps, 'mocha')) return 'mocha';
  if (hasScriptUsing(scripts, 'playwright') || hasDependency(devDeps, '@playwright/test') || hasDependency(devDeps, 'playwright')) return 'playwright';
  if (hasScriptUsing(scripts, 'pytest') || hasScriptUsing(scripts, 'py.test')) return 'pytest';
  return null;
}

export async function buildTestCommand(framework: TestFramework, filter?: string, subdir?: string): Promise<string> {
  const suffix = filter ? ` ${filter}` : '';
  const cdPrefix = subdir ? `cd ${subdir} && ` : '';
  switch (framework) {
    case 'vitest':
      return `${cdPrefix}npx vitest run${suffix}`;
    case 'jest':
      return `${cdPrefix}npx jest${suffix}`;
    case 'mocha':
      return `${cdPrefix}npx mocha${suffix}`;
    case 'playwright':
      return `${cdPrefix}npx playwright test${suffix}`;
    case 'cargo':
      return filter ? `${cdPrefix}cargo test ${filter}` : `${cdPrefix}cargo test`;
    case 'pytest':
      return `${cdPrefix}python -m pytest${suffix}`;
    case 'unknown':
    default:
      return `${cdPrefix}npm test${suffix}`;
  }
}

export function parseTestSummary(
  stdout: string,
  framework: TestFramework
): { passed: number; failed: number; skipped: number; summary: string } {
  const output = stdout;

  if (framework === 'vitest') {
    const testsMatch = output.match(/Tests\s+(\d+)\s+passed(?:\s*,\s*(\d+)\s+failed)?(?:\s*,\s*(\d+)\s+skipped)?/i);
    if (testsMatch) {
      const passed = parseInt(testsMatch[1] || '0', 10);
      const failed = parseInt(testsMatch[2] || '0', 10);
      const skipped = parseInt(testsMatch[3] || '0', 10);
      return { passed, failed, skipped, summary: `passed ${passed}, failed ${failed}, skipped ${skipped}` };
    }
    const fileMatch = output.match(/Test Files\s+(\d+)\s+passed/i);
    const filePassed = fileMatch ? parseInt(fileMatch[1], 10) : 0;
    return { passed: filePassed, failed: 0, skipped: 0, summary: `Test files passed: ${filePassed}` };
  }

  if (framework === 'jest') {
    const match = output.match(/Tests:\s*(\d+)\s+passed(?:,\s*(\d+)\s+failed)?(?:,\s*(\d+)\s+skipped)?/i);
    if (match) {
      const passed = parseInt(match[1] || '0', 10);
      const failed = parseInt(match[2] || '0', 10);
      const skipped = parseInt(match[3] || '0', 10);
      return { passed, failed, skipped, summary: `passed ${passed}, failed ${failed}, skipped ${skipped}` };
    }
  }

  const firstLines = output.trim().split('\n').slice(0, 10).join('\n').trim();
  return { passed: 0, failed: 0, skipped: 0, summary: firstLines.slice(0, 500) };
}

async function runWithNodeSpawn(
  command: string,
  cwd: string,
  timeoutSecs?: number
): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }> {
  const { spawn } = await import('child_process');

  return new Promise((resolve) => {
    const proc = spawn(command, [], { cwd, shell: true });
    let stdout = '';
    let stderr = '';
    let killed = false;

    const timer = timeoutSecs ? setTimeout(() => {
      killed = true;
      proc.kill('SIGTERM');
      setTimeout(() => proc.kill('SIGKILL'), 5000);
    }, timeoutSecs * 1000) : null;

    proc.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString('utf-8');
    });

    proc.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString('utf-8');
    });

    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? (killed ? 124 : 1), timedOut: killed });
    });

    proc.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ stdout, stderr: `${stderr}\n${err.message}`, exitCode: 1, timedOut: false });
    });
  });
}

export async function runTests(
  workspaceRoot: string,
  options?: { filter?: string; timeoutSecs?: number }
): Promise<TestRunResult> {
  const { framework, subdir } = await detectTestFramework(workspaceRoot);
  const command = await buildTestCommand(framework, options?.filter, subdir);
  const timeoutSecs = options?.timeoutSecs ?? 120;

  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  let timedOut = false;

  try {
    const output = await terminalRunCommand(command, workspaceRoot, timeoutSecs);
    stdout = output.stdout;
    stderr = output.stderr;
    exitCode = output.exit_code;
    timedOut = output.timed_out;
  } catch (err) {
    const fallback = await runWithNodeSpawn(command, workspaceRoot, timeoutSecs);
    stdout = fallback.stdout;
    stderr = fallback.stderr;
    exitCode = fallback.exitCode;
    timedOut = fallback.timedOut;
  }

  const parsed = parseTestSummary(stdout, framework);
  const summary = timedOut
    ? `Timed out after ${timeoutSecs}s; ${parsed.summary}`
    : parsed.summary;

  return {
    command,
    exitCode,
    stdout,
    stderr,
    summary,
    passed: parsed.passed,
    failed: parsed.failed,
    skipped: parsed.skipped,
    framework,
  };
}
