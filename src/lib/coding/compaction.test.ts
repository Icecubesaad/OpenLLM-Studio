import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  shouldCompact,
  estimateConversationTokens,
  compactToolResultForHistory,
  isHealthyCompactionSummary,
  buildHeuristicCompactionSummary,
  fullReplaceCompact,
  splitForFullReplace,
  COMPACTION_TRIGGER_RATIO,
  MIN_COMPACTION_MESSAGES,
} from './compaction';

vi.mock('./tauri', () => ({
  codingAgentChat: vi.fn(),
}));

import { codingAgentChat } from './tauri';

const chatMock = codingAgentChat as unknown as ReturnType<typeof vi.fn>;

describe('estimateConversationTokens', () => {
  it('counts text at ~4 chars/token', () => {
    expect(estimateConversationTokens([{ role: 'user', content: 'abcd' }])).toBe(1);
    expect(estimateConversationTokens([{ role: 'user', content: 'a'.repeat(40) }])).toBe(10);
  });
});

describe('shouldCompact', () => {
  it('returns false below message floor', () => {
    const messages = Array.from({ length: MIN_COMPACTION_MESSAGES - 1 }, () => ({
      role: 'user',
      content: 'x'.repeat(50_000),
    }));
    expect(shouldCompact(messages, 20_000)).toBe(false);
  });

  it('returns true when estimate exceeds trigger ratio', () => {
    const content = 'x'.repeat(Math.ceil(20_000 * COMPACTION_TRIGGER_RATIO * 4) + 200);
    const messages = Array.from({ length: MIN_COMPACTION_MESSAGES }, () => ({
      role: 'user',
      content,
    }));
    expect(shouldCompact(messages, 20_000)).toBe(true);
  });

  it('prefers observed prompt tokens when higher than estimate', () => {
    const messages = Array.from({ length: MIN_COMPACTION_MESSAGES }, () => ({
      role: 'user',
      content: 'short',
    }));
    expect(shouldCompact(messages, 1000, null)).toBe(false);
    expect(shouldCompact(messages, 1000, 900)).toBe(true);
  });
});

describe('compactToolResultForHistory', () => {
  it('keeps short results intact', () => {
    expect(compactToolResultForHistory('hello')).toBe('hello');
  });

  it('preserves head and tail of long results', () => {
    const body = 'H'.repeat(2000) + 'MID' + 'T'.repeat(2000);
    const out = compactToolResultForHistory(body);
    expect(out.startsWith('H'.repeat(100))).toBe(true);
    expect(out.endsWith('T'.repeat(100))).toBe(true);
    expect(out).toContain('chars omitted');
    expect(out.length).toBeLessThan(body.length);
  });
});

describe('isHealthyCompactionSummary', () => {
  it('rejects short or incomplete summaries', () => {
    expect(isHealthyCompactionSummary('too short')).toBe(false);
    expect(isHealthyCompactionSummary('1. Primary Request\n' + 'x'.repeat(500))).toBe(false);
  });

  it('accepts structured long summaries', () => {
    const s = [
      '1. Primary Request and Intent',
      'Ship feature X',
      '2. Key Technical Concepts',
      'TypeScript agent loop',
      '3. Files and Code',
      '- src/a.ts',
      '4. Errors and Fixes',
      'None.',
      '5. Current State and Next Steps',
      'Continue editing',
      '6. User Messages',
      '- do the thing',
      'x'.repeat(200),
    ].join('\n');
    expect(isHealthyCompactionSummary(s)).toBe(true);
  });
});

describe('splitForFullReplace', () => {
  it('keeps first user and last two assistant turns', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'a1' },
      { role: 'tool', content: 't1', tool_call_id: '1' },
      { role: 'assistant', content: 'a2' },
      { role: 'tool', content: 't2', tool_call_id: '2' },
      { role: 'assistant', content: 'a3' },
      { role: 'tool', content: 't3', tool_call_id: '3' },
    ];
    const { firstUser, middle, preservedTail, systemMessages } = splitForFullReplace(messages);
    expect(systemMessages).toHaveLength(1);
    expect(firstUser[0].content).toBe('first');
    expect(middle.some((m) => m.content === 'a1')).toBe(true);
    expect(preservedTail.some((m) => m.content === 'a2')).toBe(true);
    expect(preservedTail.some((m) => m.content === 'a3')).toBe(true);
  });
});

