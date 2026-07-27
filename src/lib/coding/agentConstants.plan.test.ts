import { describe, expect, it } from 'vitest';
import { PLAN_PROMPT, SYSTEM_PROMPT } from './agentConstants';

describe('plan/build prompts for empty workspace UX', () => {
  it('PLAN_PROMPT distinguishes empty vs non-empty workflows', () => {
    expect(PLAN_PROMPT).toMatch(/Empty vs existing workspace/i);
    expect(PLAN_PROMPT).toMatch(/EMPTY/i);
    expect(PLAN_PROMPT).toMatch(/greenfield/i);
    expect(PLAN_PROMPT).toMatch(/attempt_completion/);
    expect(PLAN_PROMPT).toMatch(/\.openllm\/plans\//);
  });

  it('SYSTEM_PROMPT tells agents to skip exploration on empty workspaces', () => {
    expect(SYSTEM_PROMPT).toMatch(/workspace is empty/i);
    expect(SYSTEM_PROMPT).toMatch(/SKIP exploration/i);
    expect(SYSTEM_PROMPT).toMatch(/\[x\]/);
    expect(SYSTEM_PROMPT).toMatch(/attempt_completion/);
  });
});
