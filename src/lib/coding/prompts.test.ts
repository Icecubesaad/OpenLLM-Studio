import { describe, it, expect } from 'vitest';
import { formatMemoryBlock, type AgentMemory } from './memory';

describe('prompt golden snapshots', () => {
  it('snapshots the memory block prompt format', () => {
    const memory: AgentMemory = {
      entries: [
        {
          id: 'abc',
          timestamp: '2026-07-03T12:00:00.000Z',
          content: 'User prefers TypeScript for all new code.',
          tags: ['preference', 'language'],
        },
        {
          id: 'def',
          timestamp: '2026-07-03T12:01:00.000Z',
          content: 'Project uses vitest for unit tests.',
          tags: ['testing'],
        },
      ],
    };
    expect(formatMemoryBlock(memory)).toMatchSnapshot('memory-block');
  });

  it('returns an empty string for empty memory', () => {
    expect(formatMemoryBlock({ entries: [] })).toMatchSnapshot('memory-block-empty');
  });
});
