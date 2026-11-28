import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  resolveProjectRules,
  buildRulesBlock,
  type ProjectRules,
} from './rules';

describe('resolveProjectRules', () => {
  let tmpDir: string;
  const originalHome = process.env.HOME;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rules-test-'));
    process.env.HOME = tmpDir;
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    process.env.HOME = originalHome;
  });

  async function writeRel(file: string, content: string): Promise<void> {
    const full = path.join(tmpDir, file);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf-8');
  }

  it('returns empty rules when no files exist', async () => {
    const result = await resolveProjectRules(tmpDir);
    expect(result.workspaceRules).toBe('');
    expect(result.globalRules).toBe('');
    expect(result.truncated).toBe(false);
    expect(result.tokenBudget).toBe(4000);
  });

  it('prefers .openllm/AGENTS.md over other workspace files', async () => {
    await writeRel('.openllm/AGENTS.md', 'agents-pref');
    await writeRel('.openllm/CLAUDE.md', 'claude-fallback');
    await writeRel('AGENTS.md', 'root-agents');

    const result = await resolveProjectRules(tmpDir);
    expect(result.workspaceRules).toBe('agents-pref');
    expect(result.truncated).toBe(false);
  });

  it('falls back to .openllm/CLAUDE.md when AGENTS.md is missing', async () => {
    await writeRel('.openllm/CLAUDE.md', 'claude-pref');

    const result = await resolveProjectRules(tmpDir);
    expect(result.workspaceRules).toBe('claude-pref');
  });

  it('falls back to workspace-root AGENTS.md', async () => {
    await writeRel('AGENTS.md', 'root-agents');

    const result = await resolveProjectRules(tmpDir);
    expect(result.workspaceRules).toBe('root-agents');
  });

  it('falls back to workspace-root CLAUDE.md as last resort', async () => {
    await writeRel('CLAUDE.md', 'root-claude');

    const result = await resolveProjectRules(tmpDir);
    expect(result.workspaceRules).toBe('root-claude');
  });

  it('loads global rules from an explicit path', async () => {
    const globalPath = path.join(tmpDir, 'custom-global.md');
    await fs.writeFile(globalPath, 'global-content', 'utf-8');

    const result = await resolveProjectRules(tmpDir, { globalRulesPath: globalPath });
    expect(result.globalRules).toBe('global-content');
  });

  it('loads global rules from the default path', async () => {
    const globalDir = path.join(tmpDir, '.config', 'openllm');
    await fs.mkdir(globalDir, { recursive: true });
    await fs.writeFile(path.join(globalDir, 'global-rules.md'), 'default-global', 'utf-8');

    const result = await resolveProjectRules(tmpDir);
    expect(result.globalRules).toBe('default-global');
  });

  it('truncates workspace rules first when the budget is exceeded', async () => {
    const workspace = 'a'.repeat(50);
    await writeRel('AGENTS.md', workspace);

    const result = await resolveProjectRules(tmpDir, { tokenBudget: 10 });
    expect(result.truncated).toBe(true);
    expect(result.workspaceRules.length).toBe(40);
    expect(result.globalRules).toBe('');
  });

  it('truncates global rules after workspace rules when still over budget', async () => {
    const workspace = 'a'.repeat(60);
    const global = 'b'.repeat(40);
    await writeRel('AGENTS.md', workspace);
    const globalPath = path.join(tmpDir, 'global.md');
    await fs.writeFile(globalPath, global, 'utf-8');

    const result = await resolveProjectRules(tmpDir, {
      tokenBudget: 10,
      globalRulesPath: globalPath,
    });
    expect(result.truncated).toBe(true);
    expect(result.workspaceRules).toBe('');
    expect(result.globalRules.length).toBe(20);
  });

  it('uses the supplied token budget in the result', async () => {
    const result = await resolveProjectRules(tmpDir, { tokenBudget: 100 });
    expect(result.tokenBudget).toBe(100);
  });
});

describe('buildRulesBlock', () => {
  it('renders global and workspace rules', () => {
    const rules: ProjectRules = {
      workspaceRules: 'workspace-line',
      globalRules: 'global-line',
      truncated: false,
      tokenBudget: 4000,
    };

    const block = buildRulesBlock(rules);
    expect(block).toContain('<project_rules>');
    expect(block).toContain('global-line');
    expect(block).toContain('workspace-line');
    expect(block).toContain('</project_rules>');
  });

  it('omits empty rule sections', () => {
    const rules: ProjectRules = {
      workspaceRules: 'only-workspace',
      globalRules: '',
      truncated: false,
      tokenBudget: 4000,
    };

    const block = buildRulesBlock(rules);
    expect(block).toContain('only-workspace');
    expect(block).not.toContain('\n\n\n');
  });

  it('appends a truncation note when truncated', () => {
    const rules: ProjectRules = {
      workspaceRules: 'w',
      globalRules: '',
      truncated: true,
      tokenBudget: 4000,
    };

    const block = buildRulesBlock(rules);
    expect(block).toContain('Note: project rules were truncated to fit the token budget.');
  });

  it('renders an empty ruleset cleanly', () => {
    const rules: ProjectRules = {
      workspaceRules: '',
      globalRules: '',
      truncated: false,
      tokenBudget: 4000,
    };

    const block = buildRulesBlock(rules);
    expect(block).toBe('<project_rules>\n</project_rules>');
  });
});
