import { describe, it, expect } from 'vitest';
import { runEvalTask, type EvalTask } from '../harness';
import { ModelRouter } from '../../src/lib/coding/modelRouter';

const task: EvalTask = {
  id: 'model-router',
  name: 'Model router fallback',
  description: 'The model router falls back to a healthy provider when the first fails.',
  prompt: 'Register a failing provider and a healthy provider, then complete a request.',
  async run(ctx) {
    const router = new ModelRouter();
    router.registerProvider({
      name: 'failing-provider',
      models: [{ id: 'failing-model', name: 'failing-model', capabilities: [], costPer1kInput: 1, costPer1kOutput: 1, contextWindow: 4096 }],
      execute: async () => {
        throw new Error('provider down');
      },
    });
    router.registerProvider({
      name: 'healthy-provider',
      models: [{ id: 'healthy-model', name: 'healthy-model', capabilities: [], costPer1kInput: 1, costPer1kOutput: 1, contextWindow: 4096 }],
      execute: async () => ({
        content: 'fallback success',
        inputTokens: 1,
        outputTokens: 1,
        model: 'healthy-model',
        provider: 'healthy-provider',
      }),
    });

    const response = await router.complete({ messages: [{ role: 'user', content: 'hi' }] });
    ctx.recordToolCall('model_select', { strategy: 'fallback' }, `provider=${response.provider}`);
  },
  expectations: [
    { type: 'tool_called', tool: 'model_select' },
    { type: 'output_contains', text: 'healthy-provider' },
  ],
};

describe('eval: model-router', () => {
  it('falls back to a healthy provider end-to-end', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
