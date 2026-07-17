import { describe, expect, it } from 'vitest';
import { packAgentContext, estimateTokens } from './contextPacker';
import { AgentPhase } from './agentState';

function baseInput() {
  return {
    phase: AgentPhase.edit,
    stepCount: 3,
    maxSteps: 50,
    stepsRemaining: 47,
    todos: [' scaffold project', ' implement auth'],
    editedFiles: ['src/lib/auth.ts', 'src/routes/login.ts'],
    verificationResults: ['lint passed', 'tests passed'],
    runningProcesses: ['dev-server'],
    lastResults: ['wrote src/lib/auth.ts'],
    repairAttempts: 1,
    projectContext: {
      type: 'node',
      language: 'typescript',
      framework: 'express',
    },
    modelTier: 'standard' as const,
  };
}

describe('packAgentContext', () => {
  it('includes todos and changed files', () => {
    const pack = packAgentContext(baseInput());
    expect(pack.text).toContain('## Todos');
    expect(pack.text).toContain(' scaffold project');
    expect(pack.text).toContain(' implement auth');
    expect(pack.text).toContain('## Changed');
    expect(pack.text).toContain('src/lib/auth.ts');
    expect(pack.text).toContain('src/routes/login.ts');
    expect(pack.text).toContain('## Step budget');
    expect(pack.text).toContain('3 of 50 used, 47 remaining');
    expect(pack.tokens).toBeGreaterThan(0);
  });

  it('keeps the pack under the configured token budget', () => {
    const pack = packAgentContext({ ...baseInput(), modelTier: 'limited' });
    expect(pack.tokens).toBeLessThanOrEqual(1024);
  });

  it('truncates a long list of todos to stay under budget', () => {
    const longTodos = Array.from({ length: 500 }, (_, i) => `task ${i}: ${'x'.repeat(100)}`);
    const pack = packAgentContext({
      ...baseInput(),
      todos: longTodos,
      modelTier: 'limited',
    });
    expect(pack.tokens).toBeLessThanOrEqual(1024);
  });

  it('uses a larger budget for full/cloud tiers', () => {
    const limited = packAgentContext({ ...baseInput(), modelTier: 'limited' });
    const full = packAgentContext({ ...baseInput(), modelTier: 'full' });
    expect(full.tokens).toBeGreaterThanOrEqual(limited.tokens);
  });
});

describe('estimateTokens', () => {
  it('returns 0 for empty strings', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('approximates tokens from character length', () => {
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
  });
});
