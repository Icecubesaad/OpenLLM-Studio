import { describe, it, expect } from 'vitest';
import { runEvalTask, type EvalTask } from '../harness';
import { getMemoryStore } from '../../src/lib/coding/memoryStore';

const task: EvalTask = {
  id: 'memory',
  name: 'Store and recall memory',
  description: 'The agent stores a user preference and recalls it later.',
  prompt: 'Remember that the user prefers dark mode. Then recall that preference.',
  async run(ctx) {
    const store = getMemoryStore(ctx.workspaceRoot);
    await store.addObservation('user', 'prefers', 'dark mode', ['theme', 'preference']);
    ctx.recordToolCall('memory_store', { entity: 'user', relation: 'prefers', observation: 'dark mode' }, 'Stored.');
    const facts = await store.recall('dark mode');
    ctx.recordToolCall('memory_recall', { query: 'dark mode' }, store.formatRecallBlock(facts));
  },
  expectations: [
    { type: 'tool_called', tool: 'memory_store' },
    { type: 'tool_called', tool: 'memory_recall' },
    { type: 'output_contains', text: 'dark mode' },
  ],
};

describe('eval: memory', () => {
  it('stores and recalls a preference end-to-end', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
