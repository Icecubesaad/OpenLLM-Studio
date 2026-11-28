/**
 * Rebuild API-facing chat history from persisted AgentMessage rows.
 *
 * The UI stores tool outcomes on `toolResults` / `toolCalls` metadata.
 * Model APIs need proper assistant+tool_calls / tool role messages so
 * multi-turn follow-ups keep prior tool context.
 */

import type { AgentMessage, ToolCallResult, ToolResultItem } from './types';
import { stripImageAttachment } from '../attachments';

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

/** UI-only status rows from /compact — never send these back to the model. */
export function isContextCompactNotice(msg: Pick<AgentMessage, 'id' | 'content' | 'role'>): boolean {
  if (msg.role !== 'assistant') return false;
  if (msg.id.includes('compact-notice')) return true;
  return /^Context compacted(?: for the model)?:/i.test(msg.content || '');
}

/** Rough token estimate (same chars÷4 used by the composer dial). */
export function estimateMessagesTokens(
  messages: Array<{ content?: string; tool_calls?: unknown; tool_call_id?: string }>,
): number {
  let total = 0;
  for (const m of messages) {
    total += m.content?.length || 0;
    if (m.tool_calls) total += JSON.stringify(m.tool_calls).length;
    if (m.tool_call_id) total += m.tool_call_id.length;
  }
  return Math.ceil(total / 4);
}

/** Estimate tokens from UI AgentMessage rows (content + tools). */
export function estimateAgentMessagesTokens(messages: AgentMessage[]): number {
  let total = 0;
  for (const m of messages) {
    if (isContextCompactNotice(m)) continue;
    total += m.content?.length || 0;
    if (m.toolResults) {
      for (const tr of m.toolResults) {
        total += tr.content?.length || 0;
        total += JSON.stringify(tr.args || {}).length;
      }
    }
    if (m.toolCalls) total += JSON.stringify(m.toolCalls).length;
  }
  return Math.ceil(total / 4);
}

/**
 * Build model-facing history, optionally replacing older turns with a prior
 * /compact summary. UI transcript stays full; only API context is reduced.
 *
 * @param messages Full UI session messages (including post-compact turns)
 * @param options.apiOverride Compacted API messages covering turns before cutoff
 * @param options.cutoffMessageCount Number of UI messages that were present when
 *   /compact ran (those are represented by apiOverride; newer ones are expanded)
 */
export function buildApiChatHistoryWithCompact(
  messages: AgentMessage[],
  options?: {
    apiOverride?: ApiChatMessage[] | null;
    cutoffMessageCount?: number | null;
  },
): ApiChatMessage[] {
  const override = options?.apiOverride;
  const cutoff = options?.cutoffMessageCount;
  if (override && override.length > 0 && typeof cutoff === 'number' && cutoff >= 0) {
    const newer = messages.slice(cutoff).filter((m) => !isContextCompactNotice(m));
    return [...override, ...buildApiChatHistory(newer)];
  }
  return buildApiChatHistory(messages.filter((m) => !isContextCompactNotice(m)));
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
      // Image attachments persist an HTML-comment data URL for the UI —
      // never send that blob back as model context.
      out.push({ role: 'user', content: stripImageAttachment(m.content) });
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
