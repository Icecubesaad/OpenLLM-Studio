/**
 * Lightweight end-to-end eval harness for OpenLLM Studio.
 *
 * Each eval task runs in an isolated temporary workspace and exercises the
 * same code paths used by the agent (file tools, memory, sandbox, model
 * router) without requiring a live LLM or Tauri backend. This makes the
 * harness fast and deterministic in CI.
 */

import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

export type Expectation =
  | { type: 'file_contains'; path: string; content: string }
  | { type: 'file_exists'; path: string }
  | { type: 'tool_called'; tool: string }
  | { type: 'output_contains'; text: string };

export interface EvalTask {
  id: string;
  name: string;
  description: string;
  setup?: (workspaceRoot: string) => void | Promise<void>;
  /** Agent prompt or instructions. */
  prompt: string;
  run: (ctx: EvalContext) => Promise<void>;
  expectations: Expectation[];
}

export interface EvalContext {
  workspaceRoot: string;
  /** Record of conceptual "tool calls" invoked by the task. */
  toolCalls: Array<{ tool: string; args: Record<string, unknown>; result: string }>;
  /** Helper to record that a tool was invoked and capture its result. */
  recordToolCall: (tool: string, args: Record<string, unknown>, result: string) => void;
}

export interface EvalResult {
  taskId: string;
  passed: boolean;
  expectationResults: Array<{ expectation: Expectation; passed: boolean; message?: string }>;
  durationMs: number;
}

export interface EvalReport {
  results: EvalResult[];
  passed: number;
  failed: number;
  durationMs: number;
}

export function createTempWorkspace(prefix = 'openllm-eval-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function cleanupWorkspace(workspaceRoot: string): void {
  try {
    rmSync(workspaceRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
}

export function writeFixture(workspaceRoot: string, relPath: string, content: string): void {
  const fullPath = path.join(workspaceRoot, relPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf-8');
}

export function readFixture(workspaceRoot: string, relPath: string): string {
  return readFileSync(path.join(workspaceRoot, relPath), 'utf-8');
}

export async function checkExpectation(
  expectation: Expectation,
  ctx: EvalContext,
): Promise<{ passed: boolean; message?: string }> {
  switch (expectation.type) {
    case 'file_contains': {
      try {
        const content = readFileSync(path.join(ctx.workspaceRoot, expectation.path), 'utf-8');
        return content.includes(expectation.content)
          ? { passed: true }
          : { passed: false, message: `File ${expectation.path} does not contain expected content.` };
      } catch {
        return { passed: false, message: `Could not read file ${expectation.path}.` };
      }
    }
    case 'file_exists': {
      try {
        readFileSync(path.join(ctx.workspaceRoot, expectation.path));
        return { passed: true };
      } catch {
        return { passed: false, message: `File ${expectation.path} does not exist.` };
      }
    }
    case 'tool_called': {
      const called = ctx.toolCalls.some((c) => c.tool === expectation.tool);
      return called
        ? { passed: true }
        : { passed: false, message: `Tool ${expectation.tool} was not called.` };
    }
    case 'output_contains': {
      const found = ctx.toolCalls.some((c) => c.result.includes(expectation.text));
      return found
        ? { passed: true }
        : { passed: false, message: `No tool output contained: ${expectation.text}` };
    }
    default:
      return { passed: false, message: 'Unknown expectation type' };
  }
}

export async function runEvalTask(task: EvalTask): Promise<EvalResult> {
  const workspaceRoot = createTempWorkspace();
  const start = Date.now();
  const toolCalls: EvalContext['toolCalls'] = [];

  try {
    if (task.setup) {
      await task.setup(workspaceRoot);
    }

    const ctx: EvalContext = {
      workspaceRoot,
      toolCalls,
      recordToolCall: (tool, args, result) => {
        toolCalls.push({ tool, args, result });
      },
    };

    await task.run(ctx);

    const expectationResults = await Promise.all(
      task.expectations.map(async (exp) => ({
        expectation: exp,
        ...(await checkExpectation(exp, ctx)),
      }))
    );

    const passed = expectationResults.every((r) => r.passed);
    return { taskId: task.id, passed, expectationResults, durationMs: Date.now() - start };
  } finally {
    cleanupWorkspace(workspaceRoot);
  }
}

export async function runEvalSuite(tasks: EvalTask[]): Promise<EvalReport> {
  const start = Date.now();
  const results: EvalResult[] = [];
  for (const task of tasks) {
    results.push(await runEvalTask(task));
  }
  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  return { results, passed, failed, durationMs: Date.now() - start };
}

export function formatEvalReport(report: EvalReport): string {
  const lines = [
    `Eval report: ${report.passed}/${report.results.length} passed (${report.durationMs}ms)`,
  ];
  for (const r of report.results) {
    lines.push(`  ${r.passed ? '✓' : '✗'} ${r.taskId} (${r.durationMs}ms)`);
    for (const e of r.expectationResults) {
      if (!e.passed) {
        lines.push(`      ✗ ${e.expectation.type}: ${e.message ?? ''}`);
      }
    }
  }
  return lines.join('\n');
}

export function saveEvalBaseline(report: EvalReport): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const targetPath = path.join('evals', `baseline-${timestamp}.json`);
  return saveEvalReport(report, targetPath);
}

export function saveEvalReport(report: EvalReport, outputPath?: string): string {
  const targetPath = outputPath ?? path.join('evals', `results-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const output = {
    timestamp: new Date().toISOString(),
    passed: report.passed,
    failed: report.failed,
    total: report.results.length,
    durationMs: report.durationMs,
    results: report.results.map((r) => ({
      taskId: r.taskId,
      passed: r.passed,
      durationMs: r.durationMs,
      expectations: r.expectationResults.map((e) => ({
        type: e.expectation.type,
        passed: e.passed,
        message: e.message,
      })),
    })),
  };
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, JSON.stringify(output, null, 2), 'utf-8');
  return path.resolve(targetPath);
}
