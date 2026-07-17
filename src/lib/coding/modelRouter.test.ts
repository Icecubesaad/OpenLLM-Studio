import { describe, it, expect } from 'vitest';
import { ModelRouter, type ModelProvider, type RoutedRequest } from './modelRouter';

function makeFailingProvider(name: string): ModelProvider {
  return {
    name,
    models: [{ id: `${name}-model`, name: `${name}-model`, capabilities: [], costPer1kInput: 1, costPer1kOutput: 1, contextWindow: 4096 }],
    execute: async () => {
      throw new Error('provider down');
    },
  };
}

function makeWorkingProvider(name: string): ModelProvider {
  return {
    name,
    models: [{ id: `${name}-model`, name: `${name}-model`, capabilities: [], costPer1kInput: 1, costPer1kOutput: 1, contextWindow: 4096 }],
    execute: async () => ({
      content: `hello from ${name}`,
      inputTokens: 10,
      outputTokens: 5,
      model: `${name}-model`,
      provider: name,
    }),
  };
}

describe('ModelRouter', () => {
  it('routes to the cheapest model in cost strategy', async () => {
    const router = new ModelRouter();
    router.registerProvider({
      name: 'cheap',
      models: [{ id: 'cheap-model', name: 'cheap-model', capabilities: [], costPer1kInput: 0.1, costPer1kOutput: 0.1, contextWindow: 4096 }],
      execute: async () => ({ content: 'cheap', inputTokens: 1, outputTokens: 1, model: 'cheap-model', provider: 'cheap' }),
    });
    router.registerProvider({
      name: 'expensive',
      models: [{ id: 'expensive-model', name: 'expensive-model', capabilities: [], costPer1kInput: 10, costPer1kOutput: 10, contextWindow: 4096 }],
      execute: async () => ({ content: 'expensive', inputTokens: 1, outputTokens: 1, model: 'expensive-model', provider: 'expensive' }),
    });

    const choice = await router.route({ messages: [{ role: 'user', content: 'hi' }], strategy: 'cost' });
    expect(choice).not.toBeNull();
    expect(choice?.provider).toBe('cheap');
    expect(choice?.model).toBe('cheap-model');
  });

  it('falls back to the next provider on failure', async () => {
    const router = new ModelRouter();
    router.registerProvider(makeFailingProvider('a'));
    router.registerProvider(makeWorkingProvider('b'));

    const response = await router.complete({ messages: [{ role: 'user', content: 'hi' }] });
    expect(response.provider).toBe('b');
    expect(response.content).toBe('hello from b');
  });

  it('records cost telemetry', async () => {
    const router = new ModelRouter();
    router.registerProvider(makeWorkingProvider('a'));

    await router.complete({ messages: [{ role: 'user', content: 'hi' }] });
    const telemetry = router.getTelemetry();
    expect(telemetry.length).toBe(1);
    expect(telemetry[0].success).toBe(true);
    expect(telemetry[0].estimatedCostUsd).toBeGreaterThan(0);
  });

  it('records failure telemetry', async () => {
    const router = new ModelRouter();
    router.registerProvider(makeFailingProvider('a'));

    await expect(router.complete({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow();
    const telemetry = router.getTelemetry();
    expect(telemetry.length).toBe(1);
    expect(telemetry[0].success).toBe(false);
  });
});
