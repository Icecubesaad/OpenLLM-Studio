export interface SkillDependency {
  type?: string;
  value?: string;
  description?: string;
  transport?: string;
  command?: string;
  url?: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  content: string;
  /** Codex parity: `metadata.short-description` (or flat `short-description`). */
  shortDescription?: string;
  /** Codex parity: `policy.allow-implicit-invocation`; defaults to true. */
  allowImplicitInvocation?: boolean;
  /** Codex parity: `dependencies.tools` — tools/servers this skill requires. */
  dependencies?: SkillDependency[];
}

export interface SkillDiscoveryOptions {
  workspaceRoot: string;
  patterns?: string[];
}

const DEFAULT_PATTERNS = ['**/*.SKILL.md', '.openllm/skills/**/*.md'];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  'coverage',
  '.cache',
  '.turbo',
  'out',
  'vendor',
  '.vscode',
  '.idea',
]);

import {
  isNode,
  join as pathJoin,
  resolve as pathResolve,
  relative as pathRelative,
  isAbsolute as pathIsAbsolute,
} from './path';

/** Detect Tauri shell without importing @tauri-apps (keeps unit tests mock-free). */
function isTauri(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as Window & {
    isTauri?: boolean;
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
  };
  // Tauri v2 sets `window.isTauri`; older/global builds may expose __TAURI_*.
  return (
    w.isTauri === true ||
    typeof w.__TAURI_INTERNALS__ !== 'undefined' ||
    typeof w.__TAURI__ !== 'undefined'
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchGlobSegment(name: string, pattern: string): boolean {
  const regex = new RegExp(
    `^${pattern.split('*').map(escapeRegex).join('.*')}$`,
  );
  return regex.test(name);
}

function matchGlobParts(segments: string[], parts: string[]): boolean {
  if (parts.length === 0) {
    return segments.length === 0;
  }

  const [part, ...remainingParts] = parts;

  if (part === '**') {
    for (let i = 0; i <= segments.length; i += 1) {
      if (matchGlobParts(segments.slice(i), remainingParts)) {
        return true;
      }
    }
    return false;
  }

  if (segments.length === 0) {
    return false;
  }

  const [segment, ...remainingSegments] = segments;

  if (!matchGlobSegment(segment, part)) {
    return false;
  }

  return matchGlobParts(remainingSegments, remainingParts);
}

function matchGlob(filePath: string, pattern: string): boolean {
  const normalizedPath = filePath.replace(/\\/g, '/');
  const normalizedPattern = pattern.replace(/\\/g, '/');
  return matchGlobParts(
    normalizedPath.split('/').filter(Boolean),
    normalizedPattern.split('/').filter(Boolean),
  );
}

/** Exported for unit tests — skill id from a workspace-relative path. */
export function deriveSkillId(skillPath: string): string {
  const normalized = skillPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return normalized;
  const file = segments[segments.length - 1];
  if (!/\.md$/i.test(file)) return file;
  // A bare SKILL.md / skill.md file means the skill lives in its own directory
  // — the id is the parent folder name. Layout from NewSkillDialog and
  // add_global_skill_to_project: .openllm/skills/<name>/SKILL.md
  //
  // Previous regex `/^(\.SKILL)?\.md$/` only matched ".md" or ".SKILL.md",
  // never "SKILL.md", so every skill collapsed to id "SKILL".
  if (/^skill\.md$/i.test(file) && segments.length >= 2) {
    return segments[segments.length - 2];
  }
  // Filename without .md / .SKILL.md / .skill.md extension
  // (e.g. python.md → "python", react.SKILL.md → "react").
  return file.replace(/(\.skill)?\.md$/i, '');
}

/** Known project skill directories (listed directly so gitignore/glob cannot hide them). */
const PROJECT_SKILL_DIRS = ['.agents/skills', '.openllm/skills', '.kimchi/skills'];

async function listProjectSkillPaths(
  workspaceRoot: string,
  listFiles: (dir: string, root: string) => Promise<Array<{ name: string; type?: string; path?: string }>>,
): Promise<string[]> {
  const paths: string[] = [];
  for (const base of PROJECT_SKILL_DIRS) {
    try {
      const entries = await listFiles(base, workspaceRoot);
      for (const entry of entries) {
        const isDir = entry.type === 'directory';
        if (isDir) {
          // Prefer SKILL.md; loadSkill will fail soft if missing and we skip.
          paths.push(`${base}/${entry.name}/SKILL.md`);
          paths.push(`${base}/${entry.name}/skill.md`);
        } else if (/\.md$/i.test(entry.name)) {
          paths.push(`${base}/${entry.name}`);
        }
      }
    } catch {
      // Directory does not exist yet — normal for fresh projects.
    }
  }
  return paths;
}

function parseFrontmatter(text: string): { frontmatter: Record<string, string>; body: string } {
  const match = text.match(/^---\s*?\n([\s\S]*?)\n---\s*?\n?([\s\S]*)$/);

  if (!match) {
    return { frontmatter: {}, body: text };
  }

  const frontmatter: Record<string, string> = {};
  const raw = match[1];

  for (const line of raw.split('\n')) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key) {
      frontmatter[key] = value;
    }
  }

  return { frontmatter, body: match[2] };
}

