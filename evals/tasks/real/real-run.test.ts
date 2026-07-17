/**
 * @vitest-environment node
 */

import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Load the API key from the gitignored .env file at the project root.
// Do not commit the key; keep it in .env only.
(function loadEnv() {
  try {
    const envPath = resolve(process.cwd(), '.env');
    const envContent = readFileSync(envPath, 'utf-8');
    for (const line of envContent.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (match && process.env[match[1]] === undefined) {
        process.env[match[1]] = match[2];
      }
    }
  } catch {
    // .env may not exist in CI; tests will skip.
  }
})();

// Must be imported before any module that touches the coding Tauri layer.
import '../../mockTauri';

import { describe, it, expect, afterAll } from 'vitest';
import { AgentRunner } from '../../../src/lib/coding/agentRunner';
import { checkExpectation, createTempWorkspace, cleanupWorkspace } from '../../harness';
import { addComponentTask, fixBugTask, refactorTask } from './index';

const HAS_KEY = Boolean(process.env.OPENROUTER_API_KEY);
const RUN_REAL = process.env.RUN_REAL_LLM_EVALS === '1';
const MODEL = 'deepseek/deepseek-v4-flash';

const results: Array<{
  taskId: string;
  passed: boolean;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}> = [];

interface RealEvalResult {
  passed: boolean;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  messages: string[];
}

async function runTaskWithAgent(task: typeof addComponentTask): Promise<RealEvalResult> {
  const workspaceRoot = createTempWorkspace();
  const start = Date.now();
  await task.setup?.(workspaceRoot);

  const inputTokens = { value: 0 };
  const outputTokens = { value: 0 };
  const messages: string[] = [];

  const runner = new AgentRunner({
    modelName: MODEL,
    workspaceRoot,
    agentMode: 'build',
    apiKeys: { openrouter: process.env.OPENROUTER_API_KEY ?? '' },
    autoApproveCommands: true,
    maxStepsOverride: 12,
    callbacks: {
      onMessage: (msg) => {
        messages.push(`[${msg.role}] ${msg.content.slice(0, 200)}`);
      },
      onStep: (step) => {
        messages.push(`[step] ${step}`);
      },
    },
  });

  // Track token usage by intercepting assistant messages. The runner currently
  // does not expose a token callback, so we derive a rough count from content
  // length as a fallback.
  const result = await runner.run([
    { role: 'user', content: task.prompt },
  ]);

  // Approximate token counts from message content.
  let inTokens = Math.ceil(task.prompt.length / 4);
  let outTokens = 0;
  for (const m of messages) {
    if (m.startsWith('[assistant]')) {
      outTokens += Math.ceil(m.length / 4);
    } else {
      inTokens += Math.ceil(m.length / 4);
    }
  }
  inputTokens.value = inTokens;
  outputTokens.value = outTokens;

  results.push({
    taskId: task.id,
    passed: false,
    steps: result.steps,
    inputTokens: inputTokens.value,
    outputTokens: outputTokens.value,
    durationMs: 0,
  });

  const ctx = {
    workspaceRoot,
    toolCalls: [],
    recordToolCall: () => {},
  };

  const expectationResults = await Promise.all(
    task.expectations.map(async (exp) => ({
      expectation: exp,
      ...(await checkExpectation(exp, ctx)),
    })),
  );

  cleanupWorkspace(workspaceRoot);

  const passed = expectationResults.every((r) => r.passed);
  const evalResult: RealEvalResult = {
    passed,
    steps: result.steps,
    inputTokens: inputTokens.value,
    outputTokens: outputTokens.value,
    durationMs: Date.now() - start,
    messages,
  };

  const lastResult = results[results.length - 1];
  lastResult.passed = passed;
  lastResult.durationMs = evalResult.durationMs;

  return evalResult;
}

afterAll(() => {
  if (results.length === 0) return;
  const timestamp = new Date().toISOString();
  const report = {
    timestamp,
    model: MODEL,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    total: results.length,
    results,
  };
  mkdirSync('evals', { recursive: true });
  writeFileSync(
    `evals/real-results-${timestamp.replace(/[:.]/g, '-')}.json`,
    JSON.stringify(report, null, 2),
  );
});

describe('real-llm eval tasks', { timeout: 180_000 }, () => {
  it('runs the add-component task with OpenRouter', async () => {
    if (!HAS_KEY || !RUN_REAL) {
      console.log('Set OPENROUTER_API_KEY and RUN_REAL_LLM_EVALS=1 to run real-LLM evals');
      return;
    }
    const result = await runTaskWithAgent(addComponentTask);
    console.log('add-component:', JSON.stringify(result, null, 2));
    expect(result.passed).toBe(true);
  });

  it('runs the fix-bug task with OpenRouter', async () => {
    if (!HAS_KEY || !RUN_REAL) {
      console.log('Set OPENROUTER_API_KEY and RUN_REAL_LLM_EVALS=1 to run real-LLM evals');
      return;
    }
    const result = await runTaskWithAgent(fixBugTask);
    console.log('fix-bug:', JSON.stringify(result, null, 2));
    expect(result.passed).toBe(true);
  });

  it('runs the refactor task with OpenRouter', async () => {
    if (!HAS_KEY || !RUN_REAL) {
      console.log('Set OPENROUTER_API_KEY and RUN_REAL_LLM_EVALS=1 to run real-LLM evals');
      return;
    }
    const result = await runTaskWithAgent(refactorTask);
    console.log('refactor:', JSON.stringify(result, null, 2));
    expect(result.passed).toBe(true);
  });
});
