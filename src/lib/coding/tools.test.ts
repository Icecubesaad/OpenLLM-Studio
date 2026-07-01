import { describe, it, expect, vi } from 'vitest';
import { getToolsForModel, CODING_TOOLS, getToolDefinitionsForPrompt, buildToolsSystemMessage } from './tools';

vi.mock('./tauri', () => ({
  mcpListTools: vi.fn().mockResolvedValue([]),
}));

function getNames(tools: unknown[]): string[] {
  return tools
    .map((t) => (t as { function: { name: string } }).function.name)
    .sort();
}

describe('getToolsForModel', () => {
  it('returns only read/search/list tools in plan mode', async () => {
    const tools = await getToolsForModel({ parameters: '32B' }, 'plan');
    expect(getNames(tools)).toEqual([
      'glob',
      'grep',
      'list_directory',
      'lsp',
      'read_file',
      'search_code',
    ]);
  });

  it('hides mutating tools for limited models', async () => {
    const tools = await getToolsForModel({ parameters: '3B' }, 'build');
    const names = getNames(tools);
    expect(names).toContain('read_file');
    expect(names).not.toContain('edit_file');
    expect(names).not.toContain('write_file');
    expect(names).not.toContain('run_command');
  });

  it('includes standard editing tools for 7-14B models', async () => {
    const tools = await getToolsForModel({ parameters: '7B' }, 'build');
    const names = getNames(tools);
    expect(names).toContain('read_file');
    expect(names).toContain('edit_file');
    expect(names).toContain('write_file');
    expect(names).toContain('run_command');
    expect(names).not.toContain('batch_patch');
  });

  it('includes advanced tools for 32B+ models', async () => {
    const tools = await getToolsForModel({ parameters: '32B' }, 'build');
    const names = getNames(tools);
    expect(names).toContain('edit_file');
    expect(names).toContain('batch_patch');
    expect(names).toContain('task');
  });

  it('treats auto mode like build mode', async () => {
    const autoTools = getNames(await getToolsForModel({ parameters: '7B' }, 'auto'));
    const buildTools = getNames(await getToolsForModel({ parameters: '7B' }, 'build'));
    expect(autoTools).toEqual(buildTools);
  });

  it('treats cloud models as having all tools', async () => {
    const tools = await getToolsForModel({ provider: 'openai', model: 'gpt-4o' }, 'build');
    const names = getNames(tools);
    expect(names).toContain('lsp');
    expect(names).toContain('glob');
    expect(names).toContain('task');
  });
});

describe('tool descriptions promote apply_patch for multi-hunk edits', () => {
  it('edit_file description says it is for single surgical edits only', () => {
    const editFile = CODING_TOOLS.find((t) => t.name === 'edit_file');
    expect(editFile).toBeDefined();
    expect(editFile!.description).toContain('ONLY for single');
    expect(editFile!.description.toLowerCase()).toContain('surgical');
    expect(editFile!.description.toLowerCase()).toContain('apply_patch');
  });

  it('apply_patch description says it is preferred for multi-hunk changes', () => {
    const applyPatch = CODING_TOOLS.find((t) => t.name === 'apply_patch');
    expect(applyPatch).toBeDefined();
    expect(applyPatch!.description).toContain('multi-hunk');
    expect(applyPatch!.description.toLowerCase()).toContain('prefer apply_patch');
  });

  it('edit_file system message description directs multi-hunk edits to apply_patch', () => {
    const editFile = CODING_TOOLS.find((t) => t.name === 'edit_file');
    expect(editFile!.systemMessageDescription!.prefix.toLowerCase()).toContain('apply_patch');
    expect(editFile!.systemMessageDescription!.prefix.toLowerCase()).toContain('multi-hunk');
  });

  it('apply_patch system message description says prefer apply_patch for multi-hunk edits', () => {
    const applyPatch = CODING_TOOLS.find((t) => t.name === 'apply_patch');
    expect(applyPatch!.systemMessageDescription!.prefix.toLowerCase()).toContain('prefer apply_patch');
    expect(applyPatch!.systemMessageDescription!.prefix.toLowerCase()).toContain('multi-hunk');
  });

  it('tool definitions prompt contains multi-hunk guidance', () => {
    const prompt = getToolDefinitionsForPrompt();
    expect(prompt.toLowerCase()).toContain('multi-hunk');
    expect(prompt.toLowerCase()).toContain('apply_patch');
  });

  it('compact tools system message contains edit tool guidance', () => {
    const message = buildToolsSystemMessage('/workspace/test');
    expect(message.toLowerCase()).toContain('apply_patch');
  });
});
