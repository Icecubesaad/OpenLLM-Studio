import { describe, it, expect } from 'vitest';
import { CODING_TOOLS } from './tools';
import { getToolAllowlist, isNinerouterModel } from './modelTiers';
import {
  detectAgentProvider,
  AGENT_EXPLORE_TOOLS,
  AGENT_EDIT_TOOLS,
  AGENT_VERIFY_TOOLS,
  AGENT_ALWAYS_TOOLS,
} from './agentRunner';

const HIDDEN = new Set(['create_directory']);

const phaseUnion = new Set([
  ...AGENT_EXPLORE_TOOLS,
  ...AGENT_EDIT_TOOLS,
  ...AGENT_VERIFY_TOOLS,
  ...AGENT_ALWAYS_TOOLS,
]);

describe('detectAgentProvider', () => {
  it('routes 9router prefixes to ninerouter before slash→openrouter', () => {
    expect(detectAgentProvider('oc/gpt-5')).toBe('ninerouter');
    expect(detectAgentProvider('cl/claude-sonnet')).toBe('ninerouter');
    expect(detectAgentProvider('b-prod/muse-spark')).toBe('ninerouter');
    expect(isNinerouterModel('oc/foo')).toBe(true);
  });

  it('keeps OpenRouter / OpenAI / Claude heuristics', () => {
    expect(detectAgentProvider('google/gemma-3-27b-it:free')).toBe('openrouter');
    expect(detectAgentProvider('gpt-4o')).toBe('openai');
    expect(detectAgentProvider('claude-sonnet-4-20250514')).toBe('claude');
  });

  it('honors an explicit host override', () => {
    expect(detectAgentProvider('oc/gpt-5', 'openrouter')).toBe('openrouter');
  });
});

describe('phase tool disclosure vs CODING_TOOLS', () => {
  it('offers git, checkpoints, and MCP discovery in some phase', () => {
    expect(AGENT_EXPLORE_TOOLS.has('git_status')).toBe(true);
    expect(AGENT_EXPLORE_TOOLS.has('git_diff')).toBe(true);
    expect(AGENT_EXPLORE_TOOLS.has('search_mcp_tools')).toBe(true);
    expect(AGENT_EDIT_TOOLS.has('git_commit')).toBe(true);
    expect(AGENT_EDIT_TOOLS.has('git_branch')).toBe(true);
    expect(AGENT_EDIT_TOOLS.has('create_checkpoint')).toBe(true);
    expect(AGENT_EDIT_TOOLS.has('undo_checkpoint')).toBe(true);
  });

  it('does not phase-strip any non-hidden CODING_TOOL', () => {
    const orphans = CODING_TOOLS.map((t) => t.name).filter(
      (n) => !HIDDEN.has(n) && !phaseUnion.has(n),
    );
    expect(orphans).toEqual([]);
  });
});

describe('full-tier glob', () => {
  it('includes glob so explore-phase disclosure can actually send it', () => {
    expect(getToolAllowlist('full')).toContain('glob');
    expect(AGENT_EXPLORE_TOOLS.has('glob')).toBe(true);
  });
});
