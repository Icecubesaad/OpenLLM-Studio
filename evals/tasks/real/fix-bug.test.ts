/**
 * Real-LLM eval task: fix a cross-file math bug.
 *
 * This file defines an `EvalTask` that a later harness will run against a
 * real LLM. The `run` function is currently a placeholder; the harness will
 * inject the agent invocation. The sanity test below verifies the workspace
 * setup works and the expectations are checkable.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import {
  runEvalTask,
  writeFixture,
  createTempWorkspace,
  cleanupWorkspace,
  type EvalTask,
} from '../../harness';

const utilsTs = `export function add(a: number, b: number): number {
  return a + b;
}
`;

// Buggy calc.ts: subtracts instead of adding, so calc(2, 3) returns -1.
const calcTs = `import { add } from './utils';

export function calc(a: number, b: number): number {
  return add(a, -b);
}
`;

export const fixBugTask: EvalTask = {
  id: 'real-fix-cross-file-bug',
  name: 'Fix cross-file bug in calc',
  description:
    'The agent fixes a bug in src/calc.ts that incorrectly uses the add() utility imported from src/utils.ts.',
  prompt: 'Fix the bug so calc(2, 3) returns 5.',
  setup: (workspaceRoot) => {
    writeFixture(workspaceRoot, 'src/utils.ts', utilsTs);
    writeFixture(workspaceRoot, 'src/calc.ts', calcTs);
  },
  async run() {
    // Real-LLM eval: the harness will invoke the agent here.
    // This is intentionally a no-op while the task definition is being
    // validated.
  },
  expectations: [
    {
      type: 'file_contains',
      path: 'src/calc.ts',
      content: 'add(a, b)',
    },
    {
      type: 'file_contains',
      path: 'src/utils.ts',
      content: 'return a + b;',
    },
    {
      type: 'file_contains',
      path: 'src/calc.ts',
      content: 'import { add } from',
    },
  ],
};

describe('real eval: fix-bug', () => {
  it('sets up the cross-file buggy workspace', () => {
    const workspaceRoot = createTempWorkspace();
    try {
      fixBugTask.setup?.(workspaceRoot);

      expect(existsSync(path.join(workspaceRoot, 'src/utils.ts'))).toBe(true);
      expect(existsSync(path.join(workspaceRoot, 'src/calc.ts'))).toBe(true);

      const calc = readFileSync(path.join(workspaceRoot, 'src/calc.ts'), 'utf-8');
      expect(calc).toContain('add(a, -b)');
    } finally {
      cleanupWorkspace(workspaceRoot);
    }
  });

  it('checks all expectations against the workspace', async () => {
    const result = await runEvalTask(fixBugTask);

    expect(result.taskId).toBe(fixBugTask.id);
    expect(result.expectationResults).toHaveLength(
      fixBugTask.expectations.length,
    );

    // The no-op run leaves the bug in place, so the calc.ts expectation
    // should fail. utils.ts is already correct, so that expectation passes.
    const calcFixed = result.expectationResults.find(
      (e) =>
        e.expectation.type === 'file_contains' &&
        e.expectation.path === 'src/calc.ts' &&
        e.expectation.content === 'add(a, b)',
    );
    expect(calcFixed).toBeDefined();
    expect(calcFixed!.passed).toBe(false);

    const utilsCorrect = result.expectationResults.find(
      (e) =>
        e.expectation.type === 'file_contains' &&
        e.expectation.path === 'src/utils.ts',
    );
    expect(utilsCorrect).toBeDefined();
    expect(utilsCorrect!.passed).toBe(true);
  });
});
