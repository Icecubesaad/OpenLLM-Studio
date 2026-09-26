import { readWorkspaceFile, writeWorkspaceFile } from './tauri';
import { isNode, join as pathJoin, dirname as pathDirname } from './path';

export interface MemoryEntry {
  id: string;
  timestamp: string;
  content: string;
  tags?: string[];
}

export interface AgentMemory {
  entries: MemoryEntry[];
}

export const MEMORY_PATH = '.openllm/memory.md';

function isTauri(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return typeof (window as Window & { __TAURI__?: unknown }).__TAURI__ !== 'undefined';
}

async function readMemoryFile(workspaceRoot: string): Promise<string | null> {
  if (isTauri()) {
    try {
      return await readWorkspaceFile(MEMORY_PATH, workspaceRoot);
    } catch {
      return null;
    }
  }

  if (!isNode()) {
    return null;
  }

  const [{ readFile, access }] = await Promise.all([
    import('node:fs/promises'),
  ]);

  const resolved = pathJoin(workspaceRoot, MEMORY_PATH);
  try {
    await access(resolved);
    return await readFile(resolved, 'utf-8');
  } catch {
    return null;
  }
}

async function writeMemoryFile(workspaceRoot: string, content: string): Promise<void> {
  if (isTauri()) {
    await writeWorkspaceFile(MEMORY_PATH, content, workspaceRoot);
    return;
  }

  if (!isNode()) {
    return;
  }

  const [{ writeFile, mkdir }] = await Promise.all([
    import('node:fs/promises'),
  ]);

  const resolved = pathJoin(workspaceRoot, MEMORY_PATH);
  await mkdir(pathDirname(resolved), { recursive: true });
  await writeFile(resolved, content, 'utf-8');
}

function parseMemoryEntries(content: string): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  const lines = content.split('\n');

  let current: Partial<MemoryEntry> | null = null;
  const bodyLines: string[] = [];

  function flush() {
    if (current && current.id && current.timestamp) {
      entries.push({
        id: current.id,
        timestamp: current.timestamp,
        content: (current.content ?? '').trim(),
        tags: current.tags,
      });
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const headerMatch = line.match(/^(#{2,3})\s+Entry\s+(.+)$/i);

    if (headerMatch) {
      flush();
      current = { id: headerMatch[2].trim() };
      bodyLines.length = 0;
      continue;
    }

    if (!current) {
      continue;
    }

    const timestampMatch = line.match(/^Timestamp:\s*(.+)$/i);
    if (timestampMatch) {
      current.timestamp = timestampMatch[1].trim();
      continue;
    }

    const tagsMatch = line.match(/^Tags:\s*(.+)$/i);
    if (tagsMatch) {
      const raw = tagsMatch[1].trim();
      current.tags = raw
        ? raw
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
        : [];
      continue;
    }

    bodyLines.push(line);
    current.content = bodyLines.join('\n');
  }

  flush();
  return entries;
}

function formatMemoryEntry(entry: MemoryEntry): string {
  const lines = [`### Entry ${entry.id}`, `Timestamp: ${entry.timestamp}`];
  if (entry.tags && entry.tags.length > 0) {
    lines.push(`Tags: ${entry.tags.join(', ')}`);
  }
  if (entry.content.trim()) {
    lines.push(entry.content.trim());
  }
  return lines.join('\n');
}

export async function loadMemory(workspaceRoot: string): Promise<AgentMemory> {
  const content = await readMemoryFile(workspaceRoot);
  if (!content) {
    return { entries: [] };
  }
  return { entries: parseMemoryEntries(content) };
}

export async function updateMemory(
  workspaceRoot: string,
  entry: Omit<MemoryEntry, 'id' | 'timestamp'>,
): Promise<AgentMemory> {
  const memory = await loadMemory(workspaceRoot);
  const id = Date.now().toString(36);
  const timestamp = new Date().toISOString();
  const newEntry: MemoryEntry = {
    id,
    timestamp,
    content: entry.content,
    tags: entry.tags,
  };

  memory.entries.unshift(newEntry);

  const formatted = memory.entries.map(formatMemoryEntry).join('\n\n');
  await writeMemoryFile(workspaceRoot, formatted);

  return memory;
}

export function formatMemoryBlock(memory: AgentMemory): string {
  if (memory.entries.length === 0) {
    return '';
  }

  const formatted = memory.entries.map(formatMemoryEntry).join('\n\n');
  return `<project_memory>\n${formatted}\n</project_memory>`;
}

/**
 * Load the combined project-memory block for prompt injection.
 *
 * Fixes the memory split-brain: the agent's `memory_store` tools write the
 * knowledge graph in `.openllm/memory.json` (MemoryStore), while the injected
 * `<project_memory>` block previously read only `.openllm/memory.md`
 * (memory.ts). The two shared no data, so the agent's own stored memory never
 * reached its context. This merges both so the injected block reflects the
 * knowledge graph the agent actually writes, plus the user-edited markdown.
 */
export async function loadCombinedMemoryBlock(workspaceRoot: string): Promise<string> {
  const blocks: string[] = [];

  // 1. User/UI-edited markdown memory (.openllm/memory.md).
  const mdBlock = formatMemoryBlock(await loadMemory(workspaceRoot));
  if (mdBlock) blocks.push(mdBlock);

  // 2. Agent knowledge graph (.openllm/memory.json) — what memory_store writes.
  try {
    const { getMemoryStore } = await import('./memoryStore');
    const facts = await getMemoryStore(workspaceRoot).recallAll(50);
    const kgBlock = getMemoryStore(workspaceRoot).formatRecallBlock(facts);
    if (kgBlock) blocks.push(kgBlock);
  } catch {
    // Knowledge graph unavailable — fall back to markdown memory only.
  }

  if (blocks.length === 0) return '';
  return blocks.join('\n\n');
}