/**
 * Parse the Codex-parity fields out of a SKILL.md frontmatter block.
 *
 * Supports the canonical Codex shapes as well as flat lenient variants:
 * - `metadata.short-description` (nested) or `short-description` / `short_description`
 * - `policy.allow-implicit-invocation` (nested) or `allow-implicit-invocation`
 * - `dependencies.tools` as an indented list of `- type: mcp` maps
 *
 * Implemented with a small indentation-aware YAML-subset parser so no new
 * runtime dependency is needed (the codebase hand-rolls frontmatter parsing).
 */
function parseFrontmatterExtras(text: string): {
  shortDescription?: string;
  allowImplicitInvocation?: boolean;
  dependencies?: SkillDependency[];
} {
  const match = text.match(/^---\s*?\n([\s\S]*?)\n---/);
  if (!match) {
    return {};
  }

  const result: {
    shortDescription?: string;
    allowImplicitInvocation?: boolean;
    dependencies?: SkillDependency[];
  } = {};

  const sectionStack: string[] = [];
  let inTools = false;
  let currentTool: SkillDependency | null = null;
  const tools: SkillDependency[] = [];
  const nested: Record<string, string> = {}; // keys under metadata:/policy:

  const unquote = (value: string): string => {
    let v = value.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    return v;
  };

  for (const rawLine of match[1].split('\n')) {
    const line = rawLine.replace(/\t/g, '  ');
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.replace(/^\s+/, '').length;

    // Section headers at indent 0: `metadata:`, `policy:`, `dependencies:`.
    const sectionMatch = trimmed.match(/^([a-zA-Z][\w-]*):\s*$/);
    if (sectionMatch && indent === 0) {
      sectionStack.length = 0;
      sectionStack.push(sectionMatch[1]);
      inTools = false;
      currentTool = null;
      continue;
    }

    // dependencies.tools list item at indent 4: `- type: mcp`
    const listItemMatch = trimmed.match(/^-\s*([a-zA-Z][\w-]*):\s*(.*)$/);
    if (
      listItemMatch &&
      sectionStack[0] === 'dependencies' &&
      trimmed.startsWith('-') &&
      indent >= 4
    ) {
      inTools = true;
      currentTool = {};
      tools.push(currentTool);
      const [, key, value] = listItemMatch;
      (currentTool as Record<string, string>)[key] = unquote(value);
      continue;
    }

    // Key/value inside a list item (indent 6) or nested section (indent 2).
    const kvMatch = trimmed.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
    if (kvMatch) {
      const [, key, value] = kvMatch;
      if (inTools && currentTool) {
        (currentTool as Record<string, string>)[key] = unquote(value);
        continue;
      }
      if (sectionStack[0] === 'metadata' || sectionStack[0] === 'policy') {
        if (indent >= 2) {
          nested[`${sectionStack[0]}.${key}`] = unquote(value);
        }
        continue;
      }
      if (sectionStack[0] === 'dependencies' && key === 'tools' && indent >= 2) {
        // `tools:` — following list items populate `tools`.
        inTools = true;
        currentTool = null;
        continue;
      }
    }

    // Flat lenient variants at indent 0.
    if (indent === 0 && kvMatch) {
      const [, key, value] = kvMatch;
      if (key === 'short-description' || key === 'short_description') {
        result.shortDescription = unquote(value);
      } else if (key === 'allow-implicit-invocation' || key === 'allow_implicit_invocation') {
        result.allowImplicitInvocation = value.trim().toLowerCase() !== 'false';
      }
    }
  }

  // Nested metadata/policy values (indent-2 block form).
  if (nested['metadata.short-description'] !== undefined) {
    result.shortDescription = nested['metadata.short-description'];
  } else if (nested['metadata.short_description'] !== undefined) {
    result.shortDescription = nested['metadata.short_description'];
  }
  if (nested['policy.allow-implicit-invocation'] !== undefined) {
    result.allowImplicitInvocation =
      nested['policy.allow-implicit-invocation'].trim().toLowerCase() !== 'false';
  } else if (nested['policy.allow_implicit_invocation'] !== undefined) {
    result.allowImplicitInvocation =
      nested['policy.allow_implicit_invocation'].trim().toLowerCase() !== 'false';
  }

  if (tools.length > 0) {
    result.dependencies = tools.filter(
      (t) => t.type || t.value || t.description || t.transport || t.command || t.url,
    );
  }

  return result;
}

