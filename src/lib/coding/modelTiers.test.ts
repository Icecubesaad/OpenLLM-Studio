import { describe, expect, it } from 'vitest';
import {
  filterToolsByModel,
  getToolAllowlist,
  inferModelTier,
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
    expect(tools).not.toContain('batch_patch');
  });

  it('allows full models to use advanced tools', () => {
    const tools = getToolAllowlist('full');
    expect(tools).toContain('batch_patch');
    expect(tools).toContain('start_process');
    expect(tools).toContain('task');
    expect(tools).toContain('websearch');
  });

  it('allows cloud models to use LSP and web tools', () => {
    const tools = getToolAllowlist('cloud');
    expect(tools).toContain('lsp');
    expect(tools).toContain('websearch');
    expect(tools).toContain('webfetch');
    expect(tools).toContain('batch_patch');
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
