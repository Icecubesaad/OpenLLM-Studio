import { describe, it, expect } from 'vitest';
import {
  buildReplayFromAssistant,
  buildEditFromUser,
  buildForkSlice,
  forkMessagesToRows,
  buildForkTitle,
} from './sessionFork';
import type { AgentMessage } from './types';

function msg(role: AgentMessage['role'], content: string, extra?: Partial<AgentMessage>): AgentMessage {
  return { id: `${role}-${content.slice(0, 6)}`, role, content, createdAt: '2026-01-01T00:00:00Z', ...extra };
}

const transcript = [
  msg('user', '[Attached: notes.txt]\nFix the login bug'),
  msg('assistant', 'Looking into it…', { toolCalls: [{ id: 't1', name: 'read_file', args: {} }] }),
  msg('user', 'Now also add tests'),
  msg('assistant', 'Done — added tests.'),
];

describe('buildReplayFromAssistant', () => {
  it('finds the preceding user prompt and truncation point', () => {
    const payload = buildReplayFromAssistant(transcript, 3);
    expect(payload).toEqual({ keepCount: 2, prompt: 'Now also add tests' });
  });

  it('strips nothing from the raw content (marker handled by caller)', () => {
    const payload = buildReplayFromAssistant(transcript, 1);
    expect(payload?.keepCount).toBe(0);
    expect(payload?.prompt).toContain('Fix the login bug');
  });

  it('skips interleaved tool messages to reach the user turn', () => {
    const withTool = [transcript[0], transcript[1], msg('tool', 'result'), transcript[2], transcript[3]];
    expect(buildReplayFromAssistant(withTool, 4)?.keepCount).toBe(3);
  });

  it('returns null when no user message precedes the assistant message', () => {
    expect(buildReplayFromAssistant([msg('assistant', 'hi')], 0)).toBeNull();
  });

  it('returns null for out-of-range indexes', () => {
    expect(buildReplayFromAssistant(transcript, -1)).toBeNull();
    expect(buildReplayFromAssistant(transcript, 99)).toBeNull();
  });
});

describe('buildEditFromUser', () => {
  it('keeps everything up to and including the edited user message', () => {
    expect(buildEditFromUser(transcript, 0)).toEqual({
      keepCount: 1,
      prompt: '[Attached: notes.txt]\nFix the login bug',
    });
    expect(buildEditFromUser(transcript, 2)).toEqual({ keepCount: 3, prompt: 'Now also add tests' });
  });

  it('returns null for non-user targets and out-of-range indexes', () => {
    expect(buildEditFromUser(transcript, 1)).toBeNull(); // assistant
    expect(buildEditFromUser(transcript, -1)).toBeNull();
    expect(buildEditFromUser(transcript, 99)).toBeNull();
  });
});

describe('buildForkSlice', () => {
  it('copies messages up to and including the chosen assistant message', () => {
    const slice = buildForkSlice(transcript, 1);
    expect(slice).toHaveLength(2);
    expect(slice[1].content).toBe('Looking into it…');
  });

  it('returns empty for out-of-range indexes', () => {
    expect(buildForkSlice(transcript, -1)).toEqual([]);
    expect(buildForkSlice(transcript, 99)).toEqual([]);
  });
});

describe('forkMessagesToRows', () => {
  it('assigns fresh unique ids and preserves role/content/order', () => {
    const rows = forkMessagesToRows(transcript);
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    const ids = new Set(rows.map((r) => r.id));
    expect(ids.size).toBe(rows.length);
    rows.forEach((r) => expect(r.id.startsWith('fk-')).toBe(true));
  });

  it('serializes structured payloads into tool_calls_json', () => {
    const rows = forkMessagesToRows(transcript);
    const parsed = JSON.parse(rows[1].toolCallsJson!);
    expect(parsed.toolCalls).toHaveLength(1);
    expect(rows[0].toolCallsJson).toBeUndefined();
  });

  it('preserves attachment names and timestamps', () => {
    const rows = forkMessagesToRows([msg('user', 'x', { attachmentName: 'a.pdf' })]);
    expect(rows[0].attachmentName).toBe('a.pdf');
    expect(rows[0].createdAt).toBe('2026-01-01T00:00:00Z');
  });
});

describe('buildForkTitle', () => {
  it('appends the fork suffix once', () => {
    expect(buildForkTitle('Fix bug')).toBe('Fix bug (fork)');
    expect(buildForkTitle('Fix bug (fork)')).toBe('Fix bug (fork)');
  });

  it('falls back for empty titles and clamps length', () => {
    expect(buildForkTitle('  ')).toBe('New Chat (fork)');
    expect(buildForkTitle('x'.repeat(200)).length).toBeLessThanOrEqual(80);
  });
});