function extractHeading(body: string): string | null {
  const match = body.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : null;
}

function extractFirstParagraph(body: string): string | null {
  const lines = body.split('\n');
  const paragraphLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      if (paragraphLines.length > 0) {
        break;
      }
      continue;
    }
    paragraphLines.push(trimmed);
  }

  const paragraph = paragraphLines.join(' ').trim();
  return paragraph || null;
}

interface NodeSkillMatch {
  absolutePath: string;
  relativePath: string;
}

async function nodeDiscoverSkills(
  workspaceRoot: string,
  patterns: string[],
): Promise<NodeSkillMatch[]> {
  const fs = await import('node:fs/promises');

  const root = pathResolve(workspaceRoot);
  const results: NodeSkillMatch[] = [];

  async function walk(directory: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true, encoding: 'utf8' });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryName = String(entry.name);
      const fullPath = pathJoin(directory, entryName);

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entryName.toLowerCase())) {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        const relativePath = pathRelative(root, fullPath);
        if (patterns.some((pattern) => matchGlob(relativePath, pattern))) {
          results.push({ absolutePath: fullPath, relativePath });
        }
      }
    }
  }

  await walk(root);
  return results;
}

export async function discoverSkills(options: SkillDiscoveryOptions): Promise<Skill[]> {
  const patterns = options.patterns ?? DEFAULT_PATTERNS;

  if (isTauri()) {
    const tauri = await import('./tauri.ts');
    const seenPaths = new Set<string>();
    const skillPaths: string[] = [];

    // Always scan project skill dirs first. Glob can miss `.openllm/skills`
    // when gitignore excludes it; NewSkillDialog writes there.
    const projectPaths = await listProjectSkillPaths(
      options.workspaceRoot,
      (dir, root) => tauri.listWorkspaceFiles(dir, root),
    );
    for (const p of projectPaths) {
      const key = p.replace(/\\/g, '/').toLowerCase();
      if (!seenPaths.has(key)) {
        seenPaths.add(key);
        skillPaths.push(p);
      }
    }

    for (const pattern of patterns) {
      try {
        const matches = await tauri.globSearch(options.workspaceRoot, pattern);
        for (const match of matches) {
          const key = match.path.replace(/\\/g, '/').toLowerCase();
          if (!seenPaths.has(key)) {
            seenPaths.add(key);
            skillPaths.push(match.path);
          }
        }
      } catch {
        // Glob may fail on empty / invalid roots; keep project-dir results.
      }
    }

    const skills: Skill[] = [];
    const seenIds = new Set<string>();
    for (const skillPath of skillPaths) {
      try {
        const skill = await loadSkill(skillPath, options.workspaceRoot);
        // Prefer first path per id (canonical SKILL.md over skill.md).
        if (seenIds.has(skill.id)) continue;
        seenIds.add(skill.id);
        skills.push(skill);
      } catch {
        // Candidate path missing (e.g. skill.md when only SKILL.md exists).
      }
    }
    return skills;
  }

  if (!isNode()) {
    return [];
  }

  const matches = await nodeDiscoverSkills(options.workspaceRoot, patterns);
  const seenPaths = new Set<string>();
  const skills: Skill[] = [];
  const seenIds = new Set<string>();

  for (const match of matches) {
    if (seenPaths.has(match.absolutePath)) {
      continue;
    }
    seenPaths.add(match.absolutePath);
    try {
      const skill = await loadSkill(match.absolutePath, options.workspaceRoot);
      if (seenIds.has(skill.id)) continue;
      seenIds.add(skill.id);
      skills.push(skill);
    } catch {
      // skip unreadable
    }
  }

  return skills;
}

