/**
 * Remote skills marketplace (Codex `skills add` parity).
 *
 * Lists skills declared in a GitHub repo (any directory containing a
 * `SKILL.md`) and installs one into the project's `.agents/skills/<name>/`,
 * recording the source in `skills-lock.json` so the install is reproducible
 * and auditable. The app's existing project discovery (`skills.ts` scans
 * `.agents/skills`) picks the installed skill up with no further work.
 */

export interface RemoteSkillSource {
  owner: string;
  repo: string;
  /** Branch or ref to read from. Defaults to `main`. */
  branch?: string;
}

export interface RemoteSkillSummary {
  /** Skill directory name, e.g. `code-review`. */
  name: string;
  /** Repo-relative path to the skill's SKILL.md. */
  skillPath: string;
}

export interface RemoteSkillFile {
  path: string;
  type: 'blob' | 'tree';
}

export interface MarketplaceFs {
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
}

/** Default workspace FS backed by the Tauri bridge. */
export function tauriWorkspaceFs(workspaceRoot: string): MarketplaceFs {
  return {
    async read(path: string): Promise<string> {
      const { readWorkspaceFile } = await import('./tauri');
      return readWorkspaceFile(path, workspaceRoot);
    },
    async write(path: string, content: string): Promise<void> {
      const { writeWorkspaceFile } = await import('./tauri');
      await writeWorkspaceFile(path, content, workspaceRoot);
    },
  };
}

const TREE_URL = (source: RemoteSkillSource, branch: string): string =>
  `https://api.github.com/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;

const RAW_URL = (source: RemoteSkillSource, branch: string, path: string): string =>
  `https://raw.githubusercontent.com/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/${encodeURIComponent(branch)}/${path}`;

const LOCK_PATH = 'skills-lock.json';
const SKILLS_DIR = '.agents/skills';
const MAX_SKILL_DEPTH = 3;

function isSkillFile(path: string): boolean {
  return /(^|\/)SKILL\.md$/i.test(path) || /(^|\/)skill\.md$/i.test(path);
}

async function fetchTree(
  source: RemoteSkillSource,
  fetchImpl: typeof fetch,
  branch: string,
): Promise<RemoteSkillFile[]> {
  const res = await fetchImpl(TREE_URL(source, branch));
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub API ${res.status} listing ${source.owner}/${source.repo}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
  const data = (await res.json()) as { tree?: Array<{ path?: string; type?: string }> };
  if (!Array.isArray(data.tree)) {
    throw new Error(`GitHub tree response for ${source.owner}/${source.repo} had no file list`);
  }
  return data.tree
    .filter((e): e is { path: string; type: string } => typeof e.path === 'string')
    .map((e) => ({ path: e.path, type: e.type === 'tree' ? 'tree' : 'blob' }));
}

/**
 * List the skills declared in a GitHub repo — every directory (up to
 * `MAX_SKILL_DEPTH` deep) containing a SKILL.md.
 */
export async function listRemoteSkills(
  source: RemoteSkillSource,
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteSkillSummary[]> {
  const branch = source.branch ?? 'main';
  const tree = await fetchTree(source, fetchImpl, branch);
  const dirs = new Set<string>();
  for (const file of tree) {
    if (file.type !== 'blob' || !isSkillFile(file.path)) continue;
    const parent = file.path.split('/').slice(0, -1).join('/');
    if (parent && parent.split('/').length <= MAX_SKILL_DEPTH) dirs.add(parent);
  }
  return Array.from(dirs)
    .sort()
    .map((dir) => ({
      name: dir.split('/').pop() as string,
      skillPath: `${dir}/SKILL.md`,
    }));
}

async function sha256Hex(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface SkillsLockFile {
  version: number;
  skills: Record<
    string,
    {
      source: string;
      sourceType: string;
      skillPath: string;
      computedHash: string;
    }
  >;
}

/** Parse a skills-lock.json, tolerating missing/invalid content. */
export function parseSkillsLock(raw: string | null | undefined): SkillsLockFile {
  if (!raw) return { version: 1, skills: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<SkillsLockFile>;
    const skills: SkillsLockFile['skills'] = {};
    if (parsed.skills && typeof parsed.skills === 'object') {
      for (const [name, entry] of Object.entries(parsed.skills)) {
        if (entry && typeof entry === 'object' && typeof entry.source === 'string') {
          skills[name] = {
            source: entry.source,
            sourceType: entry.sourceType ?? 'github',
            skillPath: entry.skillPath ?? '',
            computedHash: entry.computedHash ?? '',
          };
        }
      }
    }
    return { version: typeof parsed.version === 'number' ? parsed.version : 1, skills };
  } catch {
    return { version: 1, skills: {} };
  }
}

export function serializeSkillsLock(lock: SkillsLockFile): string {
  return JSON.stringify(lock, null, 2) + '\n';
}

/**
 * Install a skill from a GitHub repo into `.agents/skills/<name>/` and record
 * it in `skills-lock.json`. Returns the installed skill name.
 *
 * `fs` defaults to the Tauri workspace bridge; tests inject a fake.
 */
export async function installRemoteSkill(
  source: RemoteSkillSource,
  skillPath: string,
  workspaceRoot: string,
  fs: MarketplaceFs = tauriWorkspaceFs(workspaceRoot),
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!skillPath || !isSkillFile(skillPath)) {
    throw new Error(`Invalid skill path: ${skillPath} (expected a path to SKILL.md)`);
  }
  const branch = source.branch ?? 'main';
  const tree = await fetchTree(source, fetchImpl, branch);
  const prefix = skillPath.replace(/(^|\/)SKILL\.md$/i, '').replace(/(^|\/)skill\.md$/i, '');
  const files = tree.filter(
    (f) => f.type === 'blob' && f.path.startsWith(`${prefix}/`),
  );
  if (files.length === 0) {
    throw new Error(`No files found under ${prefix} in ${source.owner}/${source.repo}`);
  }

  const name = prefix.split('/').pop();
  if (!name) throw new Error(`Could not derive skill name from ${skillPath}`);
  const destDir = `${SKILLS_DIR}/${name}`;

  let computedHash = '';
  for (const file of files) {
    const rel = file.path.slice(prefix.length + 1);
    if (!rel) continue;
    const res = await fetchImpl(RAW_URL(source, branch, file.path));
    if (!res.ok) {
      throw new Error(`Failed to download ${file.path} (HTTP ${res.status})`);
    }
    const content = await res.text();
    await fs.write(`${destDir}/${rel}`, content);
    if (/^SKILL\.md$/i.test(rel)) {
      computedHash = await sha256Hex(content);
    }
  }

  // Update the lockfile: preserve any existing entries, add/overwrite this one.
  let lock: SkillsLockFile;
  try {
    lock = parseSkillsLock(await fs.read(LOCK_PATH));
  } catch {
    lock = { version: 1, skills: {} };
  }
  lock.skills[name] = {
    source: `${source.owner}/${source.repo}`,
    sourceType: 'github',
    skillPath,
    computedHash,
  };
  await fs.write(LOCK_PATH, serializeSkillsLock(lock));

  return name;
}
