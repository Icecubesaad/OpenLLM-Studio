import { describe, it, expect, vi } from 'vitest';
import type { FileNode } from './types';
import {
  parseAgentMarkdown,
  parseSimpleYaml,
  extractFrontmatter,
  permissionsToAllowedTools,
  toAgentDefinition,
  loadCustomAgents,
  STUCK_SCORE_THRESHOLD,
} from './agentsConfig';

describe('extractFrontmatter', () => {
  it('extracts yaml frontmatter and body', () => {
    const input = '---\nname: Test Agent\n---\n# Prompt\nBe helpful.';
    const r = extractFrontmatter(input);
    expect(r.frontmatter.trim()).toBe('name: Test Agent');
    expect(r.body.trim()).toBe('# Prompt\nBe helpful.');
  });

  it('returns empty frontmatter when no delimiters', () => {
    const input = '# Prompt\nBe helpful.';
    const r = extractFrontmatter(input);
    expect(r.frontmatter).toBe('');
    expect(r.body.trim()).toBe('# Prompt\nBe helpful.');
  });

  it('returns empty frontmatter when closing delimiter is missing', () => {
    const input = '---\nname: Test Agent\n# Prompt';
    const r = extractFrontmatter(input);
    expect(r.frontmatter).toBe('');
    expect(r.body).toBe(input);
  });
});

describe('parseSimpleYaml', () => {
  it('parses flat key-value pairs', () => {
    const yaml = 'name: My Agent\ndescription: Does things\nmodel: anthropic/claude-sonnet-4';
    const r = parseSimpleYaml(yaml);
    expect(r).toEqual({
      name: 'My Agent',
      description: 'Does things',
      model: 'anthropic/claude-sonnet-4',
    });
  });

  it('parses one nested object', () => {
    const yaml = 'name: My Agent\npermissions:\n  edit: allow\n  bash: deny\n  web: ask';
    const r = parseSimpleYaml(yaml);
    expect(r).toEqual({
      name: 'My Agent',
      permissions: { edit: 'allow', bash: 'deny', web: 'ask' },
    });
  });

  it('ignores comments and blank lines', () => {
    const yaml = '# header\nname: Agent\n\ndescription: Hello';
    const r = parseSimpleYaml(yaml);
    expect(r.name).toBe('Agent');
    expect(r.description).toBe('Hello');
  });

  it('handles windows line endings', () => {
    const yaml = 'name: Agent\r\ndescription: Hello\r\n';
    const r = parseSimpleYaml(yaml);
    expect(r.name).toBe('Agent');
    expect(r.description).toBe('Hello');
  });
});

describe('parseAgentMarkdown', () => {
  it('parses a full agent markdown file', () => {
    const content = `---
name: reviewer
description: Code review agent
model: openai/gpt-4.1-mini
permissions:
  edit: deny
  bash: deny
  web: allow
---
You are a careful code reviewer. Focus on bugs and style issues.`;

    const r = parseAgentMarkdown('reviewer', content);
    expect(r.name).toBe('reviewer');
    expect(r.description).toBe('Code review agent');
    expect(r.model).toBe('openai/gpt-4.1-mini');
    expect(r.prompt).toBe('You are a careful code reviewer. Focus on bugs and style issues.');
    expect(r.permissions).toEqual({ edit: 'deny', bash: 'deny', web: 'allow' });
  });

  it('falls back to filename and body preview when frontmatter is missing', () => {
    const content = 'You are a helpful agent.';
    const r = parseAgentMarkdown('helper', content);
    expect(r.name).toBe('helper');
    expect(r.description).toBe('You are a helpful agent.');
    expect(r.prompt).toBe('You are a helpful agent.');
    expect(r.permissions).toEqual({ edit: 'deny', bash: 'deny', web: 'deny' });
  });

  it('defaults invalid permissions to deny', () => {
    const content = `---
permissions:
  edit: maybe
  bash: allow
---
Do work.`;
    const r = parseAgentMarkdown('unsafe', content);
    expect(r.permissions.edit).toBe('deny');
    expect(r.permissions.bash).toBe('allow');
  });
});

