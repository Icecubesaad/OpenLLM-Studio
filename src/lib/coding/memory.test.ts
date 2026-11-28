import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadMemory, updateMemory, formatMemoryBlock, loadCombinedMemoryBlock, MEMORY_PATH } from './memory';

describe('memory', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function writeMemory(content: string): Promise<void> {
    const file = path.join(tmpDir, MEMORY_PATH);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, 'utf-8');
  }

  async function readMemory(): Promise<string> {
    return await fs.readFile(path.join(tmpDir, MEMORY_PATH), 'utf-8');
  }

  describe('loadMemory', () => {
    it('returns empty entries when the file does not exist', async () => {
      const memory = await loadMemory(tmpDir);
      expect(memory.entries).toEqual([]);
    });

    it('parses a single markdown entry', async () => {
      await writeMemory(
        '### Entry abc123\nTimestamp: 2026-01-01T00:00:00.000Z\nTags: bug, fix\nThis is the body.',
      );

      const memory = await loadMemory(tmpDir);
      expect(memory.entries).toHaveLength(1);
      expect(memory.entries[0]).toMatchObject({
        id: 'abc123',
        timestamp: '2026-01-01T00:00:00.000Z',
        content: 'This is the body.',
        tags: ['bug', 'fix'],
      });
    });

    it('parses entries using both h2 and h3 headers', async () => {
      await writeMemory(
        '## Entry one\nTimestamp: 2026-01-01T00:00:00.000Z\nFirst body.\n\n### Entry two\nTimestamp: 2026-01-02T00:00:00.000Z\nSecond body.',
      );

      const memory = await loadMemory(tmpDir);
      expect(memory.entries).toHaveLength(2);
      expect(memory.entries[0].id).toBe('one');
      expect(memory.entries[1].id).toBe('two');
    });

    it('tolerates missing tags', async () => {
      await writeMemory('### Entry notags\nTimestamp: 2026-01-01T00:00:00.000Z\nNo tags here.');

      const memory = await loadMemory(tmpDir);
      expect(memory.entries[0].tags).toBeUndefined();
      expect(memory.entries[0].content).toBe('No tags here.');
    });

    it('ignores malformed entries without a timestamp', async () => {
      await writeMemory(
        '### Entry bad\nNo timestamp here.\n\n### Entry good\nTimestamp: 2026-01-01T00:00:00.000Z\nGood body.',
      );

      const memory = await loadMemory(tmpDir);
      expect(memory.entries).toHaveLength(1);
      expect(memory.entries[0].id).toBe('good');
    });
  });

  describe('updateMemory', () => {
    it('creates the memory file and stores the new entry', async () => {
      const memory = await updateMemory(tmpDir, {
        content: 'First memory.',
        tags: ['setup'],
      });

      expect(memory.entries).toHaveLength(1);
      expect(memory.entries[0].content).toBe('First memory.');
      expect(memory.entries[0].tags).toEqual(['setup']);
      expect(memory.entries[0].id).toBeDefined();
      expect(memory.entries[0].timestamp).toBeDefined();

      const fileContent = await readMemory();
      expect(fileContent).toContain('### Entry');
      expect(fileContent).toContain('First memory.');
      expect(fileContent).toContain('Tags: setup');
      expect(fileContent).toContain('Timestamp:');
    });

    it('prepends new entries to existing memory', async () => {
      await updateMemory(tmpDir, { content: 'Original entry.', tags: [] });
      const memory = await updateMemory(tmpDir, { content: 'Newer entry.' });

      expect(memory.entries).toHaveLength(2);
      expect(memory.entries[0].content).toBe('Newer entry.');
      expect(memory.entries[1].content).toBe('Original entry.');
    });

    it('works without tags', async () => {
      const memory = await updateMemory(tmpDir, { content: 'Untagged.' });
      expect(memory.entries[0].content).toBe('Untagged.');
      expect(memory.entries[0].tags).toBeUndefined();

      const fileContent = await readMemory();
      expect(fileContent).not.toContain('Tags:');
    });
  });

  describe('formatMemoryBlock', () => {
    it('returns an empty string for empty memory', () => {      expect(formatMemoryBlock({ entries: [] })).toBe('');
    });

    it('wraps entries in a project_memory block', () => {
      const block = formatMemoryBlock({
        entries: [
          {
            id: 'x1',
            timestamp: '2026-01-01T00:00:00.000Z',
            content: 'Remember this.',
            tags: ['note'],
          },
        ],
      });

      expect(block).toContain('<project_memory>');
      expect(block).toContain('</project_memory>');
      expect(block).toContain('### Entry x1');
      expect(block).toContain('Remember this.');
      expect(block).toContain('Tags: note');
      expect(block).toContain('Timestamp:');
    });

    it('separates multiple entries with a blank line', () => {
      const block = formatMemoryBlock({
        entries: [
          { id: 'a', timestamp: '2026-01-01T00:00:00.000Z', content: 'One.' },
          { id: 'b', timestamp: '2026-01-02T00:00:00.000Z', content: 'Two.' },
        ],
      });

      const parts = block.split('\n\n');
      expect(parts.length).toBeGreaterThanOrEqual(2);
      expect(block).toContain('One.');
      expect(block).toContain('Two.');
    });
  });

  describe('loadCombinedMemoryBlock (split-brain fix)', () => {
    it('merges the markdown memory and the knowledge-graph memory', async () => {
      // User/UI-edited markdown memory.
      await writeMemory(
        '### Entry md1\nTimestamp: 2026-01-01T00:00:00.000Z\nTags: note\nUser-edited note.\n',
      );
      // Agent knowledge graph (.openllm/memory.json) — what memory_store writes.
      const kgPath = path.join(tmpDir, '.openllm', 'memory.json');
      await fs.mkdir(path.dirname(kgPath), { recursive: true });
      await fs.writeFile(
        kgPath,
        JSON.stringify({
          graph: {
            entities: {
              project: [
                {
                  id: 'kg1',
                  entity: 'project',
                  relation: 'prefers',
                  observation: 'TypeScript over JS',
                  tags: ['pref'],
                  timestamp: '2026-01-02T00:00:00.000Z',
                },
              ],
            },
          },
          profile: {},
        }),
        'utf-8',
      );

      const block = await loadCombinedMemoryBlock(tmpDir);

      // Both sources must appear in the injected block.
      expect(block).toContain('User-edited note.');
      expect(block).toContain('project prefers: TypeScript over JS');
      expect(block).toContain('<project_memory>');
    });

    it('returns an empty string when neither memory source exists', async () => {
      expect(await loadCombinedMemoryBlock(tmpDir)).toBe('');
    });
  });
});