describe('buildHeuristicCompactionSummary', () => {
  it('includes file ops and user intent', () => {
    const summary = buildHeuristicCompactionSummary([
      { role: 'user', content: 'add login page' },
      { role: 'tool', content: 'Created src/login.tsx' },
      { role: 'tool', content: 'Error: build failed exit 1' },
    ]);
    expect(summary).toMatch(/1\.\s*Primary Request/i);
    expect(summary).toContain('login');
    expect(summary).toContain('Created src/login.tsx');
  });

  it('pins explicit user constraints and unresolved errors verbatim', () => {
    const summary = buildHeuristicCompactionSummary([
      { role: 'user', content: 'Refactor the parser. You must never change the public API.' },
      { role: 'assistant', content: 'ok' },
      { role: 'tool', content: 'Error: src/parser.ts:42 type mismatch' },
    ]);
    const pinned = summary.split('## Pinned facts (verbatim)')[1] ?? '';
    expect(pinned).toContain('must never change the public API');
    expect(pinned).toContain('Error: src/parser.ts:42 type mismatch');
  });
});

describe('fullReplaceCompact', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns unchanged when middle is empty', async () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'only' },
    ];
    const result = await fullReplaceCompact(messages, { modelName: 'm' });
    expect(result.summary).toBe('');
    expect(result.messages).toEqual(messages);
    expect(chatMock).not.toHaveBeenCalled();
  });

  it('uses healthy LLM summary and reduces tokens on long middle', async () => {
    const healthy = [
      '1. Primary Request and Intent',
      'Build a large todo app with many features and careful testing.',
      '2. Key Technical Concepts',
      'React hooks, local storage, vitest suite.',
      '3. Files and Code',
      '- Created src/todo.tsx with list and form components',
      '- Edited package.json scripts',
      '4. Errors and Fixes',
      '- Fixed missing vitest dependency',
      '5. Current State and Next Steps',
      'Run tests then ship.',
      '6. User Messages',
      '- please build the todo app',
      'detail '.repeat(40),
    ].join('\n');
    chatMock.mockResolvedValueOnce({ content: healthy, tool_calls: [] });

    const messages = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'a1 exploring the codebase carefully and listing files' },
      { role: 'tool', content: 't1 ' + 'x'.repeat(2000), tool_call_id: 'tc1' },
      { role: 'assistant', content: 'a2' },
      { role: 'tool', content: 't2 ' + 'y'.repeat(2000), tool_call_id: 'tc2' },
      { role: 'assistant', content: 'a3' },
      { role: 'tool', content: 't3 ' + 'z'.repeat(2000), tool_call_id: 'tc3' },
      { role: 'assistant', content: 'a4' },
      { role: 'tool', content: 't4 recent', tool_call_id: 'tc4' },
    ];

    const result = await fullReplaceCompact(messages, { modelName: 'model-x' });
    expect(result.usedLlm).toBe(true);
    expect(result.summary).toContain('Primary Request');
    expect(result.summary).toContain('todo app');
    expect(chatMock).toHaveBeenCalled();
    expect(result.tokensAfter).toBeLessThan(result.tokensBefore);
  });

  it('falls back to heuristic when LLM returns junk', async () => {
    chatMock
      .mockResolvedValueOnce({ content: 'nope', tool_calls: [] })
      .mockResolvedValueOnce({ content: 'still bad', tool_calls: [] });

    const messages = [
      { role: 'user', content: 'ship feature X with auth' },
      { role: 'assistant', content: 'I will implement feature X now with careful edits' },
      { role: 'tool', content: 'Created src/feature.ts', tool_call_id: '1' },
      { role: 'assistant', content: 'a2' },
      { role: 'tool', content: 't2', tool_call_id: '2' },
      { role: 'assistant', content: 'a3' },
      { role: 'tool', content: 't3', tool_call_id: '3' },
    ];

    const result = await fullReplaceCompact(messages, { modelName: 'm', maxAttempts: 2 });
    expect(result.usedLlm).toBe(false);
    expect(result.summary).toMatch(/1\.\s*Primary Request/i);
    expect(result.summary).toContain('feature');
  });
});
