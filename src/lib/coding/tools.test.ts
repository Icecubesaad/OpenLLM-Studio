import { describe, it, expect } from 'vitest';
import { getToolDefinitionsForPrompt, formatToolsForOllama, MEMORY_TOOLS } from './tools';

describe('tool schema golden snapshots', () => {
  it('snapshots the tool definitions prompt block', () => {
    const prompt = getToolDefinitionsForPrompt();
    expect(prompt).toMatchSnapshot('tool-definitions-prompt');
  });

  it('snapshots the Ollama-formatted tool list', () => {
    const ollamaTools = formatToolsForOllama();
    expect(JSON.parse(ollamaTools)).toMatchSnapshot('ollama-tools');
  });

  it('snapshots memory tool names', () => {
    const names = MEMORY_TOOLS.map((t) => t.name).sort();
    expect(names).toMatchSnapshot('memory-tool-names');
  });
});
