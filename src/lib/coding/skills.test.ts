import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  deriveSkillId,
  discoverSkills,
  loadSkill,
  formatSkillDefinitions,
  loadSkillFromRaw,
  detectImplicitSkillMentions,
  formatImplicitSkillBlock,
  skillMcpServerDependencies,
} from './skills';

describe('skills', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'openllm-skills-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('discovers SKILL.md files and .openllm/skills/**/*.md', async () => {
    await mkdir(join(tempDir, '.openllm', 'skills'), { recursive: true });
    await mkdir(join(tempDir, 'docs'), { recursive: true });
    await mkdir(join(tempDir, 'node_modules'), { recursive: true });

    await writeFile(
      join(tempDir, '.openllm', 'skills', 'python.md'),
      '---\nname: Python Pro\ndescription: Write idiomatic Python.\n---\n\nUse type hints and list comprehensions.',
    );

    await writeFile(
      join(tempDir, 'docs', 'react.SKILL.md'),
      '---\nname: React Patterns\ndescription: Component guidance.\n---\n\nPrefer functional components.',
    );

    await writeFile(
      join(tempDir, 'node_modules', 'ignored.SKILL.md'),
      '---\nname: Ignored\n---\n\nShould not be discovered.',
    );

    const skills = await discoverSkills({ workspaceRoot: tempDir });
    const ids = skills.map((skill) => skill.id).sort();

    expect(ids).toEqual(['python', 'react']);
  });

  it('loads a skill with frontmatter', async () => {
    const skillPath = join(tempDir, 'testing.SKILL.md');
    await writeFile(
      skillPath,
      '---\nname: Testing Skill\ndescription: Guides writing tests.\n---\n\nAlways assert the expected behavior.',
    );

    const skill = await loadSkill(skillPath);

    expect(skill.id).toBe('testing');
    expect(skill.name).toBe('Testing Skill');
    expect(skill.description).toBe('Guides writing tests.');
    expect(skill.content).toBe('Always assert the expected behavior.');
  });

  it('falls back to headings and first paragraph when frontmatter is absent', async () => {
    const skillPath = join(tempDir, 'plain.md');
    await writeFile(
      skillPath,
      '# Plain Skill\n\nThis is the first paragraph.\n\nMore details follow.',
    );

    const skill = await loadSkill(skillPath);

    expect(skill.id).toBe('plain');
    expect(skill.name).toBe('Plain Skill');
    expect(skill.description).toBe('This is the first paragraph.');
    expect(skill.content).toContain('More details follow.');
  });

  it('formats skill definitions with usage instructions', () => {
    const result = formatSkillDefinitions([
      {
        id: 'a',
        name: 'Skill A',
        description: 'Does A.',
        content: 'Content A',
      },
      {
        id: 'b',
        name: 'Skill B',
        description: 'Does B.',
        content: 'Content B',
      },
    ]);

    expect(result).toContain('<skills>');
    expect(result).toContain('</skills>');
    expect(result).toMatch(/use the X skill|skill tool|skill_id/i);
    expect(result).toContain('## a');
    expect(result).toContain('Name: Skill A');
    expect(result).toContain('Description: Does A.');
    expect(result).toContain('Content A');
    expect(result).toContain('## b');
  });

  it('loadSkillFromRaw parses frontmatter', async () => {
    const skill = await loadSkillFromRaw(
      'api-conventions',
      '---\nname: API\ndescription: HTTP style.\n---\n\n# API\n\nBody here.',
    );
    expect(skill.id).toBe('api-conventions');
    expect(skill.name).toBe('API');
    expect(skill.description).toBe('HTTP style.');
    expect(skill.content).toContain('Body here');
  });

  it('returns an empty string when formatting no skills', () => {
    expect(formatSkillDefinitions([])).toBe('');
  });

  it('parses Codex-parity frontmatter: short-description, policy, dependencies', async () => {
    const skillPath = join(tempDir, 'codex-style/SKILL.md');
    await mkdir(join(tempDir, 'codex-style'), { recursive: true });
    await writeFile(
      skillPath,
      [
        '---',
        'name: Codex Style',
        'description: Matches the Codex skill schema.',
        'metadata:',
        '  short-description: Short blurb.',
        'policy:',
        '  allow-implicit-invocation: false',
        'dependencies:',
        '  tools:',
        '    - type: mcp',
        '      value: filesystem',
        '      description: Read and write files',
        '      transport: stdio',
        '---',
        '',
        '# Codex Style',
        '',
        'Body.',
      ].join('\n'),
    );

    const skill = await loadSkill(skillPath);
    expect(skill.shortDescription).toBe('Short blurb.');
    expect(skill.allowImplicitInvocation).toBe(false);
    expect(skill.dependencies).toEqual([
      {
        type: 'mcp',
        value: 'filesystem',
        description: 'Read and write files',
        transport: 'stdio',
      },
    ]);
  });

  it('defaults allowImplicitInvocation to true when policy is absent', async () => {
    const skill = await loadSkillFromRaw(
      'implicit',
      '---\nname: Implicit\ndescription: No policy.\n---\n\nBody.',
    );
    expect(skill.allowImplicitInvocation).toBe(true);
  });

  it('accepts flat kebab-case short-description and allow-implicit-invocation', async () => {
    const skill = await loadSkillFromRaw(
      'flat',
      '---\nname: Flat\ndescription: Flat keys.\nshort-description: Flat blurb.\nallow-implicit-invocation: false\n---\n\nBody.',
    );
    expect(skill.shortDescription).toBe('Flat blurb.');
    expect(skill.allowImplicitInvocation).toBe(false);
  });

  it('detects skills mentioned by name in plain text', () => {
    const skills = [
      { id: 'code-review', name: 'Code Review', description: 'd', content: 'c', allowImplicitInvocation: true },
      { id: 'api-conventions', name: 'API Conventions', description: 'd', content: 'c', allowImplicitInvocation: true },
    ];

    const hits = detectImplicitSkillMentions('please do a code review of the diff', skills);
    expect(hits.map((s) => s.id)).toEqual(['code-review']);
  });

  it('does not match skill names inside other words', () => {
    const skills = [
      { id: 'code', name: 'Code', description: 'd', content: 'c', allowImplicitInvocation: true },
    ];
    expect(detectImplicitSkillMentions('look at the codebase for this', skills)).toHaveLength(0);
    expect(detectImplicitSkillMentions('write code now', skills)).toHaveLength(1);
  });

  it('respects allow-implicit-invocation: false', () => {
    const skills = [
      { id: 'locked', name: 'Locked Skill', description: 'd', content: 'c', allowImplicitInvocation: false },
    ];
    expect(detectImplicitSkillMentions('please use the Locked Skill', skills)).toHaveLength(0);
  });

  it('does not double-inject skills already selected via /skills "<id>"', () => {
    const skills = [
      { id: 'code-review', name: 'Code Review', description: 'd', content: 'c', allowImplicitInvocation: true },
    ];
    expect(detectImplicitSkillMentions('[Using Skill: Code Review]\n\nApply it.', skills)).toHaveLength(0);
  });

  it('formats an implicit-invocation block with full skill content', () => {
    const block = formatImplicitSkillBlock([
      { id: 'code-review', name: 'Code Review', description: 'd', content: 'Review every diff line.', allowImplicitInvocation: true },
    ]);
    expect(block).toContain('<implicitly_invoked_skills>');
    expect(block).toContain('<skill name="Code Review">');
    expect(block).toContain('Review every diff line.');
    expect(block).toContain('</implicitly_invoked_skills>');
  });

  it('extracts MCP server names from skill dependencies', () => {
    const deps = skillMcpServerDependencies([
      {
        id: 'a',
        name: 'A',
        description: 'd',
        content: 'c',
        dependencies: [
          { type: 'mcp', value: 'filesystem', transport: 'stdio' },
          { type: 'tool', value: 'github' },
        ],
      },
      {
        id: 'b',
        name: 'B',
        description: 'd',
        content: 'c',
        dependencies: [
          { type: 'mcp', value: 'filesystem' },
          { type: 'tool', value: 'not-mcp', transport: 'http' },
        ],
      },
    ]);
    expect(deps).toEqual(['filesystem']);
  });

  it('deriveSkillId uses parent folder for SKILL.md (not the bare filename)', () => {
    expect(deriveSkillId('.openllm/skills/api-conventions/SKILL.md')).toBe('api-conventions');
    expect(deriveSkillId('.openllm/skills/foo/skill.md')).toBe('foo');
    expect(deriveSkillId('docs/react.SKILL.md')).toBe('react');
    expect(deriveSkillId('.openllm/skills/python.md')).toBe('python');
  });

  it('discovers NewSkillDialog layout: .openllm/skills/<id>/SKILL.md', async () => {
    await mkdir(join(tempDir, '.openllm', 'skills', 'api-conventions'), { recursive: true });
    await writeFile(
      join(tempDir, '.openllm', 'skills', 'api-conventions', 'SKILL.md'),
      '---\nname: API Conventions\ndescription: HTTP handler style.\n---\n\nUse consistent error shapes.',
    );

    const skills = await discoverSkills({ workspaceRoot: tempDir });
    const api = skills.find((s) => s.id === 'api-conventions');
    expect(api).toBeDefined();
    expect(api?.name).toBe('API Conventions');
    expect(api?.description).toContain('HTTP handler');
  });

  it('uses custom patterns when provided', async () => {
    await mkdir(join(tempDir, 'custom'), { recursive: true });
    await writeFile(
      join(tempDir, 'custom', 'note.skill.md'),
      '---\nname: Custom Note\n---\n\nCustom content.',
    );

    const skills = await discoverSkills({
      workspaceRoot: tempDir,
      patterns: ['custom/**/*.skill.md'],
    });

    expect(skills).toHaveLength(1);
    expect(skills[0].id).toBe('note');
  });
});
