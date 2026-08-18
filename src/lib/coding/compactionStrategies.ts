/**
 * Compaction Strategies — intra and inter compaction (Grok parity).
 *
 * Extends the existing compaction.ts (full-replace only) with:
 *   - Intra-compaction: tail-keep, per-step pass. Runs DURING a turn when
 *     context pressure builds mid-turn. Keeps the last N messages intact,
 *     summarizes everything before them.
 *   - Inter-compaction: chunked, between-turn pass. Runs BETWEEN turns.
 *     Splits the conversation into chunks and summarizes each chunk
 *     independently, preserving tool-call/result pairs.
 *
 * Both strategies are tool-pair-safe: a tool_call and its tool_result are
 * never split across a compaction boundary.
 */

import { codingAgentChat } from './tauri';
import { getAgent } from './agents';

// ── Types ──

export interface CompactionMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Tool call id — used to keep call/result pairs together. */
  toolCallId?: string;
  /** Whether this message is a tool call (vs tool result). */
  isToolCall?: boolean;
  /** Estimated token count. */
  tokens?: number;
}

export interface CompactionConfig {
  /** Max tokens before triggering intra-compaction. */
  intraThresholdTokens: number;
  /** Number of tail messages to keep intact during intra-compaction. */
  intraTailKeep: number;
  /** Max tokens per chunk during inter-compaction. */
  interChunkTokens: number;
  /** Model to use for compaction summaries. */
  compactionModel?: string;
  /** Minimum summary length (chars) to be considered non-degenerate. */
  minSummaryChars: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  intraThresholdTokens: 80_000,
  intraTailKeep: 10,
  interChunkTokens: 20_000,
  minSummaryChars: 100,
};

export interface CompactionResult {
  messages: CompactionMessage[];
  originalTokens: number;
  compactedTokens: number;
  strategy: 'intra' | 'inter' | 'none';
  summaryCount: number;
}

// ── Token estimation ──

