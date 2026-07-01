import { describe, it, expect } from 'vitest';
import {
  detectPromptProvider,
  getSystemPromptForModel,
  ANTHROPIC_PROMPT,
  OPENAI_PROMPT,
  GEMINI_PROMPT,
  LOCAL_PROMPT,
} from './prompts';

describe('detectPromptProvider', () => {
  it('returns anthropic for bare Claude model names', () => {
    expect(detectPromptProvider('claude-sonnet-4-20250514')).toBe('anthropic');
    expect(detectPromptProvider('claude-3-5-sonnet-latest')).toBe('anthropic');
  });

  it('returns anthropic for OpenRouter-prefixed Claude models', () => {
    expect(detectPromptProvider('anthropic/claude-sonnet-4')).toBe('anthropic');
    expect(detectPromptProvider('openrouter/anthropic/claude-3.5-sonnet')).toBe('anthropic');
  });

  it('returns openai for GPT/o1/o3 model names', () => {
    expect(detectPromptProvider('gpt-4o')).toBe('openai');
    expect(detectPromptProvider('gpt-4o-mini')).toBe('openai');
    expect(detectPromptProvider('o1-preview')).toBe('openai');
    expect(detectPromptProvider('o3-mini')).toBe('openai');
  });

  it('returns openai for OpenRouter-prefixed OpenAI models', () => {
    expect(detectPromptProvider('openai/gpt-4o')).toBe('openai');
    expect(detectPromptProvider('openrouter/openai/gpt-4-turbo')).toBe('openai');
  });

  it('returns gemini for Gemini model names', () => {
    expect(detectPromptProvider('gemini-2.5-pro')).toBe('gemini');
    expect(detectPromptProvider('gemini-1.5-flash')).toBe('gemini');
  });

  it('returns gemini for OpenRouter-prefixed Gemini models', () => {
    expect(detectPromptProvider('google/gemini-pro')).toBe('gemini');
    expect(detectPromptProvider('openrouter/google/gemini-2.0-flash')).toBe('gemini');
  });

  it('returns local for local / unknown models', () => {
    expect(detectPromptProvider('qwen2.5-7b-instruct')).toBe('local');
    expect(detectPromptProvider('llama-3.1-8b')).toBe('local');
    expect(detectPromptProvider('mistral-7b')).toBe('local');
    expect(detectPromptProvider('')).toBe('local');
    expect(detectPromptProvider(null)).toBe('local');
    expect(detectPromptProvider(undefined)).toBe('local');
  });
});

describe('getSystemPromptForModel', () => {
  it('returns the Anthropic prompt for Claude models', () => {
    expect(getSystemPromptForModel('claude-sonnet-4-20250514')).toBe(ANTHROPIC_PROMPT);
  });

  it('returns the OpenAI prompt for GPT models', () => {
    expect(getSystemPromptForModel('gpt-4o')).toBe(OPENAI_PROMPT);
  });

  it('returns the Gemini prompt for Gemini models', () => {
    expect(getSystemPromptForModel('gemini-2.5-pro')).toBe(GEMINI_PROMPT);
  });

  it('returns the local prompt for local models', () => {
    expect(getSystemPromptForModel('qwen2.5-7b-instruct')).toBe(LOCAL_PROMPT);
  });

  it('all prompts are non-empty and contain core safety rules', () => {
    const prompts = [ANTHROPIC_PROMPT, OPENAI_PROMPT, GEMINI_PROMPT, LOCAL_PROMPT];
    for (const p of prompts) {
      expect(p.length).toBeGreaterThan(100);
      expect(p.toLowerCase()).toContain('path');
      expect(p.toLowerCase()).toContain('tool');
    }
  });

  it('local prompt is shorter than the cloud prompts', () => {
    // The local prompt targets small context windows, so it should be compact.
    expect(LOCAL_PROMPT.length).toBeLessThan(ANTHROPIC_PROMPT.length / 2);
  });
});
