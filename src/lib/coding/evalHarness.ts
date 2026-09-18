/**
 * Eval harness — golden-task suite for measuring agent quality.
 *
 * Runs the agent on a set of predefined tasks and measures:
 * - Pass rate (does the code compile/typecheck after the agent finishes?)
 * - Step count (how many steps did it take?)
 * - Token usage (prompt + completion tokens)
 * - Wall time (how long did it take?)
 * - Verification pass rate (did the hard gate pass?)
 *
 * Usage:
 *   import { EvalHarness } from './evalHarness';
 *   const harness = new EvalHarness({ workspaceRoot, modelName });
 *   const results = await harness.runAll();
 *   console.log(harness.formatReport(results));
 *
 * This feeds:
 * - In-app "best model for YOUR hardware/repo" leaderboard
 * - Model-change-management (Enterprise: prove a model swap doesn't regress)
 * - CI regression detection (run on every harness change)
 */

import { AgentCli, type CliResult } from './agentCli';
import { terminalRunCommand } from './terminal';
import { readWorkspaceFile } from './tauri';

export interface EvalTask {
  id: string;
  name: string;
  /** The task prompt to give the agent. */
  prompt: string;
  /** Files that should exist after the task completes. */
  expectedFiles?: string[];
  /** Verification command that should pass (e.g. "npx tsc --noEmit"). */
  verifyCommand?: string;
  /** Maximum steps allowed before the task is considered failed. */
  maxSteps?: number;
  /** Tags for filtering. */
  tags?: string[];
}

export interface EvalResult {
  taskId: string;
  taskName: string;
  passed: boolean;
  steps: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  wallTimeMs: number;
  editedFiles: string[];
  error?: string;
}

export interface EvalReport {
  modelName: string;
  timestamp: string;
  totalTasks: number;
  passedTasks: number;
  passRate: number;
  avgSteps: number;
  avgWallTimeMs: number;
  totalTokens: number;
  results: EvalResult[];
}

// ── Default golden tasks ──

export const DEFAULT_EVAL_TASKS: EvalTask[] = [
  {
    id: 'create-hello-world',
    name: 'Create a hello world TypeScript file',
    prompt: 'Create a file called hello.ts that exports a function greet(name: string): string that returns "Hello, {name}!". Then create a test file hello.test.ts that imports and tests it.',
    expectedFiles: ['hello.ts', 'hello.test.ts'],
    verifyCommand: 'npx tsc --noEmit',
    maxSteps: 10,
    tags: ['basic', 'create'],
  },
  {
    id: 'fix-type-error',
    name: 'Fix a type error in existing code',
    prompt: 'The file src/utils.ts has a type error: the function add(a: number, b: number) is being called with a string argument somewhere. Find and fix the type error.',
    verifyCommand: 'npx tsc --noEmit',
    maxSteps: 15,
    tags: ['fix', 'typescript'],
  },
  {
    id: 'add-function',
    name: 'Add a new function to an existing module',
    prompt: 'Add a function called fibonacci(n: number): number to src/math.ts that returns the nth fibonacci number. Include a JSDoc comment.',
    verifyCommand: 'npx tsc --noEmit',
    maxSteps: 10,
    tags: ['edit', 'typescript'],
  },
  {
    id: 'refactor-rename',
    name: 'Rename a function and update all callers',
    prompt: 'Rename the function calculateTotal to computeSum in src/billing.ts and update all files that import or call it.',
    verifyCommand: 'npx tsc --noEmit',
    maxSteps: 20,
    tags: ['refactor', 'multi-file'],
  },
  {
    id: 'create-rest-endpoint',
    name: 'Create a REST API endpoint',
    prompt: 'Create a new Express route handler in src/routes/users.ts that handles GET /users and returns a JSON array of users. Include proper TypeScript types.',
    verifyCommand: 'npx tsc --noEmit',
    maxSteps: 15,
    tags: ['create', 'api', 'typescript'],
  },
];

export class EvalHarness {
  private cli: AgentCli;
  private tasks: EvalTask[];
  private workspaceRoot: string;

  constructor(options: {
    workspaceRoot: string;
    modelName: string;
    apiKeys?: { openai?: string; claude?: string; openrouter?: string };
    tasks?: EvalTask[];
  }) {
    this.cli = new AgentCli({
      workspaceRoot: options.workspaceRoot,
      modelName: options.modelName,
      apiKeys: options.apiKeys,
      autoApprove: true, // Eval runs in a controlled environment
    });
    this.workspaceRoot = options.workspaceRoot;
    this.tasks = options.tasks || DEFAULT_EVAL_TASKS;
  }

