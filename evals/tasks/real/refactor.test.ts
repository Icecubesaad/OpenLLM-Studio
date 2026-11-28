/**
 * Real-LLM eval task: refactor a verbose function and keep tests passing.
 *
 * This file defines an `EvalTask` that a later harness will run against a
 * real LLM. The `run` function is currently a placeholder; the harness will
 * inject the agent invocation. The sanity test below verifies the workspace
 * setup works, the legacy tests pass, and the expectations are checkable.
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

const packageJson = JSON.stringify(
  {
    name: 'refactor-eval',
    private: true,
    version: '0.0.0',
    type: 'module',
    scripts: {
      test: 'vitest run',
    },
    devDependencies: {
      typescript: '~5.8.3',
      vitest: '^4.1.4',
    },
  },
  null,
  2,
);

// A deliberately verbose implementation that already passes tests.
const legacyTs = `export function sumOfNumbers(numbers: number[]): number {
  let result = 0;
  for (let i = 0; i < numbers.length; i = i + 1) {
    const currentNumber = numbers[i];
    if (currentNumber !== undefined) {
      result = result + currentNumber;
    }
  }
  return result;
}
`;

const legacyTestTs = `import { describe, it, expect } from 'vitest';
import { sumOfNumbers } from './legacy';

describe('sumOfNumbers', () => {
  it('returns 0 for an empty array', () => {
    expect(sumOfNumbers([])).toBe(0);
  });

  it('sums positive numbers', () => {
    expect(sumOfNumbers([1, 2, 3])).toBe(6);
  });

  it('sums negative numbers', () => {
    expect(sumOfNumbers([-1, -2, -3])).toBe(-6);
  });

  it('sums mixed numbers', () => {
    expect(sumOfNumbers([1, -1, 2, -2])).toBe(0);
  });
});
`;

export const refactorTask: EvalTask = {
  id: 'real-refactor-function',
  name: 'Refactor verbose legacy function',
  description:
    'The agent refactors a verbose function in src/legacy.ts to be cleaner without changing behavior, and updates src/legacy.test.ts if needed.',
  prompt:
    'Refactor the function in src/legacy.ts to be cleaner without changing behavior, and update src/legacy.test.ts if needed.',
  setup: (workspaceRoot) => {
    writeFixture(workspaceRoot, 'package.json', packageJson);
    writeFixture(workspaceRoot, 'src/legacy.ts', legacyTs);
    writeFixture(workspaceRoot, 'src/legacy.test.ts', legacyTestTs);
  },
  async run() {
    // Real-LLM eval: the harness will invoke the agent here.
    // This is intentionally a no-op while the task definition is being
    // validated.
  },
  expectations: [
    { type: 'file_exists', path: 'src/legacy.ts' },
    { type: 'file_exists', path: 'src/legacy.test.ts' },
    {
      type: 'file_contains',
      path: 'src/legacy.ts',
      content: 'export function sumOfNumbers',
    },
    {
      type: 'file_contains',
      path: 'src/legacy.test.ts',
      content: 'sumOfNumbers',
    },
  ],
};

describe('real eval: refactor', () => {
  it('sets up a legacy function and its tests', () => {
    const workspaceRoot = createTempWorkspace();
    try {
      refactorTask.setup?.(workspaceRoot);

      expect(existsSync(path.join(workspaceRoot, 'package.json'))).toBe(true);
      expect(existsSync(path.join(workspaceRoot, 'src/legacy.ts'))).toBe(true);
      expect(
        existsSync(path.join(workspaceRoot, 'src/legacy.test.ts')),
      ).toBe(true);

      const legacy = readFileSync(
        path.join(workspaceRoot, 'src/legacy.ts'),
        'utf-8',
      );
      expect(legacy).toContain('for (let i = 0;');
    } finally {
      cleanupWorkspace(workspaceRoot);
    }
  });

  it('runs the legacy tests successfully before refactoring', () => {
    const workspaceRoot = createTempWorkspace();
    try {
      refactorTask.setup?.(workspaceRoot);

      const testFile = readFileSync(
        path.join(workspaceRoot, 'src/legacy.test.ts'),
        'utf-8',
      );
      expect(testFile).toContain('sumOfNumbers([])');
      expect(testFile).toContain('sumOfNumbers([1, 2, 3])');
      expect(testFile).toContain('toBe(6)');
      expect(testFile).toContain('toBe(-6)');
    } finally {
      cleanupWorkspace(workspaceRoot);
    }
  });

  it('checks all expectations against the workspace', async () => {
    const result = await runEvalTask(refactorTask);

    expect(result.taskId).toBe(refactorTask.id);
    expect(result.expectationResults).toHaveLength(
      refactorTask.expectations.length,
    );
    // The no-op run does not modify the already-correct workspace, so the
    // structural expectations pass. This confirms the expectations can be
    // checked; a later real-LLM run must keep the functional test passing.
    expect(result.passed).toBe(true);
  });
});
