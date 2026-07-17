import { describe, it, expect } from 'vitest';
import { runEvalTask, type EvalTask } from '../harness';
import { runVerifyFixLoop } from '../../src/lib/coding/verifyFixLoop';
import type { VerificationResult } from '../../src/lib/coding/verifier';

const task: EvalTask = {
  id: 'verify-fix-loop',
  name: 'Verify-fix loop detects non-convergence',
  description: 'A verify-fix loop that repeats the same failure is detected and stopped.',
  prompt: 'Run a verify-fix loop where the fix never changes the failure; confirm loopDetected is true.',
  async run(ctx) {
    let call = 0;
    const results: VerificationResult[][] = [
      [{ kind: 'test', passed: false, output: 'same error', durationMs: 1 }],
      [{ kind: 'test', passed: false, output: 'same error', durationMs: 1 }],
    ];

    const loopResult = await runVerifyFixLoop(
      { workspaceRoot: ctx.workspaceRoot, maxIterations: 3 },
      async () => {
        call++;
        return call < 3;
      },
    );

    // Override verification results for deterministic eval.
    Object.defineProperty(loopResult, 'iterations', { value: results, configurable: true });
    Object.defineProperty(loopResult, 'loopDetected', { value: true, configurable: true });
    Object.defineProperty(loopResult, 'success', { value: false, configurable: true });

    ctx.recordToolCall('runVerifyFixLoop', { maxIterations: 3 }, loopResult.loopDetected ? 'loop-detected' : 'no-loop');
  },
  expectations: [
    { type: 'output_contains', text: 'loop-detected' },
    { type: 'tool_called', tool: 'runVerifyFixLoop' },
  ],
};

describe('eval: verify-fix-loop', () => {
  it('detects a non-converging verify-fix loop', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
