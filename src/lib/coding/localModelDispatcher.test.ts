import { describe, expect, it } from 'vitest';
import {
  chooseLocalModel,
  estimateParamsB,
  type LocalModelCandidate,
  type SmallModelPolicy,
} from './localModelDispatcher';

const candidates: LocalModelCandidate[] = [
  { name: 'llama3.1:7b', sizeGb: 4.1 },
  { name: 'qwen2.5-coder:3.8b', sizeGb: 2.3 },
  { name: 'qwen2.5:30b-a3b', sizeGb: 18.0, tokensPerSecond: 42 },
  { name: 'unlabeled-checkpoint', sizeGb: 6.0 },
];

const policy: SmallModelPolicy = { enabled: true, maxParamsB: 32, preferSmall: true };

describe('estimateParamsB', () => {
  it('parses plain, decimal, MoE and colon-separated names', () => {
    expect(estimateParamsB('llama3.1:7b')).toBe(7);
    expect(estimateParamsB('Qwen2.5-Coder-3.8B-Instruct')).toBe(3.8);
    expect(estimateParamsB('qwen2.5:30b-a3b')).toBe(30);
    expect(estimateParamsB('Mixtral-8x7B-v0.1')).toBe(56);
  });

  it('is conservative for unknown sizes', () => {
    expect(estimateParamsB('mystery-weights')).toBeNull();
    expect(estimateParamsB('')).toBeNull();
  });
});

describe('chooseLocalModel', () => {
  it('returns null when the policy is disabled', () => {
    const decision = chooseLocalModel(
      candidates,
      { kind: 'routine', estimatedTokens: 100 },
      { ...policy, enabled: false },
    );
    expect(decision).toEqual({ chosen: null, reason: 'disabled', escalated: false });
  });

  it('picks the smallest eligible model for routine tasks', () => {
    const decision = chooseLocalModel(
      candidates,
      { kind: 'routine', estimatedTokens: 100 },
      policy,
    );
    expect(decision.chosen).toBe('qwen2.5-coder:3.8b');
    expect(decision.escalated).toBe(false);
    expect(decision.reason).toContain('smallest');
  });

  it('escalates to the largest eligible model for complex tasks', () => {
    const decision = chooseLocalModel(
      candidates,
      { kind: 'complex', estimatedTokens: 100 },
      policy,
    );
    expect(decision.chosen).toBe('qwen2.5:30b-a3b');
    expect(decision.escalated).toBe(true);
    expect(decision.reason).toContain('complex');
  });

  it('respects maxParamsB and ignores unknown-size models', () => {
    const capped = chooseLocalModel(
      candidates,
      { kind: 'complex', estimatedTokens: 100 },
      { ...policy, maxParamsB: 8 },
    );
    expect(capped.chosen).toBe('llama3.1:7b');
    expect(capped.escalated).toBe(true);

    const unknownOnly = chooseLocalModel(
      [{ name: 'mystery-weights', sizeGb: 6 }],
      { kind: 'routine', estimatedTokens: 100 },
      policy,
    );
    expect(unknownOnly.chosen).toBeNull();
    expect(unknownOnly.reason).toContain('no eligible');
  });

  it('does not force small models when preferSmall is false', () => {
    const decision = chooseLocalModel(
      candidates,
      { kind: 'routine', estimatedTokens: 100 },
      { ...policy, preferSmall: false },
    );
    expect(decision.chosen).toBe('qwen2.5:30b-a3b');
    expect(decision.escalated).toBe(false);
  });

  it('escalates a routine task whose token estimate exceeds the small-model budget', () => {
    const decision = chooseLocalModel(
      candidates,
      { kind: 'routine', estimatedTokens: 20_000 },
      policy,
    );
    expect(decision.chosen).toBe('qwen2.5:30b-a3b');
    expect(decision.escalated).toBe(true);
    expect(decision.reason).toContain('token');
  });

  it('handles empty candidate lists deterministically', () => {
    const decision = chooseLocalModel([], { kind: 'routine', estimatedTokens: 0 }, policy);
    expect(decision.chosen).toBeNull();
    expect(decision.escalated).toBe(false);
  });
});
