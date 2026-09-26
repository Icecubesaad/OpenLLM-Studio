/**
 * Run Replay / Fork — pure logic for branching agentic sessions.
 *
 * Two operations share this module:
 *  - REPLAY ("Re-run from here"): truncate a session back to the user prompt
 *    that preceded an assistant message and resubmit that prompt.
 *  - FORK ("Fork from here"): copy a session's messages up to (and including)
 *    an assistant message into a NEW session, leaving the original untouched.
 *
 * The persistence layer already provides everything needed
 * (`truncateAgentSessionMessages`, `createAgentSession`, `saveAgentMessage`
 * with client ids/timestamps), so no new backend commands are required.
 */

import type { AgentMessage } from './types';

/** Result of locating the replay point for an assistant message. */
export interface ReplayPayload {
  /** Messages to KEEP — everything before the preceding user prompt. */
  keepCount: number;
  /** The original user prompt to resubmit (attachment marker stripped). */
  prompt: string;
}

/**
 * Find the replay point for the assistant message at `assistantIndex`:
 * the nearest preceding user message. Returns null when there is none
 * (e.g. the first message is already an assistant/tool backlog entry).
 */
export function buildReplayFromAssistant(
  messages: Pick<AgentMessage, 'role' | 'content'>[],
  assistantIndex: number,
): ReplayPayload | null {
  if (assistantIndex < 0 || assistantIndex >= messages.length) return null;
  for (let i = assistantIndex - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === 'user') {
      return { keepCount: i, prompt: msg.content };
    }
  }
  return null;
}

/** Result of locating the edit point for a user message. */
export interface EditUserPayload {
  /** Messages to KEEP — everything before AND INCLUDING the edited message. */
  keepCount: number;
  /** Raw content of the edited message (attachment marker stripped by caller). */
  prompt: string;
}

/**
 * Locate the truncation point for "edit this user message": everything after
 * the user message at `userIndex` is discarded and the message itself is
 * preloaded into the composer for editing. Returns null when the index is out
 * of range or does not point at a user message.
 */
export function buildEditFromUser(
  messages: Pick<AgentMessage, 'role' | 'content'>[],
  userIndex: number,
): EditUserPayload | null {
  if (userIndex < 0 || userIndex >= messages.length) return null;
  if (messages[userIndex].role !== 'user') return null;
  return { keepCount: userIndex + 1, prompt: messages[userIndex].content };
}

/**
 * Messages copied into a fork: everything up to AND INCLUDING the chosen
 * assistant message.
 */
export function buildForkSlice<T>(messages: T[], assistantIndex: number): T[] {
  if (assistantIndex < 0 || assistantIndex >= messages.length) return [];
  return messages.slice(0, assistantIndex + 1);
}

/**
 * A DB-ready forked message row. Fresh ids avoid colliding with the source
 * session's rows (ids are client-supplied upsert keys); `createdAt` is kept
 * so the transcript order survives the copy.
 */
export interface ForkedMessageRow {
  id: string;
  role: string;
  content: string;
  toolCallsJson?: string;
  attachmentName?: string | null;
  createdAt: string;
}

let forkIdCounter = 0;

/** Map session messages onto forked DB rows with fresh ids. */
export function forkMessagesToRows(messages: AgentMessage[]): ForkedMessageRow[] {
  return messages.map((msg) => {
    const hasStructured =
      msg.toolCalls || msg.toolResults || msg.pendingEdits || msg.editSummary || msg.fileSnapshots;
    return {
      id: `fk-${Date.now().toString(36)}-${(forkIdCounter++).toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
      role: msg.role,
      content: msg.content,
      toolCallsJson: hasStructured
        ? JSON.stringify({
            toolCalls: msg.toolCalls,
            toolResults: msg.toolResults,
            pendingEdits: msg.pendingEdits,
            editSummary: msg.editSummary,
            fileSnapshots: msg.fileSnapshots,
          })
        : undefined,
      attachmentName: msg.attachmentName ?? null,
      createdAt: msg.createdAt,
    };
  });
}

/** Title for a forked session — keeps the lineage visible in the sidebar. */
export function buildForkTitle(originalTitle: string): string {
  const base = originalTitle.trim() || 'New Chat';
  const title = base.endsWith(' (fork)') ? base : `${base} (fork)`;
  return title.slice(0, 80);
}
