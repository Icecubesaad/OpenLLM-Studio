import { describe, it, expect } from 'vitest';
import { AgentRunner } from './agentRunner';

describe('AgentRunner browser-mock smoke', () => {
  it('runs a single step without crashing when Tauri backend is unavailable', async () => {
    const runner = new AgentRunner({
      modelName: 'openrouter/openai/gpt-4o-mini',
      workspaceRoot: '/mock/workspace',
      agentMode: 'build',
      maxStepsOverride: 1,
      callbacks: {
        onMessage: () => {},
        onPhase: () => {},
        onStreaming: () => {},
      },
    });

    const result = await runner.run([
      { role: 'system', content: 'You are a helpful coding assistant.' },
      { role: 'user', content: 'Say hello' },
    ]);

    expect(result).toBeDefined();
    expect(result.steps).toBeGreaterThanOrEqual(0);
  }, 30000);
});
