/**
 * Verify-fix loop — automatically verify edits and ask the agent to fix failures.
 *
 * Runs a verification suite after each batch of edits. If any gate fails, the
 * loop sends a compact failure summary back to the agent and lets it generate
 * a follow-up tool batch. The loop stops when all gates pass, max iterations
 * are reached, or the same failure repeats twice (possible loop).
 */

import { runVerificationSuite, type VerificationResult } from './verifier';

export interface VerifyFixLoopOptions {
  workspaceRoot: string;
  maxIterations?: number;
  testFilter?: string;
  testTimeoutSecs?: number;
  customCommand?: string;
}

export interface VerifyFixLoopIteration {
  iteration: number;
  results: VerificationResult[];
}

export interface VerifyFixLoopResult {
  success: boolean;
  iterations: VerifyFixLoopIteration[];
  finalSummary: string;
  loopDetected: boolean;
}

/**
 * Run the verify-fix loop. Returns a summary of all iterations.
 *
 * The `fix` callback is invoked when verification fails. It should attempt to
 * repair the codebase and return true if it made changes.
 */
export async function runVerifyFixLoop(
  options: VerifyFixLoopOptions,
  fix: (summary: string) => Promise<boolean>,
): Promise<VerifyFixLoopResult> {
  const maxIterations = options.maxIterations ?? 3;
  const iterations: VerifyFixLoopIteration[] = [];
  const previousFailures: string[] = [];

  for (let i = 0; i < maxIterations; i++) {
    const results = await runVerificationSuite({
      workspaceRoot: options.workspaceRoot,
      testFilter: options.testFilter,
      testTimeoutSecs: options.testTimeoutSecs,
      customCommand: options.customCommand,
    });

    iterations.push({ iteration: i + 1, results });

    const failures = results.filter((r) => !r.passed);
    if (failures.length === 0) {
      return {
        success: true,
        iterations,
        finalSummary: `All verification gates passed after ${i + 1} iteration(s).`,
        loopDetected: false,
      };
    }

    const summary = failures.map((f) => `- ${f.kind}: ${f.output.slice(0, 400)}`).join('\n');

    // Loop detection: identical failure summary twice in a row.
    if (previousFailures.includes(summary)) {
      return {
        success: false,
        iterations,
        finalSummary: `Verify-fix loop detected (same failure twice). Last failure summary:\n${summary}`,
        loopDetected: true,
      };
    }
    previousFailures.push(summary);

    const madeChanges = await fix(summary);
    if (!madeChanges) {
      return {
        success: false,
        iterations,
        finalSummary: `Fix agent reported no changes. Failure summary:\n${summary}`,
        loopDetected: false,
      };
    }
  }

  return {
    success: false,
    iterations,
    finalSummary: `Verify-fix loop reached max iterations (${maxIterations}).`,
    loopDetected: false,
  };
}
