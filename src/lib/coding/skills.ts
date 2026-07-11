export interface Skill {
  id: string;
  name: string;
  description: string;
  content: string;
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

function deriveSkillId(skillPath: string): string {
  const normalized = skillPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return normalized;
  const file = segments[segments.length - 1];
  if (!/\.md$/i.test(file)) return file;
  // A bare SKILL.md / .SKILL.md file (no descriptive prefix in the filename)
  // means the skill lives in its own directory — the id is the directory
  // name. This matches the Rust loader (skill_meta) and the layout produced
  // by NewSkillDialog and add_global_skill_to_project
  // (.openllm/skills/<name>/SKILL.md). Without this, every subdir skill
  // collapses to the id "SKILL" and collides with every other one.
  if (/^(\.SKILL)?\.md$/i.test(file) && segments.length >= 2) {
    return segments[segments.length - 2];
  }
  // Otherwise the id is the filename without the .md / .SKILL.md extension
  // (e.g. python.md → "python", react.SKILL.md → "react").
  return file.replace(/(\.SKILL)?\.md$/i, '');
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

    for (const pattern of patterns) {
      const matches = await tauri.globSearch(options.workspaceRoot, pattern);
      for (const match of matches) {
        if (!seenPaths.has(match.path)) {
          seenPaths.add(match.path);
          skillPaths.push(match.path);
        }
      }
    }

    return Promise.all(
      skillPaths.map((skillPath) => loadSkill(skillPath, options.workspaceRoot)),
    );
  }

  if (!isNode()) {
    return [];
  }

  const matches = await nodeDiscoverSkills(options.workspaceRoot, patterns);
  const seenPaths = new Set<string>();
  const skills: Skill[] = [];

  for (const match of matches) {
    if (seenPaths.has(match.absolutePath)) {
      continue;
    }
    seenPaths.add(match.absolutePath);
    skills.push(await loadSkill(match.absolutePath, options.workspaceRoot));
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

  return {
    id,
    name,
    description,
    content: body.trim(),
  };
}

export function formatSkillDefinitions(skills: Skill[]): string {
  if (skills.length === 0) {
    return '';
  }

  const lines: string[] = ['<skills>'];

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