export function estimateTokens(text: string): number {
  // ~4 chars per token heuristic
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(messages: CompactionMessage[]): number {
  return messages.reduce((sum, m) => sum + (m.tokens ?? estimateTokens(m.content)), 0);
}

// ── Tool-pair-safe selection ──

/**
 * Find a safe split point that doesn't break a tool_call/tool_result pair.
 * Returns the index to split at (everything before this index gets summarized).
 */
export function findSafeSplitPoint(
  messages: CompactionMessage[],
  targetIndex: number,
): number {
  // Clamp out-of-range indices (callers may pass current.length for "split
  // everything up to the last message").
  let idx = Math.min(Math.max(targetIndex, 0), messages.length);

  // Walk backwards to find a point that isn't between a tool call and its result
  while (idx > 0 && idx < messages.length) {
    const msg = messages[idx];
    // Don't split right after a tool call (its result follows)
    if (msg.isToolCall) {
      idx--;
      continue;
    }
    // Don't split on a tool result (its call precedes)
    if (msg.role === 'tool' && msg.toolCallId) {
      idx--;
      continue;
    }
    break;
  }

  return Math.max(1, idx); // Never summarize the system message
}

/**
 * Group messages into tool-pair-safe chunks.
 */
export function groupIntoChunks(
  messages: CompactionMessage[],
  maxChunkTokens: number,
): CompactionMessage[][] {
  const chunks: CompactionMessage[][] = [];
  let current: CompactionMessage[] = [];
  let currentTokens = 0;

  for (const msg of messages) {
    const msgTokens = msg.tokens ?? estimateTokens(msg.content);

    if (currentTokens + msgTokens > maxChunkTokens && current.length > 0) {
      // Find a safe split point (at the last message boundary)
      const splitIdx = findSafeSplitPoint(current, current.length - 1);
      chunks.push(current.slice(0, splitIdx));
      current = current.slice(splitIdx);
      currentTokens = estimateMessagesTokens(current);
    }

    current.push(msg);
    currentTokens += msgTokens;
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

// ── Summary quality checks ──

/**
 * Check if a summary is degenerate (too short, repetitive, or empty).
 * Modeled on Grok's is_degenerate_summary.
 */
export function isDegenerateSummary(summary: string, minChars: number = 100): boolean {
  const trimmed = summary.trim();
  if (trimmed.length < minChars) return true;

  // Check for excessive repetition (same sentence repeated)
  const sentences = trimmed.split(/[.!?]+/).filter((s) => s.trim().length > 10);
  if (sentences.length > 0) {
    const unique = new Set(sentences.map((s) => s.trim().toLowerCase()));
    if (unique.size < sentences.length * 0.3) return true;
  }

  // Check for placeholder patterns
  if (/^(summary|todo|tbd|placeholder|n\/a|none)\.?$/i.test(trimmed)) return true;

  return false;
}

// ── Intra-compaction ──

const INTRA_COMPACTION_PROMPT = `You are summarizing a coding agent conversation that is running out of context.
Summarize the conversation so far into a concise briefing that preserves:
1. The user's original goal and any corrections
2. Files created/modified and their current state
3. Errors encountered and how they were resolved
4. Current progress and next steps
5. Any important decisions or constraints

Be specific: include file paths, function names, error messages.
Do NOT include pleasantries, acknowledgments, or meta-commentary.
Output ONLY the summary, no preamble.`;

/**
 * Intra-compaction: summarize the head of the conversation, keep the tail.
 * Runs DURING a turn when context pressure builds.
 */
export async function intraCompact(
  messages: CompactionMessage[],
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): Promise<CompactionResult> {
  const totalTokens = estimateMessagesTokens(messages);

  if (totalTokens < config.intraThresholdTokens) {
    return {
      messages,
      originalTokens: totalTokens,
      compactedTokens: totalTokens,
      strategy: 'none',
      summaryCount: 0,
    };
  }

  // Split: summarize everything except the tail
  const tailStart = findSafeSplitPoint(messages, messages.length - config.intraTailKeep);
  const head = messages.slice(0, tailStart);
  const tail = messages.slice(tailStart);

  if (head.length < 3) {
    return {
      messages,
      originalTokens: totalTokens,
      compactedTokens: totalTokens,
      strategy: 'none',
      summaryCount: 0,
    };
  }

  // Build the summary prompt
  const headText = head
    .filter((m) => m.role !== 'system')
    .map((m) => `[${m.role}] ${m.content.slice(0, 2000)}`)
    .join('\n\n');

  let summary: string;
  try {
    const agent = getAgent('coder');
    const result = await codingAgentChat(
      config.compactionModel ?? agent?.model ?? 'local',
      [
        { role: 'system', content: INTRA_COMPACTION_PROMPT },
        { role: 'user', content: `Summarize this conversation:\n\n${headText.slice(0, 30000)}` },
      ],
    );
    summary = result?.content ?? '';
  } catch {
    // Fallback: heuristic summary
    summary = buildHeuristicSummary(head);
  }

  // Check for degenerate summary
  if (isDegenerateSummary(summary, config.minSummaryChars)) {
    summary = buildHeuristicSummary(head);
  }

  // Reconstruct: system + summary + tail
  const systemMsgs = messages.filter((m) => m.role === 'system');
  const summaryMsg: CompactionMessage = {
    role: 'system',
    content: `<compacted-history>\n${summary}\n</compacted-history>`,
    tokens: estimateTokens(summary),
  };

  const compacted = [...systemMsgs, summaryMsg, ...tail];
  const compactedTokens = estimateMessagesTokens(compacted);

  return {
    messages: compacted,
    originalTokens: totalTokens,
    compactedTokens,
    strategy: 'intra',
    summaryCount: 1,
  };
}

// ── Inter-compaction ──

const INTER_COMPACTION_PROMPT = `You are summarizing a chunk of a coding agent conversation.
Summarize this chunk concisely, preserving:
- File paths and code changes
- Errors and resolutions
- Decisions made
- Progress toward the goal
Output ONLY the summary.`;

/**
 * Inter-compaction: split into chunks, summarize each, reassemble.
 * Runs BETWEEN turns for deep compaction of very long conversations.
 */
export async function interCompact(
  messages: CompactionMessage[],
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): Promise<CompactionResult> {
  const totalTokens = estimateMessagesTokens(messages);

  // Separate system messages (never compacted)
  const systemMsgs = messages.filter((m) => m.role === 'system');
  const nonSystem = messages.filter((m) => m.role !== 'system');

  if (nonSystem.length < 6) {
    return {
      messages,
      originalTokens: totalTokens,
      compactedTokens: totalTokens,
      strategy: 'none',
      summaryCount: 0,
    };
  }

  // Group into chunks
  const chunks = groupIntoChunks(nonSystem, config.interChunkTokens);

  if (chunks.length <= 1) {
    return {
      messages,
      originalTokens: totalTokens,
      compactedTokens: totalTokens,
      strategy: 'none',
      summaryCount: 0,
    };
  }

  // Summarize each chunk (keep the last chunk intact for recent context)
  const summaries: string[] = [];
  const chunksToSummarize = chunks.slice(0, -1);
  const lastChunk = chunks[chunks.length - 1];

  for (const chunk of chunksToSummarize) {
    const chunkText = chunk
      .map((m) => `[${m.role}] ${m.content.slice(0, 1500)}`)
      .join('\n\n');

    try {
      const result = await codingAgentChat(
        config.compactionModel ?? 'local',
        [
          { role: 'system', content: INTER_COMPACTION_PROMPT },
          { role: 'user', content: chunkText.slice(0, 15000) },
        ],
      );
      const summary = result?.content ?? '';
      if (!isDegenerateSummary(summary, config.minSummaryChars)) {
        summaries.push(summary);
      } else {
        summaries.push(buildHeuristicSummary(chunk));
      }
    } catch {
      summaries.push(buildHeuristicSummary(chunk));
    }
  }

  // Reassemble
  const compactedSummary: CompactionMessage = {
    role: 'system',
    content: `<compacted-history chunks="${summaries.length}">\n${summaries.join('\n\n---\n\n')}\n</compacted-history>`,
  };

  const compacted = [...systemMsgs, compactedSummary, ...lastChunk];
  const compactedTokens = estimateMessagesTokens(compacted);

  return {
    messages: compacted,
    originalTokens: totalTokens,
    compactedTokens,
    strategy: 'inter',
    summaryCount: summaries.length,
  };
}

// ── Heuristic fallback summary ──

function buildHeuristicSummary(messages: CompactionMessage[]): string {
  const files = new Set<string>();
  const errors: string[] = [];
  const userMessages = messages.filter((m) => m.role === 'user');

  for (const msg of messages) {
    // Extract file paths
    const pathMatch = msg.content.match(/(?:^|\s)([\w/.-]+\.\w{1,5})(?:\s|$|:)/gm);
    if (pathMatch) {
      for (const p of pathMatch) {
        const cleaned = p.trim().replace(/:$/, '');
        if (cleaned.includes('/') || cleaned.includes('.')) {
          files.add(cleaned);
        }
      }
    }
    // Extract errors
    if (msg.content.includes('Error') || msg.content.includes('error')) {
      const errMatch = msg.content.match(/Error:?\s*(.{10,100})/);
      if (errMatch) errors.push(errMatch[1].trim());
    }
  }

  const parts: string[] = [];
  if (userMessages.length > 0) {
    parts.push(`User goal: ${userMessages[0].content.slice(0, 200)}`);
  }
  if (files.size > 0) {
    parts.push(`Files touched: ${[...files].slice(0, 15).join(', ')}`);
  }
  if (errors.length > 0) {
    parts.push(`Errors: ${errors.slice(0, 5).join('; ')}`);
  }
  parts.push(`Messages summarized: ${messages.length}`);

  return parts.join('\n');
}

// ── Unified compaction entry point ──

/**
 * Run the appropriate compaction strategy based on context pressure.
 * 1. If over intra threshold → intra-compact (fast, during turn)
 * 2. If still over after intra → inter-compact (deep, between turns)
 */
export async function autoCompact(
  messages: CompactionMessage[],
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): Promise<CompactionResult> {
  const totalTokens = estimateMessagesTokens(messages);

  // Stage 1: intra-compaction
  if (totalTokens > config.intraThresholdTokens) {
    const intraResult = await intraCompact(messages, config);
    if (intraResult.strategy !== 'none') {
      // Check if we need deeper compaction
      if (intraResult.compactedTokens > config.intraThresholdTokens * 0.8) {
        const interResult = await interCompact(intraResult.messages, config);
        return interResult;
      }
      return intraResult;
    }
  }

  return {
    messages,
    originalTokens: totalTokens,
    compactedTokens: totalTokens,
    strategy: 'none',
    summaryCount: 0,
  };
}
