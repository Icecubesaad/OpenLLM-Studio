import { describe, it, expect, vi } from 'vitest';
import { ModelRouter } from '../modelRouter';
import { createOpenRouterProvider } from './openrouter';

describe('OpenRouter provider', () => {
  it('returns a non-empty response when fetch succeeds', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        model: 'deepseek/deepseek-v4-flash-20260423',
        choices: [{ message: { content: 'Hello from OpenRouter' } }],
        usage: { prompt_tokens: 5, completion_tokens: 3 },
      }),
    });

    const provider = createOpenRouterProvider({
      apiKey: 'test-key',
      fetch: mockFetch as unknown as typeof fetch,
    });

    const router = new ModelRouter();
    router.registerProvider(provider);

    const response = await router.complete({
      messages: [{ role: 'user', content: 'Say hello' }],
      preferredModel: 'deepseek/deepseek-v4-flash',
    });

    expect(response.content).toBe('Hello from OpenRouter');
    expect(response.inputTokens).toBe(5);
    expect(response.outputTokens).toBe(3);
    expect(response.model).toContain('deepseek');
    expect(response.provider).toBe('openrouter');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('throws when the API returns a non-2xx response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'Unauthorized',
    });

    const provider = createOpenRouterProvider({
      apiKey: 'bad-key',
      fetch: mockFetch as unknown as typeof fetch,
    });

    const router = new ModelRouter();
    router.registerProvider(provider);

    await expect(
      router.complete({
        messages: [{ role: 'user', content: 'Say hello' }],
        preferredModel: 'deepseek/deepseek-v4-flash',
      }),
    ).rejects.toThrow(/OpenRouter request failed/);
  });

  it('throws when the response is missing choices', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [], usage: {} }),
    });

    const provider = createOpenRouterProvider({
      apiKey: 'test-key',
      fetch: mockFetch as unknown as typeof fetch,
    });

    const router = new ModelRouter();
    router.registerProvider(provider);

    await expect(
      router.complete({
        messages: [{ role: 'user', content: 'Say hello' }],
        preferredModel: 'deepseek/deepseek-v4-flash',
      }),
    ).rejects.toThrow(/missing choices/);
  });
});
