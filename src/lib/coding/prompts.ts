/**
 * Provider-specific system prompts.
 *
 * Different model families respond better to different instruction styles:
 * - Anthropic (Claude) tolerates long, detailed prompts and XML conventions.
 * - OpenAI (GPT-4o/o1/o3) prefers concise instructions and explicit function-calling JSON.
 * - Gemini benefits from a small few-shot example.
 * - Local small models (≤7B) need short, imperative, bullet-heavy prompts.
 *
 * The raw .txt files are imported with Vite's `?raw` suffix so they can be
 * edited like normal documentation without touching TypeScript.
 */

import anthropicPrompt from './prompts/anthropic.txt?raw';
import openaiPrompt from './prompts/openai.txt?raw';
import geminiPrompt from './prompts/gemini.txt?raw';
import localPrompt from './prompts/local.txt?raw';

export type PromptProvider = 'anthropic' | 'openai' | 'gemini' | 'local';

export const ANTHROPIC_PROMPT = anthropicPrompt;
export const OPENAI_PROMPT = openaiPrompt;
export const GEMINI_PROMPT = geminiPrompt;
export const LOCAL_PROMPT = localPrompt;

/**
 * Detect which prompt family to use for a given model identifier.
 *
 * Handles both bare model names (`gpt-4o`, `claude-sonnet-4-20250514`) and
 * provider-prefixed names from OpenRouter-style aggregators
 * (`anthropic/claude-...`, `openai/gpt-...`, `google/gemini-...`).
 *
 * Falls back to `local` for anything we can't classify — this keeps small
 * local models on the short, imperative prompt.
 */
export function detectPromptProvider(modelId: string | null | undefined): PromptProvider {
  if (!modelId) return 'local';
  const id = modelId.toLowerCase();

  if (
    id.startsWith('claude') ||
    id.includes('claude') ||
    id.startsWith('anthropic/') ||
    id.includes('/claude')
  ) {
    return 'anthropic';
  }

  if (
    id.startsWith('gpt-') ||
    id.startsWith('o1-') ||
    id.startsWith('o3-') ||
    id.startsWith('openai/') ||
    id.includes('/gpt-') ||
    id.includes('/o1-') ||
    id.includes('/o3-')
  ) {
    return 'openai';
  }

  if (
    id.startsWith('gemini') ||
    id.startsWith('google/') ||
    id.includes('/gemini')
  ) {
    return 'gemini';
  }

  return 'local';
}

/**
 * Return the system prompt tuned for the given model identifier.
 */
export function getSystemPromptForModel(modelId: string | null | undefined): string {
  const provider = detectPromptProvider(modelId);
  switch (provider) {
    case 'anthropic':
      return ANTHROPIC_PROMPT;
    case 'openai':
      return OPENAI_PROMPT;
    case 'gemini':
      return GEMINI_PROMPT;
    case 'local':
    default:
      return LOCAL_PROMPT;
  }
}