describe('permissionsToAllowedTools', () => {
  it('gives read tools by default', () => {
    const r = permissionsToAllowedTools({ edit: 'deny', bash: 'deny', web: 'deny' });
    expect(r).toContain('read_file');
    expect(r).toContain('list_directory');
    expect(r).not.toContain('write_file');
    expect(r).not.toContain('run_command');
    expect(r).not.toContain('webfetch');
  });

  it('includes edit tools when edit is allowed', () => {
    const r = permissionsToAllowedTools({ edit: 'allow', bash: 'deny', web: 'deny' });
    expect(r).toContain('write_file');
    expect(r).toContain('edit_file');
    expect(r).toContain('apply_patch');
    expect(r).not.toContain('run_command');
  });

  it('includes bash tools when bash is allowed', () => {
    const r = permissionsToAllowedTools({ edit: 'deny', bash: 'allow', web: 'deny' });
    expect(r).toContain('run_command');
    expect(r).toContain('run_tests');
    expect(r).not.toContain('write_file');
  });

  it('includes web tools when web is allowed', () => {
    const r = permissionsToAllowedTools({ edit: 'deny', bash: 'deny', web: 'allow' });
    expect(r).toContain('webfetch');
    expect(r).toContain('websearch');
    expect(r).not.toContain('write_file');
  });

  it('treats ask as deny for subagent tooling', () => {
    const r = permissionsToAllowedTools({ edit: 'ask', bash: 'ask', web: 'ask' });
    expect(r).not.toContain('write_file');
    expect(r).not.toContain('run_command');
    expect(r).not.toContain('webfetch');
  });
});

describe('toAgentDefinition', () => {
  it('converts AgentConfig to AgentDefinition', () => {
    const config = parseAgentMarkdown('reviewer', `---
name: reviewer
description: Review code
permissions:
  edit: allow
  bash: deny
  web: allow
---
Review code carefully.`);
    const def = toAgentDefinition(config);
    expect(def.name).toBe('reviewer');
    expect(def.mode).toBe('sub');
    expect(def.displayName).toBe('reviewer');
    expect(def.description).toBe('Review code');
    expect(def.systemPrompt).toBe('Review code carefully.');
    expect(def.maxTurns).toBe(25);
    expect(Array.isArray(def.allowedTools)).toBe(true);
    expect(def.allowedTools).toContain('write_file');
    expect(def.allowedTools).not.toContain('run_command');
    expect(def.allowedTools).toContain('webfetch');
  });
});

describe('loadCustomAgents', () => {
  it('returns empty array when directory read fails', async () => {
    const listFiles = vi.fn().mockRejectedValue(new Error('no dir'));
    const readFile = vi.fn();
    const r = await loadCustomAgents('/workspace', { listFiles, readFile });
    expect(r).toEqual([]);
    expect(readFile).not.toHaveBeenCalled();
  });

  it('loads markdown files and skips non-markdown files', async () => {
    const nodes: FileNode[] = [
      { name: 'reviewer.md', path: '.openllm/agents/reviewer.md', type: 'file' },
      { name: 'README.txt', path: '.openllm/agents/README.txt', type: 'file' },
      { name: 'nested', path: '.openllm/agents/nested', type: 'directory' },
    ];
    const listFiles = vi.fn().mockResolvedValue(nodes);
    const readFile = vi.fn().mockImplementation((path: string) => {
      if (path.includes('reviewer.md')) {
        return Promise.resolve('---\nname: reviewer\ndescription: Code reviewer\npermissions:\n  edit: deny\n  bash: deny\n  web: allow\n---\nReview code.');
      }
      return Promise.resolve('');
    });

    const r = await loadCustomAgents('/workspace', { listFiles, readFile });
    expect(r).toHaveLength(1);
    expect(r[0].name).toBe('reviewer');
    expect(r[0].description).toBe('Code reviewer');
    expect(readFile).toHaveBeenCalledWith('.openllm/agents/reviewer.md', '/workspace');
  });

  it('skips unreadable markdown files', async () => {
    const nodes: FileNode[] = [
      { name: 'broken.md', path: '.openllm/agents/broken.md', type: 'file' },
    ];
    const listFiles = vi.fn().mockResolvedValue(nodes);
    const readFile = vi.fn().mockRejectedValue(new Error('read failed'));
    const r = await loadCustomAgents('/workspace', { listFiles, readFile });
    expect(r).toEqual([]);
  });
});
