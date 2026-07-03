import { describe, it, expect, vi } from 'vitest';
import {
  getToolsForModel,
  CODING_TOOLS,
  getToolDefinitionsForPrompt,
  buildToolsSystemMessage,
  buildMcpToolsSystemMessage,
  MCP_PROGRESSIVE_DISCOVERY_THRESHOLD,
} from './tools';
import { mcpListTools } from './tauri';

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

describe('MCP progressive discovery', () => {
  it('exposes a search_mcp_tools meta-tool', () => {
    const tool = CODING_TOOLS.find((t) => t.name === 'search_mcp_tools');
    expect(tool).toBeDefined();
    expect(tool!.parameters.query).toEqual({
      type: 'string',
      required: true,
      description: 'keywords to search for',
    });
    expect(tool!.parameters.limit).toEqual({
      type: 'number',
      required: false,
      description: 'max results (default 10)',
    });
  });

  it('progressive discovery threshold is 30', () => {
    expect(MCP_PROGRESSIVE_DISCOVERY_THRESHOLD).toBe(30);
  });

  it('enumerates all MCP tools when count is at or below threshold', async () => {
    const tools = Array.from({ length: MCP_PROGRESSIVE_DISCOVERY_THRESHOLD }, (_, i) => ({
      server_name: 'server',
      tool_name: `tool_${i}`,
      namespaced_name: `mcp_server__tool_${i}`,
      description: `tool ${i}`,
      input_schema: {},
    }));
    vi.mocked(mcpListTools).mockResolvedValue(tools as never);
    const message = await buildMcpToolsSystemMessage();
    expect(message).toContain('# MCP Tools');
    expect(message).toContain('mcp_server__tool_0');
    expect(message).not.toContain('search_mcp_tools');
  });

  it('hides full MCP catalog and prompts for search_mcp_tools when above threshold', async () => {
    const tools = Array.from({ length: MCP_PROGRESSIVE_DISCOVERY_THRESHOLD + 1 }, (_, i) => ({
      server_name: 'server',
      tool_name: `tool_${i}`,
      namespaced_name: `mcp_server__tool_${i}`,
      description: `tool ${i}`,
      input_schema: {},
    }));
    vi.mocked(mcpListTools).mockResolvedValue(tools as never);
    const message = await buildMcpToolsSystemMessage();
    expect(message).toContain(`${MCP_PROGRESSIVE_DISCOVERY_THRESHOLD + 1} MCP tools available`);
    expect(message).toContain('search_mcp_tools');
    expect(message).not.toContain('mcp_server__tool_0');
  });
});
