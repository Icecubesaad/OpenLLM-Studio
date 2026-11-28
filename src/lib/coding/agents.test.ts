import { describe, it, expect } from 'vitest';
import {
  getAgent,
  listAgents,
  AGENT_DEFINITIONS,
  SUBAGENT_RESTRICTED_TOOLS,
  SUBAGENT_REQUIRED_TOOLS,
} from './agents';

describe('Agent definitions', () => {
  it('includes a plan agent that can write files', () => {
    const plan = getAgent('plan');
    expect(plan).toBeDefined();
    expect(Array.isArray(plan!.allowedTools)).toBe(true);
    expect(plan!.allowedTools).toContain('write_file');
  });

  it('gives plan and explore agents semantic/code-graph research tools', () => {
    const plan = getAgent('plan');
    const explore = getAgent('explore');
    expect(plan).toBeDefined();
    expect(explore).toBeDefined();

    for (const agent of [plan!, explore!]) {
      expect(agent.allowedTools).toContain('search_codebase');
      expect(agent.allowedTools).toContain('find_symbol');
      expect(agent.allowedTools).toContain('get_callers');
      expect(agent.allowedTools).toContain('lsp');
    }

    expect(plan!.systemPrompt).toContain('search_codebase');
    expect(plan!.systemPrompt).toContain('find_symbol');
    expect(explore!.systemPrompt).toContain('get_callers');
    expect(explore!.systemPrompt).toContain('lsp');
  });

  it('lets the explore agent run at least 15 steps', () => {
    const explore = getAgent('explore');
    expect(explore).toBeDefined();
    expect(explore!.maxSteps).toBeGreaterThanOrEqual(15);
  });

  it('lists built-in agents', () => {
    const agents = listAgents();
    const names = agents.map((a) => a.name);
    expect(names).toContain('build');
    expect(names).toContain('plan');
    expect(names).toContain('general');
    expect(names).toContain('explore');
  });

  it('returns undefined for unknown agents', () => {
    expect(getAgent('nonexistent')).toBeUndefined();
  });

  it('preserves existing tool access for other agents', () => {
    const build = AGENT_DEFINITIONS.build;
    expect(build.allowedTools).toBe('all');

    const general = AGENT_DEFINITIONS.general;
    expect(general.allowedTools).toContain('write_file');
    expect(general.allowedTools).toContain('edit_file');
  });
});


  it('reserves orchestration/checklist tools while preserving attempt_completion', () => {
    expect(SUBAGENT_RESTRICTED_TOOLS).toEqual(new Set(['task', 'batch_task', 'todowrite']));
    expect(SUBAGENT_REQUIRED_TOOLS).toEqual(['attempt_completion']);

    // All built-in specialist prompts require this tool to end cleanly.
    for (const name of ['general', 'explore', 'explorer', 'architect', 'engineer', 'verifier']) {
      expect(getAgent(name)!.systemPrompt).toContain('attempt_completion');
    }
    expect(AGENT_DEFINITIONS.engineer.allowedTools).not.toContain('todowrite');
  });
