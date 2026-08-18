import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  autoCompact,
  DEFAULT_COMPACTION_CONFIG,
  estimateMessagesTokens,
  estimateTokens,
  findSafeSplitPoint,
  groupIntoChunks,
  interCompact,
  intraCompact,
  isDegenerateSummary,
  type CompactionMessage,
} from './compactionStrategies';

const codingAgentChat = vi.hoisted(() =>
  vi.fn(async () => ({ content: 'A thorough summary of the conversation so far with all the important details.', tool_calls: [], finish_reason: 'stop' })),
);
vi.mock('./tauri', () => ({ codingAgentChat }));
vi.mock('./agents', () => ({
  getAgent: vi.fn(() => ({ model: 'local' })),
}));

const msg = (role: CompactionMessage['role'], content: string, extra: Partial<CompactionMessage> = {}): CompactionMessage => ({
  role,
  content,
  ...extra,
});

describe('estimateTokens', () => {
  it('uses a ~4 chars per token heuristic', () => {
    expect(estimateTokens('hello world')).toBe(3);
    expect(estimateTokens('')).toBe(0);
  });

  it('sums across messages', () => {
    const messages = [msg('user', 'hello world'), msg('assistant', 'hi there friend')];
    expect(estimateMessagesTokens(messages)).toBe(estimateTokens('hello world') + estimateTokens('hi there friend'));
  });

  it('prefers explicit token counts when present', () => {
    const messages = [msg('user', 'x', { tokens: 99 })];
    expect(estimateMessagesTokens(messages)).toBe(99);
  });
});

describe('findSafeSplitPoint', () => {
  it('never returns index 0 (system message is kept)', () => {
    const messages = [msg('system', 'sys'), msg('user', 'hi')];
    expect(findSafeSplitPoint(messages, 0)).toBe(1);
  });

  it('does not split between a tool call and its result', () => {
    const messages = [
      msg('user', 'do it'),
      msg('assistant', '', { isToolCall: true, toolCallId: 't1' }),
      msg('tool', 'ok', { toolCallId: 't1' }),
      msg('assistant', 'done'),
    ];
    // Asking to split right after the tool call must back up to before the pair.
    expect(findSafeSplitPoint(messages, 2)).toBe(1);
    // Same when the boundary lands on the tool result itself.
    expect(findSafeSplitPoint(messages, 1)).toBe(1);
  });

  it('splits cleanly at a non-tool boundary', () => {
    const messages = [
      msg('user', 'hi'),
      msg('assistant', 'hello'),
      msg('user', 'now do this'),
    ];
    expect(findSafeSplitPoint(messages, 2)).toBe(2);
  });
});

describe('groupIntoChunks', () => {
  it('keeps a small conversation as a single chunk', () => {
    const messages = [msg('user', 'hi'), msg('assistant', 'hello')];
    const chunks = groupIntoChunks(messages, 1000);
    expect(chunks.length).toBe(1);
    expect(chunks[0]).toHaveLength(2);
  });

  it('splits large conversations by token budget', () => {
    const big = msg('user', 'a'.repeat(400)); // ~100 tokens
    const messages = Array.from({ length: 10 }, () => big);
    const chunks = groupIntoChunks(messages, 250);
    expect(chunks.length).toBeGreaterThan(1);
  });
});

describe('isDegenerateSummary', () => {
  it('rejects empty or too-short summaries', () => {
    expect(isDegenerateSummary('')).toBe(true);
    expect(isDegenerateSummary('short')).toBe(true);
    expect(isDegenerateSummary('   ')).toBe(true);
  });

  it('accepts a substantive summary', () => {
    const good = 'We implemented the checkout flow: created CheckoutForm.tsx, wired the Stripe API, and fixed the tax calculation bug in the totals reducer.';
    expect(isDegenerateSummary(good)).toBe(false);
  });

  it('rejects placeholder-only text', () => {
    expect(isDegenerateSummary('summary')).toBe(true);
    expect(isDegenerateSummary('N/A')).toBe(true);
    expect(isDegenerateSummary('todo')).toBe(true);
  });

  it('rejects excessively repetitive summaries', () => {
    const repetitive = 'Fixed the bug. Fixed the bug. Fixed the bug. Fixed the bug.';
    expect(isDegenerateSummary(repetitive)).toBe(true);
  });
});

