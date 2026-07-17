/**
 * Rebuild API-facing chat history from persisted AgentMessage rows.
 *
 * The UI stores tool outcomes on `toolResults` / `toolCalls` metadata.
 * Model APIs need proper assistant+tool_calls / tool role messages so
 * multi-turn follow-ups keep prior tool context.
 */

import type { AgentMessage, ToolCallResult, ToolResultItem } from './types';

export interface ApiChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: ToolCallResult[];
}

/** Strip UI-only keys (diff metadata) from tool args before sending to the model. */
function publicArgs(args?: Record<string, unknown>): Record<string, unknown> {
  if (!args) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key.startsWith('__')) continue;
    out[key] = value;
  }
  return out;
}

function toolCallsFromResults(results: ToolResultItem[]): ToolCallResult[] {
  return results.map((tr, index) => ({
    id: tr.toolCallId || `hist-tool-${index}`,
    type: 'function',
    function: {
      name: tr.toolName || 'unknown',
      arguments: JSON.stringify(publicArgs(tr.args)),
    },
  }));
}

function toolCallsFromMessage(m: AgentMessage): ToolCallResult[] | undefined {
  if (m.toolCalls && m.toolCalls.length > 0) {
    return m.toolCalls.map((tc, index) => {
      // Support both AgentMessage.toolCalls (UI shape) and raw OpenAI-style if present.
      const anyTc = tc as unknown as {
        id?: string;
        tool?: string;
        args?: Record<string, unknown>;
        type?: string;
        function?: { name: string; arguments: string };
      };
      if (anyTc.function?.name) {
        return {
          id: anyTc.id || `hist-tool-${index}`,
          type: 'function',
          function: {
            name: anyTc.function.name,
            arguments: anyTc.function.arguments || '{}',
          },
        };
      }
      return {
        id: anyTc.id || `hist-tool-${index}`,
        type: 'function',
        function: {
          name: anyTc.tool || 'unknown',
          arguments: JSON.stringify(publicArgs(anyTc.args)),
        },
      };
    });
  }
  if (m.toolResults && m.toolResults.length > 0) {
    return toolCallsFromResults(m.toolResults);
  }
  return undefined;
}

/**
 * Convert UI/DB agent messages into the shape expected by codingAgentChat /
 * AgentRunner for a *new* user turn (multi-turn continuity).
 *
 * System messages are excluded — the caller prepends fresh system prompts.
 */
export function buildApiChatHistory(messages: AgentMessage[]): ApiChatMessage[] {
  const out: ApiChatMessage[] = [];

  for (const m of messages) {
    if (m.role === 'user') {
      if (!m.content?.trim()) continue;
      out.push({ role: 'user', content: m.content });
      continue;
    }

    if (m.role === 'tool') {
      // Rare standalone tool rows (legacy). Attach as tool role when possible.
      const toolCallId =
        m.toolResults?.[0]?.toolCallId ||
        m.toolCalls?.[0]?.id ||
        `tool-${m.id}`;
      out.push({
        role: 'tool',
        content: m.content || '',
        tool_call_id: toolCallId,
      });
      continue;
    }

    if (m.role === 'assistant') {
      const tool_calls = toolCallsFromMessage(m);
      out.push({
        role: 'assistant',
        content: m.content || '',
        tool_calls: tool_calls && tool_calls.length > 0 ? tool_calls : undefined,
      });

      if (m.toolResults && m.toolResults.length > 0) {
        for (const tr of m.toolResults) {
          out.push({
            role: 'tool',
            content: tr.content || '',
            tool_call_id: tr.toolCallId || `tool-${m.id}`,
          });
        }
      } else if (tool_calls && tool_calls.length > 0) {
        // toolCalls without results — still emit empty tool results so the
        // API shape stays valid for native function-calling models.
        for (const tc of tool_calls) {
          out.push({
            role: 'tool',
            content: '(no result recorded)',
            tool_call_id: tc.id,
          });
        }
      }
    }
  }

  return out;
}