export async function loadSkill(skillPath: string, workspaceRoot?: string): Promise<Skill> {
  let raw: string;

  if (isTauri()) {
    const tauri = await import('./tauri.ts');
    raw = await tauri.readWorkspaceFile(skillPath, workspaceRoot ?? '');
  } else if (isNode()) {
    const fs = await import('node:fs/promises');

    const resolvedPath = pathIsAbsolute(skillPath)
      ? skillPath
      : pathJoin(workspaceRoot ?? '', skillPath);

    raw = await fs.readFile(resolvedPath, 'utf-8');
  } else {
    raw = '';
  }

  const id = deriveSkillId(skillPath);
  const { frontmatter, body } = parseFrontmatter(raw);
  const name = frontmatter.name ?? extractHeading(body) ?? id;
  const description = frontmatter.description ?? extractFirstParagraph(body) ?? '';

  const extras = parseFrontmatterExtras(raw);
  return {
    id,
    name,
    description,
    content: body.trim(),
    ...extras,
    // Codex default: skills may be implicitly invoked unless opted out.
    allowImplicitInvocation: extras.allowImplicitInvocation ?? true,
  };
}

/**
 * Detect skills the user mentioned by name/id in plain text (Codex-style
 * implicit invocation). Honors `allow-implicit-invocation: false` and skips
 * skills already explicitly selected via the `/skills "<id>"` path.
 */
