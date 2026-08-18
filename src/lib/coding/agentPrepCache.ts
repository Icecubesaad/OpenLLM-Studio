/**
 * Short-lived caches for agent turn prep so multi-turn chat stays snappy.
 * Invalidate on workspace change or explicit clear.
 */

import type { ProjectContext } from './projectDetector';
import type { AgentMemory } from './memory';
import type { ProjectRules } from './rules';
import type { Skill } from './skills';
import type { EnvSnapshot } from './environment';

const TTL_MS = 30_000;

interface Timed<T> {
  value: T;
  fetchedAt: number;
  workspaceRoot: string;
}

function isFresh<T>(entry: Timed<T> | null | undefined, workspaceRoot: string): entry is Timed<T> {
  return Boolean(
    entry &&
      entry.workspaceRoot === workspaceRoot &&
      Date.now() - entry.fetchedAt < TTL_MS,
  );
}

let projectContextCache: Timed<ProjectContext> | null = null;
let memoryCache: Timed<AgentMemory> | null = null;
let rulesCache: Timed<ProjectRules> | null = null;
let skillsCache: Timed<Skill[]> | null = null;
let envCache: Timed<EnvSnapshot> | null = null;

function sameRoot(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const na = a.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const nb = b.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return na === nb;
}

export function clearAgentPrepCache(workspaceRoot?: string): void {
  if (!workspaceRoot) {
    projectContextCache = null;
    memoryCache = null;
    rulesCache = null;
    skillsCache = null;
    envCache = null;
    return;
  }
  if (sameRoot(projectContextCache?.workspaceRoot, workspaceRoot)) projectContextCache = null;
  if (sameRoot(memoryCache?.workspaceRoot, workspaceRoot)) memoryCache = null;
  if (sameRoot(rulesCache?.workspaceRoot, workspaceRoot)) rulesCache = null;
  if (sameRoot(skillsCache?.workspaceRoot, workspaceRoot)) skillsCache = null;
  if (sameRoot(envCache?.workspaceRoot, workspaceRoot)) envCache = null;
}

export async function getCachedOrLoad<T>(
  kind: 'projectContext' | 'memory' | 'rules' | 'skills' | 'env',
  workspaceRoot: string,
  loader: () => Promise<T>,
): Promise<T> {
  const map = {
    projectContext: () => projectContextCache as Timed<T> | null,
    memory: () => memoryCache as Timed<T> | null,
    rules: () => rulesCache as Timed<T> | null,
    skills: () => skillsCache as Timed<T> | null,
    env: () => envCache as Timed<T> | null,
  } as const;

  const existing = map[kind]();
  if (isFresh(existing, workspaceRoot)) {
    return existing.value;
  }

  const value = await loader();
  const timed: Timed<T> = { value, fetchedAt: Date.now(), workspaceRoot };
  switch (kind) {
    case 'projectContext':
      projectContextCache = timed as Timed<ProjectContext>;
      break;
    case 'memory':
      memoryCache = timed as Timed<AgentMemory>;
      break;
    case 'rules':
      rulesCache = timed as Timed<ProjectRules>;
      break;
    case 'skills':
      skillsCache = timed as Timed<Skill[]>;
      break;
    case 'env':
      envCache = timed as Timed<EnvSnapshot>;
      break;
  }
  return value;
}

/** Max chars per pinned context file injected into the prompt. */
export const MAX_PINNED_FILE_CHARS = 12_000;
/** Max number of pinned files fully injected per turn. */
export const MAX_PINNED_FILES = 6;

/** Fast skill discovery patterns — project OpenLLM skills only (hot path). */
export const FAST_SKILL_PATTERNS = [
  '.agents/skills/**/*.md',
  '.agents/skills/**/SKILL.md',
  '.agents/skills/**/*.SKILL.md',
  '.openllm/skills/**/*.md',
  '.openllm/skills/**/SKILL.md',
  '.openllm/skills/**/*.SKILL.md',
];
