import { describe, it, expect } from 'vitest';
import {
  buildApiChatHistory,
  buildApiChatHistoryWithCompact,
  estimateMessagesTokens,
  isContextCompactNotice,
} from './chatHistory';
import type { AgentMessage } from './types';

describe('buildApiChatHistory', () => {
  it('passes through plain user/assistant turns', () => {
    const messages: AgentMessage[] = [
      { id: '1', role: 'user', content: 'hello', createdAt: 't1' },
      { id: '2', role: 'assistant', content: 'hi there', createdAt: 't2' },
    ];
    expect(buildApiChatHistory(messages)).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ]);
  });

  it('reconstructs tool_calls and tool results for multi-turn continuity', () => {
    const messages: AgentMessage[] = [
      { id: '1', role: 'user', content: 'edit app.ts', createdAt: 't1' },
      {
        id: '2',
        role: 'assistant',
        content: 'Editing now',
        createdAt: 't2',
        toolResults: [
          {
            toolName: 'read_file',
            content: 'file contents here',
            toolCallId: 'call-1',
            args: { path: 'app.ts', __diffAdded: 1 },
          },
          {
            toolName: 'edit_file',
            content: 'Updated app.ts',
            toolCallId: 'call-2',
            args: { path: 'app.ts', search: 'a', replace: 'b' },
          },
        ],
      },
      { id: '3', role: 'user', content: 'continue', createdAt: 't3' },
    ];

    const history = buildApiChatHistory(messages);
    expect(history).toHaveLength(5);
    expect(history[0]).toEqual({ role: 'user', content: 'edit app.ts' });
    expect(history[1].role).toBe('assistant');
    expect(history[1].tool_calls).toHaveLength(2);
    expect(history[1].tool_calls![0].function.name).toBe('read_file');
    // UI-only keys stripped from arguments
    expect(JSON.parse(history[1].tool_calls![0].function.arguments)).toEqual({ path: 'app.ts' });
    expect(history[2]).toEqual({
      role: 'tool',
      content: 'file contents here',
      tool_call_id: 'call-1',
    });
    expect(history[3]).toEqual({
      role: 'tool',
      content: 'Updated app.ts',
      tool_call_id: 'call-2',
    });
    expect(history[4]).toEqual({ role: 'user', content: 'continue' });
  });

  it('skips empty user messages', () => {
    const messages: AgentMessage[] = [
      { id: '1', role: 'user', content: '   ', createdAt: 't1' },
      { id: '2', role: 'assistant', content: 'ok', createdAt: 't2' },
    ];
    expect(buildApiChatHistory(messages)).toEqual([
      { role: 'assistant', content: 'ok' },
    ]);
  });
});

describe('buildApiChatHistoryWithCompact', () => {
  it('keeps full UI history out of the API payload when override is set', () => {
    const messages: AgentMessage[] = [
      { id: '1', role: 'user', content: 'plan a kanban app', createdAt: 't1' },
      { id: '2', role: 'assistant', content: 'Here is a long plan…', createdAt: 't2' },
      { id: '3', role: 'user', content: 'typecheck passes', createdAt: 't3' },
      {
        id: 'msg-compact-notice',
        role: 'assistant',
        content: 'Context compacted for the model: ~1900 → ~200 tokens (budget 20,480). Your chat history above is unchanged.',
        createdAt: 't4',
      },
      { id: '5', role: 'user', content: 'hi', createdAt: 't5' },
      { id: '6', role: 'assistant', content: 'hello', createdAt: 't6' },
    ];
    const override = [
      { role: 'user' as const, content: 'plan a kanban app' },
      {
        role: 'system' as const,
        content: '[CONTEXT COMPACTION — REFERENCE ONLY] summary of earlier work',
      },
    ];
    // Compact covered the first 3 UI messages; notice + later turns are after cutoff.
    const history = buildApiChatHistoryWithCompact(messages, {
      apiOverride: override,
      cutoffMessageCount: 3,
    });
    expect(history[0]).toEqual({ role: 'user', content: 'plan a kanban app' });
    expect(history[1].content).toContain('CONTEXT COMPACTION');
    // Notice must not appear; post-compact chat must.
    expect(history.some((m) => m.content.includes('Context compacted'))).toBe(false);
    expect(history).toContainEqual({ role: 'user', content: 'hi' });
    expect(history).toContainEqual({ role: 'assistant', content: 'hello' });
    // Old long assistant body must not re-expand into the API payload.
    expect(history.some((m) => m.content.includes('long plan'))).toBe(false);
  });

  it('detects compact notice rows', () => {
    expect(
      isContextCompactNotice({
        id: 'x',
        role: 'assistant',
        content: 'Context compacted: ~1 → ~2 tokens',
      }),
    ).toBe(true);
    expect(
      isContextCompactNotice({ id: 'u', role: 'user', content: 'Context compacted: fake' }),
    ).toBe(false);
  });

  it('estimateMessagesTokens is roughly chars/4', () => {
    expect(estimateMessagesTokens([{ content: 'abcd' }])).toBe(1);
    expect(estimateMessagesTokens([{ content: 'a'.repeat(40) }])).toBe(10);
  });
});
