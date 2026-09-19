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
import { cp, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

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

export interface EvalWorkspace {
  root: string;
  cleanup: () => Promise<void>;
}

const EVAL_COPY_EXCLUSIONS = new Set(['.git', '.openllm']);
const EVAL_VERIFY_TIMEOUT_SECS = 180;

function validateEvalFilePath(workspaceRoot: string, filePath: string): string {
  const candidate = filePath.trim();
  if (!candidate) throw new Error('expectedFiles contains an empty path');

  const normalized = candidate.replace(/\\/g, '/');
  if (
    isAbsolute(candidate) ||
    /^[A-Za-z]:\//u.test(normalized) ||
    normalized.startsWith('//')
  ) {
    throw new Error(`expected file path must be workspace-relative: ${filePath}`);
  }
  if (normalized.split('/').includes('..')) {
    throw new Error(`expected file path contains parent-directory traversal: ${filePath}`);
  }

  const root = resolve(workspaceRoot);
  const resolvedPath = resolve(root, normalized);
  const relativePath = relative(root, resolvedPath);
  if (
    !relativePath ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`expected file path is outside the eval workspace: ${filePath}`);
  }
  return relativePath.split(sep).join('/');
}

async function runScopedVerificationCommand(command: string, workspaceRoot: string) {
  const trimmed = command.trim();
  if (!trimmed) throw new Error('verifyCommand must be a non-empty command');
  const root = resolve(workspaceRoot);
  const info = await stat(root).catch(() => null);
  if (!info?.isDirectory()) {
    throw new Error(`eval workspace is not an existing directory: ${workspaceRoot}`);
  }

  // terminalRunCommand is the guarded terminal boundary: its native handler
  // validates cwd against the active workspace and applies the child sandbox.
  return terminalRunCommand(trimmed, root, EVAL_VERIFY_TIMEOUT_SECS);
}

function verificationDetail(output: { stdout?: string; stderr?: string }): string {
  const detail = [output.stderr, output.stdout]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
    .join('\n');
  return detail ? `: ${detail.slice(0, 500)}` : '';
}

/**
 * Create a clean filesystem workspace for one task. Eval tasks must never
 * share agent state, generated files, recovery snapshots, or tool output.
 * Secrets are excluded from the copy as evals do not need them.
 */
export async function createIsolatedEvalWorkspace(sourceRoot: string, taskId: string): Promise<EvalWorkspace> {
  const prefix = `openllm-eval-${taskId.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40)}-`;
  const root = await mkdtemp(join(tmpdir(), prefix));
  try {
    await cp(sourceRoot, root, {
      recursive: true,
      force: true,
      filter: (sourcePath) => {
        const relativePath = relative(sourceRoot, sourcePath);
        if (!relativePath) return true;
        const parts = relativePath.split(sep);
        if (parts.some((part) => EVAL_COPY_EXCLUSIONS.has(part))) return false;
        return !/^\.env(?:\.|$)/i.test(basename(sourcePath));
      },
    });
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  let cleaned = false;
  return {
    root,
    cleanup: async () => {
      if (cleaned) return;
      cleaned = true;
      await rm(root, { recursive: true, force: true });
    },
  };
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
  private tasks: EvalTask[];
  private workspaceRoot: string;
  private modelName: string;
  private apiKeys?: { openai?: string; claude?: string; openrouter?: string };

  constructor(options: {
    workspaceRoot: string;
    modelName: string;
    apiKeys?: { openai?: string; claude?: string; openrouter?: string };
    tasks?: EvalTask[];
  }) {
    this.workspaceRoot = options.workspaceRoot;
    this.modelName = options.modelName;
    this.apiKeys = options.apiKeys;
    this.tasks = options.tasks || DEFAULT_EVAL_TASKS;
  }

  /** Run a single eval task. */
  async runTask(task: EvalTask): Promise<EvalResult> {
    const start = Date.now();
    let isolatedWorkspace: EvalWorkspace | undefined;
    try {
      isolatedWorkspace = await createIsolatedEvalWorkspace(this.workspaceRoot, task.id);
      // Construct a fresh CLI per task. AgentRunner, recovery state, process
      // ownership, and tool output are all scoped to this clean root.
      const cli = new AgentCli({
        workspaceRoot: isolatedWorkspace.root,
        modelName: this.modelName,
        apiKeys: this.apiKeys,
        autoApprove: true, // Eval runs in a controlled environment
        sessionId: `eval-${task.id}-${Date.now().toString(36)}`,
      });
      const result: CliResult = await cli.run(task.prompt, {
        maxSteps: task.maxSteps || 20,
        json: false,
      });

      const wallTimeMs = Date.now() - start;

      // A run that "completes" without producing the expected files or
      // passing the verification command is a failure — the old
      // `passed = result.completed` made the gate vacuous.
      const errors: string[] = [];
      if (!result.completed) {
        errors.push(result.summary?.trim() || 'Agent did not complete the task.');
      }
      if (result.completed && task.expectedFiles?.length) {
        const missing: string[] = [];
        const invalid: string[] = [];
        for (const file of task.expectedFiles) {
          try {
            const safePath = validateEvalFilePath(isolatedWorkspace.root, file);
            await readWorkspaceFile(safePath, isolatedWorkspace.root);
          } catch (err) {
            if (err instanceof Error && err.message.startsWith('expected file path')) {
              invalid.push(err.message);
            } else {
              missing.push(file);
            }
          }
        }
        if (invalid.length > 0) {
          errors.push(`Invalid expected file path(s): ${invalid.join('; ')}`);
        }
        if (missing.length > 0) {
          errors.push(`Missing expected file(s): ${missing.join(', ')}`);
        }
      }
      if (result.completed && task.verifyCommand !== undefined) {
        try {
          const output = await runScopedVerificationCommand(task.verifyCommand, isolatedWorkspace.root);
          if (output.timed_out) {
            errors.push(
              `verifyCommand timed out after ${output.elapsed_secs}s ("${task.verifyCommand.trim()}")${verificationDetail(output)}`,
            );
          } else if (output.exit_code !== 0) {
            errors.push(
              `verifyCommand failed with exit code ${output.exit_code} ("${task.verifyCommand.trim()}")${verificationDetail(output)}`,
            );
          }
        } catch (err) {
          errors.push(
            `verifyCommand could not run ("${task.verifyCommand.trim()}"): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const passed = result.completed && errors.length === 0;
      const error = errors.length > 0 ? errors.join('\n') : undefined;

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
    } finally {
      if (isolatedWorkspace) await isolatedWorkspace.cleanup().catch(() => {});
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
      modelName: this.modelName || 'unknown',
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
