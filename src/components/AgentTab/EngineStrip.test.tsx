import { describe, expect, it } from 'vitest';
import { parseModelIdentity, recentTokensPerSecond } from './EngineStrip';

describe('parseModelIdentity', () => {
  it('splits a quantization suffix from the model name', () => {
    expect(parseModelIdentity('qwen2.5-coder:7b-instruct-q4_K_M')).toEqual({
      name: 'qwen2.5-coder:7b-instruct',
      quant: 'Q4_K_M',
    });
    expect(parseModelIdentity('Llama-3.1-8B-Instruct-Q8_0.gguf')).toEqual({
      name: 'Llama-3.1-8B-Instruct',
      quant: 'Q8_0',
    });
  });

  it('leaves quantization unknown when the id carries none', () => {
    expect(parseModelIdentity('openai/gpt-4o')).toEqual({ name: 'gpt-4o', quant: null });
  });
});

describe('recentTokensPerSecond', () => {
  const rows = [
    { model_name: 'm1', completion_tokens: 100, duration_ms: 2000 },
    { model_name: 'm1', completion_tokens: 300, duration_ms: 4000 },
    { model_name: 'other', completion_tokens: 999, duration_ms: 1000 },
    { model_name: 'm1', completion_tokens: 50, duration_ms: null },
  ];

  it('averages tokens over time for the selected model only', () => {
    expect(recentTokensPerSecond(rows, 'm1')).toBeCloseTo(400 / 6, 5);
  });

  it('returns null when there is no usable data', () => {
    expect(recentTokensPerSecond(rows, 'missing')).toBeNull();
  });
});
