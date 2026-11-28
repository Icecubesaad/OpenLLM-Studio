/**
 * MemoryStore — long-term agent memory with a per-repo knowledge graph and a
 * global user profile.
 *
 * The knowledge graph stores observations as facts with entity, relation, and
 * observation fields so the agent can recall structured preferences and
 * project facts across sessions.
 */

import { readWorkspaceFile, writeWorkspaceFile } from './tauri';
import { redactSecrets } from './safety';
import { isNode, join as pathJoin, dirname as pathDirname } from './path';

export interface MemoryFact {
  id: string;
  entity: string;
  relation: string;
  observation: string;
  tags: string[];
  timestamp: string;
}

export interface KnowledgeGraph {
  entities: Record<string, MemoryFact[]>;
}

export interface ProfileStore {
  [key: string]: unknown;
}

export interface MemoryDump {
  graph: KnowledgeGraph;
  profile: ProfileStore;
}

const MEMORY_PATH = '.openllm/memory.json';
const PROFILE_KEY = '~/.openllm/profile.json';

function isTauri(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return typeof (window as Window & { __TAURI__?: unknown }).__TAURI__ !== 'undefined';
}

async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
  if (isTauri()) {
    // In Tauri we do not have a global filesystem API here, so we keep the
    // store in memory. A future Tauri plugin can wire this to the app data dir.
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(path) : null;
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  if (!isNode()) {
    return fallback;
  }

  const [{ readFile, access }, { homedir }] = await Promise.all([
    import('node:fs/promises'),
    import('node:os'),
  ]);
  const resolved = path.startsWith('~')
    ? pathJoin(homedir(), path.slice(1))
    : path;
  try {
    await access(resolved);
    const raw = await readFile(resolved, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  const raw = JSON.stringify(value, null, 2) + '\n';

  if (isTauri()) {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(path, raw);
    }
    return;
  }

  if (!isNode()) {
    return;
  }

  const [{ writeFile, mkdir }, { homedir }] = await Promise.all([
    import('node:fs/promises'),
    import('node:os'),
  ]);
  const resolved = path.startsWith('~')
    ? pathJoin(homedir(), path.slice(1))
    : path;
  await mkdir(pathDirname(resolved), { recursive: true });
  await writeFile(resolved, raw, 'utf-8');
}

function generateId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/* ────────────────────────────────────────────────────────────
   Change notification
   ────────────────────────────────────────────────────────────
   The `memory_store` / `memory_forget` agent tools write the knowledge graph
   in `.openllm/memory.json`. The Memory inspector panel needs to reflect those
   writes as they happen, otherwise the agent's memory is invisible to the user.
   This is a tiny pub/sub (same pattern as the subagent activity registry) that
   is safe in Node (tests) and in the webview.
*/

const MEMORY_EVENT = 'openllm-memory-change';
let memoryTarget: EventTarget | null = null;

function getMemoryTarget(): EventTarget {
  if (!memoryTarget) {
    const ET = typeof window !== 'undefined' ? window.EventTarget : globalThis.EventTarget;
    memoryTarget = new ET();
  }
  return memoryTarget;
}

/** Notify subscribers that the knowledge graph changed. */
export function emitMemoryChange(): void {
  getMemoryTarget().dispatchEvent(new Event(MEMORY_EVENT));
}

/** Subscribe to knowledge-graph changes. Returns an unsubscribe fn. */
export function subscribeMemoryChange(cb: () => void): () => void {
  const target = getMemoryTarget();
  const handler = () => cb();
  target.addEventListener(MEMORY_EVENT, handler);
  return () => target.removeEventListener(MEMORY_EVENT, handler);
}

export class MemoryStore {
  private workspaceRoot: string;
  private cache: MemoryDump | null = null;
  private profileCache: ProfileStore | null = null;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  private async loadDump(): Promise<MemoryDump> {
    if (this.cache) return this.cache;

    if (isTauri()) {
      try {
        const raw = await readWorkspaceFile(MEMORY_PATH, this.workspaceRoot);
        const parsed = JSON.parse(raw) as MemoryDump;
        this.cache = { graph: parsed.graph ?? { entities: {} }, profile: parsed.profile ?? {} };
      } catch {
        this.cache = { graph: { entities: {} }, profile: {} };
      }
      return this.cache;
    }

    const resolved = `${this.workspaceRoot}/${MEMORY_PATH}`;
    const dump = await readJsonFile<MemoryDump>(resolved, { graph: { entities: {} }, profile: {} });
    this.cache = dump;
    return this.cache;
  }

  private async saveDump(): Promise<void> {
    const dump = await this.loadDump();
    if (isTauri()) {
      await writeWorkspaceFile(MEMORY_PATH, JSON.stringify(dump, null, 2), this.workspaceRoot);
      return;
    }
    const resolved = `${this.workspaceRoot}/${MEMORY_PATH}`;
    await writeJsonFile(resolved, dump);
  }

  private async loadProfile(): Promise<ProfileStore> {
    if (this.profileCache) return this.profileCache;
    this.profileCache = await readJsonFile<ProfileStore>(PROFILE_KEY, {});
    return this.profileCache;
  }

  private async saveProfile(): Promise<void> {
    await writeJsonFile(PROFILE_KEY, this.profileCache ?? {});
  }

  async addObservation(
    entity: string,
    relation: string,
    observation: string,
    tags: string[] = [],
  ): Promise<MemoryFact> {
    const dump = await this.loadDump();
    const fact: MemoryFact = {
      id: generateId(),
      entity: entity.trim(),
      relation: relation.trim(),
      observation: redactSecrets(observation.trim()),
      tags: tags.map((t) => t.trim().toLowerCase()).filter(Boolean),
      timestamp: new Date().toISOString(),
    };

    const key = entity.trim().toLowerCase();
    dump.graph.entities[key] = dump.graph.entities[key] ?? [];
    dump.graph.entities[key].push(fact);

    // Cap per-entity facts to prevent unbounded growth.
    const MAX_FACTS_PER_ENTITY = 200;
    if (dump.graph.entities[key].length > MAX_FACTS_PER_ENTITY) {
      dump.graph.entities[key] = dump.graph.entities[key].slice(-MAX_FACTS_PER_ENTITY);
    }

    await this.saveDump();
    emitMemoryChange();
    return fact;
  }

  async recall(query: string, limit = 10): Promise<MemoryFact[]> {
    const dump = await this.loadDump();
    const normalized = query.toLowerCase();
    const matches: MemoryFact[] = [];

    for (const facts of Object.values(dump.graph.entities)) {
      for (const fact of facts) {
        const haystack = `${fact.entity} ${fact.relation} ${fact.observation} ${fact.tags.join(' ')}`.toLowerCase();
        if (haystack.includes(normalized)) {
          matches.push(fact);
        }
      }
    }

    return matches
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
  }

  /** Return all stored facts, most recent first. Used to inject the full
   *  memory into the agent's context at the start of a run so the agent
   *  doesn't need to manually call memory_recall. */
  async recallAll(limit = 50): Promise<MemoryFact[]> {
    const dump = await this.loadDump();
    const all: MemoryFact[] = [];
    for (const facts of Object.values(dump.graph.entities)) {
      all.push(...facts);
    }
    return all
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
  }

  async forget(filters: Partial<Omit<MemoryFact, 'id' | 'timestamp'>>): Promise<number> {
    const dump = await this.loadDump();
    let removed = 0;

    for (const [key, facts] of Object.entries(dump.graph.entities)) {
      const remaining = facts.filter((fact) => {
        if (filters.entity && fact.entity !== filters.entity.trim()) return true;
        if (filters.relation && fact.relation !== filters.relation.trim()) return true;
        if (filters.observation && fact.observation !== filters.observation.trim()) return true;
        if (filters.tags && filters.tags.length > 0) {
          const hasTag = filters.tags.some((t) => fact.tags.includes(t.trim().toLowerCase()));
          if (!hasTag) return true;
        }
        removed++;
        return false;
      });
      dump.graph.entities[key] = remaining;
    }

    await this.saveDump();
    if (removed > 0) emitMemoryChange();
    return removed;
  }

  /** Remove a single fact by its id. Used by the Memory inspector panel so the
   *  user can prune individual agent-written facts without a tag/entity filter. */
  async forgetById(id: string): Promise<boolean> {
    const dump = await this.loadDump();
    let removed = false;
    for (const [key, facts] of Object.entries(dump.graph.entities)) {
      const remaining = facts.filter((fact) => {
        if (fact.id !== id) return true;
        removed = true;
        return false;
      });
      if (remaining.length === 0) {
        delete dump.graph.entities[key];
      } else {
        dump.graph.entities[key] = remaining;
      }
    }
    if (removed) {
      await this.saveDump();
      emitMemoryChange();
    }
    return removed;
  }

  async setProfile(key: string, value: unknown): Promise<void> {
    const profile = await this.loadProfile();
    profile[key] = value;
    this.profileCache = profile;
    await this.saveProfile();
  }

  async getProfile<T = unknown>(key: string): Promise<T | undefined> {
    const profile = await this.loadProfile();
    return profile[key] as T | undefined;
  }

  async getAllProfile(): Promise<ProfileStore> {
    return this.loadProfile();
  }

  formatRecallBlock(facts: MemoryFact[]): string {
    if (facts.length === 0) return '';
    const lines = facts.map((f) => `- ${f.entity} ${f.relation}: ${redactSecrets(f.observation)}`);
    return `<recalled_memory>\n${lines.join('\n')}\n</recalled_memory>`;
  }
}

export function getMemoryStore(workspaceRoot: string): MemoryStore {
  return new MemoryStore(workspaceRoot);
}
