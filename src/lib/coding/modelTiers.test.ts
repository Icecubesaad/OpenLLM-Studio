import { describe, expect, it } from 'vitest';
import {
  filterToolsByModel,
  getToolAllowlist,
  inferModelTier,
  getOutputCapForModel,
} from './modelTiers';

describe('inferModelTier', () => {
  it('classifies 3B and smaller models as limited', () => {
    expect(inferModelTier({ parameters: '3B' })).toBe('limited');
    expect(inferModelTier({ parameters: '1.5B' })).toBe('limited');
    expect(inferModelTier({ parameters: '0.5B' })).toBe('limited');
    expect(inferModelTier('qwen2.5-3b-instruct')).toBe('limited');
  });

  it('classifies 7B–14B models as standard', () => {
    expect(inferModelTier({ parameters: '7B' })).toBe('standard');
    expect(inferModelTier({ parameters: '9B' })).toBe('standard');
    expect(inferModelTier({ parameters: '14B' })).toBe('standard');
    expect(inferModelTier('mistral-7b-instruct')).toBe('standard');
  });

  it('classifies 32B+ local models as full', () => {
    expect(inferModelTier({ parameters: '32B' })).toBe('full');
    expect(inferModelTier({ parameters: '70B' })).toBe('full');
    expect(inferModelTier('deepseek-r1-32b')).toBe('full');
  });

  it('classifies cloud providers as cloud regardless of size', () => {
    expect(inferModelTier({ provider: 'openai', model: 'gpt-4o' })).toBe('cloud');
    expect(inferModelTier({ provider: 'anthropic', model: 'claude-3-5-sonnet' })).toBe('cloud');
    expect(inferModelTier({ provider: 'google', model: 'gemini-1.5-pro' })).toBe('cloud');
    expect(inferModelTier('openai:gpt-4o')).toBe('cloud');
  });

  it('defaults to standard when no size can be parsed', () => {
    expect(inferModelTier({})).toBe('standard');
    expect(inferModelTier(null)).toBe('standard');
    expect(inferModelTier('unknown-model')).toBe('standard');
  });
});

describe('getToolAllowlist', () => {
  it('limits small models to safe read/plan tools without edit_file', () => {
    const tools = getToolAllowlist('limited');
    expect(tools).toContain('read_file');
    expect(tools).toContain('apply_patch');
    expect(tools).toContain('todowrite');
    expect(tools).not.toContain('edit_file');
    expect(tools).not.toContain('write_file');
  });

  it('allows standard models to edit, write, and run commands/tests', () => {
    const tools = getToolAllowlist('standard');
    expect(tools).toContain('edit_file');
    expect(tools).toContain('write_file');
    expect(tools).toContain('run_command');
    expect(tools).toContain('run_tests');
    // Standard (7–14B local) agents must run the same parallel discovery
    // preflight required by the system prompt.
    expect(tools).toContain('task');
    expect(tools).toContain('batch_task');
    expect(tools).toContain('check_subagent');
    expect(tools).toContain('list_subagents');
    expect(tools).not.toContain('batch_patch');
  });

  it('includes code-intelligence and read-only git tools at standard tier', () => {
    const tools = getToolAllowlist('standard');
    expect(tools).toContain('search_codebase');
    expect(tools).toContain('find_symbol');
    expect(tools).toContain('get_callers');
    expect(tools).toContain('get_callees');
    expect(tools).toContain('get_implementations');
    expect(tools).toContain('blast_radius');
    expect(tools).toContain('git_status');
    expect(tools).toContain('git_diff');
    // Write git ops stay at full
    expect(tools).not.toContain('git_commit');
    expect(tools).not.toContain('git_branch');
  });

  it('allows full models to use advanced tools', () => {
    const tools = getToolAllowlist('full');
    expect(tools).toContain('batch_patch');
    expect(tools).toContain('start_process');
    expect(tools).toContain('task');
    expect(tools).toContain('batch_task');
    expect(tools).toContain('check_subagent');
    expect(tools).toContain('list_subagents');
    expect(tools).toContain('websearch');
    expect(tools).toContain('memory_store');
    expect(tools).toContain('memory_recall');
  });

  it('includes git write ops, checkpoints, skill, and MCP discovery at full tier', () => {
    const tools = getToolAllowlist('full');
    expect(tools).toContain('git_commit');
    expect(tools).toContain('git_branch');
    expect(tools).toContain('create_checkpoint');
    expect(tools).toContain('undo_checkpoint');
    expect(tools).toContain('skill');
    expect(tools).toContain('search_mcp_tools');
    expect(tools).toContain('glob');
  });

  it('allows cloud models to use LSP and web tools', () => {
    const tools = getToolAllowlist('cloud');
    expect(tools).toContain('lsp');
    expect(tools).toContain('websearch');
    expect(tools).toContain('webfetch');
    expect(tools).toContain('batch_patch');
    expect(tools).toContain('batch_task');
    expect(tools).toContain('check_subagent');
    expect(tools).toContain('list_subagents');
    expect(tools).toContain('memory_store');
    expect(tools).toContain('memory_recall');
  });
});

