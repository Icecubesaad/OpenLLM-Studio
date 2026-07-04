/**
 * OpenRouter provider for the ModelRouter.
 *
 * Exposes `createOpenRouterProvider()` which returns a `ModelProvider` that
 * calls the OpenRouter chat completions endpoint using `fetch`. The provider
 * reads the API key from `process.env.OPENROUTER_API_KEY` at creation time.
 */

import type { ModelInfo, ModelProvider, ModelResponse, RoutedRequest } from '../modelRouter.js';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const DEEPSEEK_V4_FLASH: ModelInfo = {
  id: 'deepseek/deepseek-v4-flash',
  name: 'DeepSeek V4 Flash',
  capabilities: ['chat', 'code'],
  /** Placeholder cost per 1k input tokens in USD. */
  costPer1kInput: 0.0001,
  /** Placeholder cost per 1k output tokens in USD. */
  costPer1kOutput: 0.0002,
  contextWindow: 128_000,
};

export interface OpenRouterProviderOptions {
  /** Override the default OpenRouter API base URL. */
  baseUrl?: string;
  /** Override the API key (defaults to `process.env.OPENROUTER_API_KEY`). */
  apiKey?: string;
  /** Optional fetch implementation for testing. */
  fetch?: typeof globalThis.fetch;
}

export function createOpenRouterProvider(options: OpenRouterProviderOptions = {}): ModelProvider {
  const apiKey = options.apiKey ?? process.env.OPENROUTER_API_KEY;
  const baseUrl = options.baseUrl ?? OPENROUTER_BASE_URL;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not set.');
  }

  return {
    name: 'openrouter',
    models: [DEEPSEEK_V4_FLASH],

    async execute(request: RoutedRequest): Promise<ModelResponse> {
      const model = request.model ?? DEEPSEEK_V4_FLASH.id;
      const body = {
        model,
        messages: request.messages,
        temperature: request.temperature ?? 0.7,
        max_tokens: request.maxTokens,
      };

      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://openllm-studio.local',
          'X-Title': 'OpenLLM Studio',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`OpenRouter request failed (${response.status}): ${text}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{
          message?: {
            content?: string;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
        };
        model?: string;
      };

      const choice = data.choices?.[0];
      if (!choice) {
        throw new Error('OpenRouter response missing choices.');
      }

      const content = choice.message?.content;
      if (content === undefined || content === null) {
        throw new Error('OpenRouter response missing message content.');
      }

      return {
        content,
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        model: data.model ?? model,
        provider: 'openrouter',
      };
    },
  };
}
