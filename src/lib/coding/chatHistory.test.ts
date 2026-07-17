import { describe, it, expect } from 'vitest';
import { buildApiChatHistory } from './chatHistory';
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
