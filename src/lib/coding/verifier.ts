/**
 * Verifier — deterministic verification gates for the verify-fix loop.
 *
 * Runs TypeScript type-checking, linting, and the test suite, returning a
 * structured pass/fail summary that the agent can act on.
 */

import { runLinter, runTests } from './tauri';
import { terminalRunCommand } from './terminal';

export type VerificationKind = 'typecheck' | 'lint' | 'test' | 'custom';

export interface VerificationResult {
  kind: VerificationKind;
  passed: boolean;
  output: string;
  durationMs: number;
}

export interface VerifierOptions {
  workspaceRoot: string;
  testFilter?: string;
  testTimeoutSecs?: number;
  customCommand?: string;
}

/**
 * Run the TypeScript type checker.
 */
export async function verifyTypecheck(workspaceRoot: string): Promise<VerificationResult> {
  const start = Date.now();
  const command = 'node ./node_modules/typescript/bin/tsc --noEmit';
  try {
    const result = await terminalRunCommand(command, workspaceRoot, 180);
    const output = (result.stdout || '') + (result.stderr ? `\n${result.stderr}` : '');
    const passed = result.exit_code === 0;
    return {
      kind: 'typecheck',
      passed,
      output: passed ? 'TypeScript type check passed.' : output || 'TypeScript type check failed.',
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      kind: 'typecheck',
      passed: false,
      output: `TypeScript verification error: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - start,
    };
  }
}

/**
 * Run the project linter.
 */
export async function verifyLint(
  workspaceRoot: string,
  path?: string,
): Promise<VerificationResult> {
  const start = Date.now();
  try {
    const issues = await runLinter(path || workspaceRoot, workspaceRoot);
    const passed = issues.length === 0;
    return {
      kind: 'lint',
      passed,
      output: passed
        ? 'Linter passed with no issues.'
        : issues.map((i) => `${i.path}${i.line !== null ? `:${i.line}` : ''}: ${i.message} (${i.severity})`).join('\n'),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      kind: 'lint',
      passed: false,
      output: `Lint verification error: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - start,
    };
  }
}

/**
 * Run the project test suite.
 */
export async function verifyTests(
  workspaceRoot: string,
  options?: { filter?: string; timeoutSecs?: number },
): Promise<VerificationResult> {
  const start = Date.now();
  try {
    const result = await runTests(workspaceRoot, options?.timeoutSecs ?? 120);
    const output = [
      `Test framework: ${result.detected_framework || 'unknown'}`,
      `Command: ${result.command}`,
      `Exit code: ${result.exit_code}`,
      result.stdout || '',
      result.stderr ? `\n${result.stderr}` : '',
      result.timed_out ? '\n[Timed out]' : '',
    ].join('\n');
    return {
      kind: 'test',
      passed: result.exit_code === 0,
      output,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      kind: 'test',
      passed: false,
      output: `Test verification error: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - start,
    };
  }
}

/**
 * Run a custom verification command.
 */
export async function verifyCustom(
  workspaceRoot: string,
  command: string,
): Promise<VerificationResult> {
  const start = Date.now();
  try {
    const result = await terminalRunCommand(command, workspaceRoot, 180);
    const output = (result.stdout || '') + (result.stderr ? `\n${result.stderr}` : '');
    const passed = result.exit_code === 0;
    return {
      kind: 'custom',
      passed,
      output: passed ? `Custom verification passed: ${command}` : output,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      kind: 'custom',
      passed: false,
      output: `Custom verification error: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - start,
    };
  }
}

/**
 * Run a default verification suite: typecheck, lint, and tests.
 */
export async function runVerificationSuite(
  options: VerifierOptions,
): Promise<VerificationResult[]> {
  const results: VerificationResult[] = [];
  results.push(await verifyTypecheck(options.workspaceRoot));
  results.push(await verifyLint(options.workspaceRoot));
  results.push(
    await verifyTests(options.workspaceRoot, {
      filter: options.testFilter,
      timeoutSecs: options.testTimeoutSecs,
    })
  );
  if (options.customCommand) {
    results.push(await verifyCustom(options.workspaceRoot, options.customCommand));
  }
  return results;
}

/**
 * Format a verification result for inclusion in the agent prompt.
 */
export function formatVerificationResult(result: VerificationResult): string {
  const status = result.passed ? 'PASS' : 'FAIL';
  return `[${status}] ${result.kind} (${result.durationMs}ms)\n${result.output}`;
}
