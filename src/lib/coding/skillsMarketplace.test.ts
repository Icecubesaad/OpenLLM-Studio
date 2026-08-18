import { describe, it, expect } from 'vitest';
import {
  listRemoteSkills,
  installRemoteSkill,
  parseSkillsLock,
  serializeSkillsLock,
  type MarketplaceFs,
} from './skillsMarketplace';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status });
}

/** Fake GitHub: a repo whose tree lists files and whose raw endpoint serves them. */
function fakeGithub(tree: Array<{ path: string; type: string }>, contents: Record<string, string>) {
  return async (url: string): Promise<Response> => {
    if (url.includes('/git/trees/')) {
      return jsonResponse({ tree });
    }
    if (url.includes('raw.githubusercontent.com')) {
      // https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path…>
      const path = decodeURIComponent(url.split('/').slice(6).join('/'));
      if (path in contents) return textResponse(contents[path]);
      return textResponse('not found', 404);
    }
    return textResponse('unexpected url: ' + url, 500);
  };
}

function memoryFs(): MarketplaceFs & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async read(path: string) {
      if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
      return files.get(path) as string;
    },
    async write(path: string, content: string) {
      files.set(path, content);
    },
  };
}

const TREE = [
  { path: 'skills/code-review/SKILL.md', type: 'blob' },
  { path: 'skills/code-review/guidance.md', type: 'blob' },
  { path: 'skills/api-conventions/SKILL.md', type: 'blob' },
  { path: 'README.md', type: 'blob' },
];

describe('skillsMarketplace', () => {
  it('lists every skill directory in the repo, ignoring non-skill files', async () => {
    const fetchImpl = fakeGithub(TREE, {});
    const skills = await listRemoteSkills({ owner: 'acme', repo: 'skills' }, fetchImpl);
    expect(skills).toEqual([
      { name: 'api-conventions', skillPath: 'skills/api-conventions/SKILL.md' },
      { name: 'code-review', skillPath: 'skills/code-review/SKILL.md' },
    ]);
  });

  it('throws a readable error when the repo cannot be listed', async () => {
    const fetchImpl = async () => jsonResponse({ message: 'Not Found' }, 404);
    await expect(
      listRemoteSkills({ owner: 'acme', repo: 'missing' }, fetchImpl),
    ).rejects.toThrow(/GitHub API 404/);
  });

  it('installs a skill into .agents/skills/<name> and records it in skills-lock.json', async () => {
    const fs = memoryFs();
    const contents = {
      'skills/code-review/SKILL.md': '---\nname: Code Review\ndescription: Review a diff\n---\n\nBody.\n',
      'skills/code-review/guidance.md': 'Checklist.\n',
    };
    const fetchImpl = fakeGithub(TREE, contents);

    const name = await installRemoteSkill(
      { owner: 'acme', repo: 'skills' },
      'skills/code-review/SKILL.md',
      '/workspace',
      fs,
      fetchImpl,
    );

    expect(name).toBe('code-review');
    expect(fs.files.get('.agents/skills/code-review/SKILL.md')).toContain('name: Code Review');
    expect(fs.files.get('.agents/skills/code-review/guidance.md')).toBe('Checklist.\n');

    const lock = parseSkillsLock(fs.files.get('skills-lock.json'));
    expect(lock.skills['code-review']).toMatchObject({
      source: 'acme/skills',
      sourceType: 'github',
      skillPath: 'skills/code-review/SKILL.md',
    });
    // sha256 of the SKILL.md body (the lockfile hash must be non-empty).
    expect(lock.skills['code-review'].computedHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('preserves existing lockfile entries when installing another skill', async () => {
    const fs = memoryFs();
    fs.files.set(
      'skills-lock.json',
      serializeSkillsLock({
        version: 1,
        skills: {
          'existing': {
            source: 'other/owner',
            sourceType: 'github',
            skillPath: 'skills/existing/SKILL.md',
            computedHash: 'a'.repeat(64),
          },
        },
      }),
    );
    const contents = { 'skills/api-conventions/SKILL.md': '---\nname: API\ndescription: d\n---\n\nBody.\n' };
    const fetchImpl = fakeGithub(TREE, contents);

    await installRemoteSkill(
      { owner: 'acme', repo: 'skills' },
      'skills/api-conventions/SKILL.md',
      '/workspace',
      fs,
      fetchImpl,
    );

    const lock = parseSkillsLock(fs.files.get('skills-lock.json'));
    expect(Object.keys(lock.skills).sort()).toEqual(['api-conventions', 'existing']);
  });

  it('rejects a skill path that is not a SKILL.md', async () => {
    const fs = memoryFs();
    await expect(
      installRemoteSkill({ owner: 'acme', repo: 'skills' }, 'skills/code-review/guidance.md', '/workspace', fs, fakeGithub(TREE, {})),
    ).rejects.toThrow(/Invalid skill path/);
  });
});