export function detectImplicitSkillMentions(text: string, skills: Skill[]): Skill[] {
  const lower = text.toLowerCase();
  if (lower.includes('[using skill:')) {
    // The explicit /skills "<id>" path already injects the skill.
    return [];
  }

  const escapeRegex = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hasWord = (term: string): boolean => {
    if (!term) return false;
    return new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}($|[^a-z0-9])`).test(lower);
  };

  return skills.filter((s) => {
    if (s.allowImplicitInvocation === false) return false;
    const name = (s.name || '').toLowerCase();
    const id = (s.id || '').toLowerCase();
    // Don't re-inject when the message already carries an explicit reference.
    if (lower.includes(`/skills "${id}"`)) return false;
    return (name.length > 0 && hasWord(name)) || (id.length > 0 && hasWord(id));
  });
}

/**
 * Collect the MCP server names a set of skills depends on, so the app can
 * auto-start them before the turn (Codex parity: `dependencies.tools` with
 * `type: mcp` / `transport: mcp` and `value` = server name).
 */
export function skillMcpServerDependencies(skills: Skill[]): string[] {
  const servers = new Set<string>();
  for (const skill of skills) {
    for (const dep of skill.dependencies ?? []) {
      const type = (dep.type ?? '').toLowerCase();
      const transport = (dep.transport ?? '').toLowerCase();
      if ((type === 'mcp' || transport === 'mcp') && dep.value && dep.value.trim()) {
        servers.add(dep.value.trim());
      }
    }
  }
  return Array.from(servers);
}

/**
 * Render implicitly-invoked skills as a prompt block the model must follow.
 * The full SKILL.md body is included so the model does not need to call the
 * `skill` tool to see it.
 */
export function formatImplicitSkillBlock(skills: Skill[]): string {
  if (skills.length === 0) return '';
  const sections = skills.map(
    (s) => `<skill name="${s.name}">\n${s.content}\n</skill>`,
  );
  return [
    '<implicitly_invoked_skills>',
    'The user referenced the following skill(s) by name. Follow their instructions for this task.',
    '',
    ...sections,
    '</implicitly_invoked_skills>',
  ].join('\n');
}

export function formatSkillDefinitions(skills: Skill[]): string {
  if (skills.length === 0) {
    return '';
  }

  const lines: string[] = [
    '<skills>',
    'These are reusable procedures the user (or you) can invoke.',
    'When the user says "use the X skill", "with skill X", or a task clearly matches a skill description:',
    '1. Call the skill tool with skill_id set to that skill\'s id (e.g. skill_id: "api-conventions").',
    '2. Follow the returned guidance for the rest of the task.',
    'You may also call skill proactively when a skill description matches the user\'s request.',
    '',
  ];

  for (const skill of skills) {
    lines.push(`## ${skill.id}`);
    lines.push(`Name: ${skill.name}`);
    lines.push(`Description: ${skill.description}`);

    if (skill.content) {
      lines.push(skill.content);
    }

    lines.push('');
  }

  lines.push('</skills>');
  return lines.join('\n');
}

/**
 * Load project skills plus global OpenLLM skills for the agent catalog.
 * Project skills win on id collision. `disabledIds` are excluded.
 */
export async function loadAgentSkills(options: {
  workspaceRoot: string;
  disabledIds?: string[];
  patterns?: string[];
}): Promise<Skill[]> {
  const disabled = new Set(options.disabledIds ?? []);
  const byId = new Map<string, Skill>();

  // Global first, then project overrides.
  try {
    const { listGlobalSkills, readGlobalSkill } = await import('./tauri');
    const globals = await listGlobalSkills();
    for (const g of globals) {
      if (disabled.has(g.id)) continue;
      try {
        const raw = await readGlobalSkill(g.id);
        const loaded = await loadSkillFromRaw(g.id, raw);
        byId.set(loaded.id, loaded);
      } catch {
        // Metadata-only fallback if SKILL.md unreadable
        byId.set(g.id, {
          id: g.id,
          name: g.name,
          description: g.description,
          content: g.description || '',
        });
      }
    }
  } catch {
    // Browser/mock or Tauri unavailable — skip globals
  }

  try {
    const project = await discoverSkills({
      workspaceRoot: options.workspaceRoot,
      patterns: options.patterns,
    });
    for (const s of project) {
      if (disabled.has(s.id)) continue;
      byId.set(s.id, s);
    }
  } catch {
    // keep globals only
  }

  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/** Parse a skill from raw SKILL.md text with a known id. */
export async function loadSkillFromRaw(id: string, raw: string): Promise<Skill> {
  const { frontmatter, body } = parseFrontmatter(raw);
  const name = frontmatter.name ?? extractHeading(body) ?? id;
  const description = frontmatter.description ?? extractFirstParagraph(body) ?? '';
  const extras = parseFrontmatterExtras(raw);
  return {
    id,
    name,
    description,
    content: body.trim(),
    ...extras,
    allowImplicitInvocation: extras.allowImplicitInvocation ?? true,
  };
}