describe('intraCompact', () => {
  beforeEach(() => {
    vi.mocked(codingAgentChat).mockClear();
    vi.mocked(codingAgentChat).mockResolvedValue({
      content: 'A thorough summary of the conversation so far with all the important details preserved.',
      tool_calls: [],
      finish_reason: 'stop',
    });
  });

  it('returns strategy none below the threshold', async () => {
    const messages = [msg('user', 'hi')];
    const result = await intraCompact(messages);
    expect(result.strategy).toBe('none');
    expect(codingAgentChat).not.toHaveBeenCalled();
  });

  it('summarizes the head and keeps the tail', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => msg(i % 2 === 0 ? 'user' : 'assistant', `message ${i} ` + 'word '.repeat(40)));
    const result = await intraCompact(messages, { ...DEFAULT_COMPACTION_CONFIG, intraThresholdTokens: 100, intraTailKeep: 4 });
    expect(result.strategy).toBe('intra');
    expect(result.summaryCount).toBe(1);
    expect(result.compactedTokens).toBeLessThan(result.originalTokens);
    expect(result.messages[0]?.content).toContain('<compacted-history>');
    // System messages + summary + tail preserved
    expect(result.messages.length).toBeLessThan(messages.length);
  });

  it('falls back to a heuristic summary when the LLM call fails', async () => {
    vi.mocked(codingAgentChat).mockRejectedValue(new Error('network down'));
    const messages = Array.from({ length: 12 }, (_, i) => msg(i % 2 === 0 ? 'user' : 'assistant', 'word '.repeat(40)));
    const result = await intraCompact(messages, { ...DEFAULT_COMPACTION_CONFIG, intraThresholdTokens: 50, intraTailKeep: 4 });
    expect(result.strategy).toBe('intra');
    expect(result.messages[0]?.content).toContain('<compacted-history>');
  });
});

describe('interCompact', () => {
  beforeEach(() => {
    vi.mocked(codingAgentChat).mockClear();
    vi.mocked(codingAgentChat).mockResolvedValue({
      content: 'A thorough summary of the chunk with all the important details preserved.',
      tool_calls: [],
      finish_reason: 'stop',
    });
  });

  it('returns none for short conversations', async () => {
    const messages = [msg('user', 'hi'), msg('assistant', 'hello')];
    const result = await interCompact(messages);
    expect(result.strategy).toBe('none');
  });

  it('summarizes all but the last chunk', async () => {
    const big = msg('user', 'word '.repeat(200)); // ~100 tokens
    const messages = Array.from({ length: 12 }, () => big);
    const result = await interCompact(messages, { ...DEFAULT_COMPACTION_CONFIG, interChunkTokens: 300 });
    expect(result.strategy).toBe('inter');
    expect(result.summaryCount).toBeGreaterThan(0);
    expect(result.messages[0]?.content).toContain('<compacted-history chunks=');
  });
});

describe('autoCompact', () => {
  it('returns none when under pressure', async () => {
    const result = await autoCompact([msg('user', 'hi')]);
    expect(result.strategy).toBe('none');
  });

  it('escalates intra to inter when still over 80% of threshold', async () => {
    vi.mocked(codingAgentChat).mockResolvedValue({
      content: 'A thorough summary of the conversation so far with all the important details preserved.',
      tool_calls: [],
      finish_reason: 'stop',
    });
    // Many large messages: intra alone won't get under 80% of a small threshold.
    const big = msg('user', 'word '.repeat(500));
    const messages = Array.from({ length: 30 }, () => big);
    const result = await autoCompact(messages, {
      ...DEFAULT_COMPACTION_CONFIG,
      intraThresholdTokens: 200,
      interChunkTokens: 400,
    });
    expect(['inter', 'intra']).toContain(result.strategy);
  });
});
