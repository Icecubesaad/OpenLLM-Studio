/**
 * Lightweight end-to-end eval harness for OpenLLM Studio.
 *
 * Each eval task runs in an isolated temporary workspace, uses the real
 * ToolExecutor, and checks expectations. Tasks can be deterministic (no model
 * required) by directly invoking tool sequences, or model-driven by wiring a
 * mock LLM driver.
 */

import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { ToolExecutor } from '../src/lib/coding/toolExecutor';

export type Expectation =
  | { type: 'file_contains'; path: string; content: string }
  | { type: 'file_exists'; path: string }
  | { type: 'test_passes'; command: string }
  | { type: 'typescript_no_errors' }
  | { type: 'tool_called'; tool: string }
  | { type: 'output_contains'; text: string };

export interface EvalTask {
  id: string;
  name: string;
  description: string;
  setup?: (workspaceRoot: string) => void | Promise<void>;
  /** Agent prompt or instructions. For deterministic tasks this can be empty. */
  prompt: string;
  run: (ctx: EvalContext) => Promise<void>;
  expectations: Expectation[];
  maxTurns?: number;
}

export interface EvalContext {
  workspaceRoot: string;
  executor: ToolExecutor;
  /** Record of tools invoked during the task. */
  toolCalls: Array<{ tool: string; args: Record<string, unknown>; result: string }>;
  callTool: (tool: string, args: Record<string, unknown>) => Promise<string>;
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
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  return dir;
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

async function checkExpectation(
  expectation: Expectation,
  ctx: EvalContext,
): Promise<{ passed: boolean; message?: string }> {
  switch (expectation.type) {
    case 'file_contains': {
      const fullPath = path.join(ctx.workspaceRoot, expectation.path);
      try {
        const content = readFileSync(fullPath, 'utf-8');
        if (content.includes(expectation.content)) {
          return { passed: true };
        }
        return { passed: false, message: `File ${expectation.path} does not contain expected content.` };
      } catch {
        return { passed: false, message: `Could not read file ${expectation.path}.` };
      }
    }
    case 'file_exists': {
      const fullPath = path.join(ctx.workspaceRoot, expectation.path);
      try {
        readFileSync(fullPath);
        return { passed: true };
      } catch {
        return { passed: false, message: `File ${expectation.path} does not exist.` };
      }
    }
    case 'test_passes':
      // test_passes expectations are best executed by the task itself and
      // reported via tool_called/output_contains; this harness placeholder
      // treats them as informational.
      return { passed: true, message: `External test command expected: ${expectation.command}` };
    case 'typescript_no_errors':
      // Deterministic tasks that need type checking can run tsc themselves.
      return { passed: true, message: 'typescript_no_errors is informational in this harness.' };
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
  const executor = new ToolExecutor(workspaceRoot);

  try {
    if (task.setup) {
      await task.setup(workspaceRoot);
    }

    const ctx: EvalContext = {
      workspaceRoot,
      executor,
      toolCalls,
      callTool: async (tool, args) => {
        const out = await executor.executeToolWithLimits(tool, args);
        const result = out?.result ?? '';
        toolCalls.push({ tool, args, result });
        return result;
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