describe('getOutputCapForModel', () => {
  it('returns 15000 by default for missing or unknown models', () => {
    expect(getOutputCapForModel(undefined)).toBe(15000);
    expect(getOutputCapForModel('')).toBe(15000);
    expect(getOutputCapForModel('unknown-local-model')).toBe(15000);
  });

  it('returns 30000 for cloud provider slugs', () => {
    expect(getOutputCapForModel('openai:gpt-4o')).toBe(30000);
    expect(getOutputCapForModel('anthropic/claude-3-5-sonnet')).toBe(30000);
    expect(getOutputCapForModel('google/gemini-1.5-pro')).toBe(30000);
  });

  it('returns 30000 for known cloud model names without provider slug', () => {
    expect(getOutputCapForModel('claude-3-5-sonnet')).toBe(30000);
    expect(getOutputCapForModel('gpt-4o')).toBe(30000);
    expect(getOutputCapForModel('gemini-2-flash')).toBe(30000);
  });

  it('returns 30000 for large-context local models (>=128K)', () => {
    expect(getOutputCapForModel('llama-3.1-70b-128k')).toBe(30000);
    expect(getOutputCapForModel('custom-local-128k-instruct')).toBe(30000);
  });

  it('returns 15000 for small-context local models', () => {
    expect(getOutputCapForModel('phi-4')).toBe(15000);
    expect(getOutputCapForModel('qwen2.5-7b-32k')).toBe(15000);
  });
});

describe('filterToolsByModel', () => {
  function makeTool(name: string) {
    return {
      type: 'function' as const,
      function: {
        name,
        description: `tool ${name}`,
      },
    };
  }

  it('removes edit_file for a 3B model', () => {
    const tools = [
      makeTool('read_file'),
      makeTool('edit_file'),
      makeTool('batch_patch'),
    ];
    const filtered = filterToolsByModel(tools, { parameters: '3B' });
    expect(filtered.map((t) => t.function.name)).toEqual(['read_file']);
  });

  it('keeps advanced tools for a 32B model', () => {
    const tools = [
      makeTool('edit_file'),
      makeTool('run_command'),
      makeTool('batch_patch'),
      makeTool('lsp'),
    ];
    const filtered = filterToolsByModel(tools, { parameters: '32B' });
    expect(filtered.map((t) => t.function.name)).toEqual([
      'edit_file',
      'run_command',
      'batch_patch',
    ]);
  });

  it('keeps all tools for a cloud model', () => {
    const tools = [makeTool('lsp'), makeTool('websearch'), makeTool('task')];
    const filtered = filterToolsByModel(tools, {
      provider: 'openai',
      model: 'gpt-4o',
    });
    expect(filtered.map((t) => t.function.name)).toEqual([
      'lsp',
      'websearch',
      'task',
    ]);
  });
});