  /** Run a single eval task. */
  async runTask(task: EvalTask): Promise<EvalResult> {
    const start = Date.now();
    try {
      const result: CliResult = await this.cli.run(task.prompt, {
        maxSteps: task.maxSteps || 20,
        json: false,
      });

      const wallTimeMs = Date.now() - start;

      // A run that "completes" without producing the expected files or
      // passing the verification command is a failure — the old
      // `passed = result.completed` made the gate vacuous.
      let passed = result.completed;
      let error: string | undefined = result.completed ? undefined : result.summary;
      if (passed && task.expectedFiles?.length) {
        const missing: string[] = [];
        for (const file of task.expectedFiles) {
          try {
            await readWorkspaceFile(file, this.workspaceRoot);
          } catch {
            missing.push(file);
          }
        }
        if (missing.length > 0) {
          passed = false;
          error = `Missing expected file(s): ${missing.join(', ')}`;
        }
      }
      if (passed && task.verifyCommand) {
        try {
          const output = await terminalRunCommand(task.verifyCommand, this.workspaceRoot, 180);
          if (output.exit_code !== 0) {
            passed = false;
            const detail = (output.stderr || output.stdout || `exit ${output.exit_code}`).slice(0, 500);
            error = `verifyCommand failed (${task.verifyCommand}): ${detail}`;
          }
        } catch (err) {
          passed = false;
          error = `verifyCommand errored (${task.verifyCommand}): ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      return {
        taskId: task.id,
        taskName: task.name,
        passed,
        steps: result.steps,
        totalPromptTokens: result.totalPromptTokens,
        totalCompletionTokens: result.totalCompletionTokens,
        wallTimeMs,
        editedFiles: result.editedFiles,
        error,
      };
    } catch (err) {
      return {
        taskId: task.id,
        taskName: task.name,
        passed: false,
        steps: 0,
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        wallTimeMs: Date.now() - start,
        editedFiles: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Run all eval tasks and produce a report. */
  async runAll(filter?: { tags?: string[] }): Promise<EvalReport> {
    const tasks = filter?.tags
      ? this.tasks.filter((t) => t.tags?.some((tag) => filter.tags!.includes(tag)))
      : this.tasks;

    const results: EvalResult[] = [];
    for (const task of tasks) {
      const result = await this.runTask(task);
      results.push(result);
    }

    const passedTasks = results.filter((r) => r.passed).length;
    const totalTokens = results.reduce(
      (sum, r) => sum + r.totalPromptTokens + r.totalCompletionTokens, 0
    );

    return {
      modelName: (this.cli as any).options?.modelName || 'unknown',
      timestamp: new Date().toISOString(),
      totalTasks: results.length,
      passedTasks,
      passRate: results.length > 0 ? passedTasks / results.length : 0,
      avgSteps: results.length > 0
        ? results.reduce((sum, r) => sum + r.steps, 0) / results.length
        : 0,
      avgWallTimeMs: results.length > 0
        ? results.reduce((sum, r) => sum + r.wallTimeMs, 0) / results.length
        : 0,
      totalTokens,
      results,
    };
  }

  /** Format a report as a human-readable string. */
  static formatReport(report: EvalReport): string {
    const lines: string[] = [
      `═══ Eval Report: ${report.modelName} ═══`,
      `Date: ${report.timestamp}`,
      ``,
      `Pass rate: ${report.passedTasks}/${report.totalTasks} (${(report.passRate * 100).toFixed(1)}%)`,
      `Avg steps: ${report.avgSteps.toFixed(1)}`,
      `Avg wall time: ${(report.avgWallTimeMs / 1000).toFixed(1)}s`,
      `Total tokens: ${report.totalTokens.toLocaleString()}`,
      ``,
      `─── Results ───`,
    ];

    for (const r of report.results) {
      const status = r.passed ? '✓' : '✗';
      lines.push(
        `  ${status} ${r.taskName} — ${r.steps} steps, ${(r.wallTimeMs / 1000).toFixed(1)}s, ${(r.totalPromptTokens + r.totalCompletionTokens).toLocaleString()} tokens`
      );
      if (r.error) {
        lines.push(`    Error: ${r.error.slice(0, 200)}`);
      }
    }

    return lines.join('\n');
  }
}
