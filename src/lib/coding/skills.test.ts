import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { discoverSkills, loadSkill, formatSkillDefinitions } from './skills';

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

  it('formats skill definitions', () => {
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
    expect(result).toContain('## a');
    expect(result).toContain('Name: Skill A');
    expect(result).toContain('Description: Does A.');
    expect(result).toContain('Content A');
    expect(result).toContain('## b');
  });

  it('returns an empty string when formatting no skills', () => {
    expect(formatSkillDefinitions([])).toBe('');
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
