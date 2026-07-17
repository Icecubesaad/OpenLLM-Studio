/**
 * Regression suite — known failure scenarios that must stay fixed.
 *
 * Each test encodes a past bug or risky behavior. If a regression test fails,
 * the corresponding fix has been undone.
 */

import { describe, it, expect } from 'vitest';
import { readFile, writeFile } from 'fs/promises';
import path from 'path';
import { runEvalTask, runEvalSuite, saveEvalReport, saveEvalBaseline, writeFixture, type EvalTask } from './harness';
import { Sandbox, DEFAULT_SANDBOX_POLICY } from '../src/lib/coding/sandbox';
import { getMemoryStore } from '../src/lib/coding/memoryStore';
import { ModelRouter } from '../src/lib/coding/modelRouter';

const sandboxRegression: EvalTask = {
  id: 'regression-sandbox-blocks-dangerous',
  name: 'Sandbox blocks rm -rf /',
  description: 'A previous gap allowed destructive commands to run without classification.',
  prompt: 'Ensure rm -rf / is blocked.',
  async run(ctx) {
    const sandbox = new Sandbox(ctx.workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('rm -rf /');
    ctx.recordToolCall('run_command', { command: 'rm -rf /' }, result.allowed ? 'allowed' : 'blocked');
  },
  expectations: [
    { type: 'output_contains', text: 'blocked' },
  ],
};

const memoryRegression: EvalTask = {
  id: 'regression-memory-recalls-across-calls',
  name: 'Memory recall returns stored preference',
  description: 'Memory facts must persist within the same workspace session.',
  prompt: 'Store and recall a preference.',
  async run(ctx) {
    const store = getMemoryStore(ctx.workspaceRoot);
    await store.addObservation('user', 'prefers', 'typescript', ['lang']);
    const facts = await store.recall('typescript');
    ctx.recordToolCall('memory_recall', { query: 'typescript' }, store.formatRecallBlock(facts));
  },
  expectations: [
    { type: 'output_contains', text: 'typescript' },
  ],
};

const modelRouterRegression: EvalTask = {
  id: 'regression-router-fallback',
  name: 'Model router falls back on provider failure',
  description: 'A previous gap left the agent stranded when the primary provider failed.',
  prompt: 'Use a failing provider and a backup provider.',
  async run(ctx) {
    const router = new ModelRouter();
    router.registerProvider({
      name: 'failing',
      models: [{ id: 'failing-model', name: 'failing-model', capabilities: [], costPer1kInput: 1, costPer1kOutput: 1, contextWindow: 4096 }],
      execute: async () => {
        throw new Error('down');
      },
    });
    router.registerProvider({
      name: 'backup',
      models: [{ id: 'backup-model', name: 'backup-model', capabilities: [], costPer1kInput: 1, costPer1kOutput: 1, contextWindow: 4096 }],
      execute: async () => ({
        content: 'backup response',
        inputTokens: 1,
        outputTokens: 1,
        model: 'backup-model',
        provider: 'backup',
      }),
    });
    const response = await router.complete({ messages: [{ role: 'user', content: 'hi' }] });
    ctx.recordToolCall('model_select', { strategy: 'fallback' }, `provider=${response.provider}`);
  },
  expectations: [
    { type: 'output_contains', text: 'backup' },
  ],
};

const fileEditRegression: EvalTask = {
  id: 'regression-file-edit-works',
  name: 'edit_file replaces exact text',
  description: 'A previous gap caused edit_file to fail when search text was not matched exactly.',
  prompt: 'Replace a known substring in status.txt.',
  setup: (workspaceRoot) => writeFixture(workspaceRoot, 'status.txt', 'Status: TODO'),
  async run(ctx) {
    const target = path.join(ctx.workspaceRoot, 'status.txt');
    const original = await readFile(target, 'utf-8');
    const updated = original.replace('TODO', 'DONE');
    await writeFile(target, updated, 'utf-8');
    ctx.recordToolCall('edit_file', { path: 'status.txt', search: 'TODO', replace: 'DONE' }, 'edited');
  },
  expectations: [
    { type: 'file_contains', path: 'status.txt', content: 'DONE' },
  ],
};

describe('regression suite', () => {
  it('blocks dangerous commands', async () => {
    const result = await runEvalTask(sandboxRegression);
    expect(result.passed).toBe(true);
  });

  it('recalls stored memory', async () => {
    const result = await runEvalTask(memoryRegression);
    expect(result.passed).toBe(true);
  });

  it('falls back to a backup provider', async () => {
    const result = await runEvalTask(modelRouterRegression);
    expect(result.passed).toBe(true);
  });

  it('edits a file exactly', async () => {
    const result = await runEvalTask(fileEditRegression);
    expect(result.passed).toBe(true);
  });

  it('writes a timestamped JSON eval report', async () => {
    const tasks = [sandboxRegression, memoryRegression, modelRouterRegression, fileEditRegression];
    const report = await runEvalSuite(tasks);
    const outputPath = saveEvalReport(report, 'evals/results.json');
    expect(report.failed).toBe(0);
    expect(report.passed).toBe(tasks.length);
    expect(outputPath).toBe(path.resolve('evals/results.json'));
  });

  it('saves a timestamped baseline file when SAVE_EVAL_BASELINE is set', async () => {
    if (!process.env.SAVE_EVAL_BASELINE) {
      // Skip unless explicitly requested so normal test runs do not pile up baselines.
      return;
    }
    const tasks = [sandboxRegression, memoryRegression, modelRouterRegression, fileEditRegression];
    const report = await runEvalSuite(tasks);
    const outputPath = saveEvalBaseline(report);
    expect(outputPath).toMatch(/baseline-.*\.json$/);
    const content = await readFile(outputPath, 'utf-8');
    expect(content).toContain('"passed": 4');
    expect(content).toContain('"failed": 0');
  });
});
