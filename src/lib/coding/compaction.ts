/**
 * Full-replace context compaction for the coding agent.
 *
 * Modeled on Grok Build's structured full-replace pass: summarize the middle
 * of a long conversation into one authoritative system message so long
 * multi-step sessions keep intent, files, errors, and next steps without
 * blowing the context window.
 *
 * Cheap staged snipping (snip/microcompact) still lives in subagents.ts —
 * call that first, then this when pressure remains.
 */

import { codingAgentChat } from './tauri';
import { getAgent } from './agents';

/** Trigger LLM full-replace when estimated usage exceeds this fraction of budget. */
export const COMPACTION_TRIGGER_RATIO = 0.75;

/** Need at least this many messages before compacting (avoids early churn). */
export const MIN_COMPACTION_MESSAGES = 8;

/**
 * Cleaned summary shorter than this is treated as degenerate and retried
 * (or replaced with a heuristic fallback). Mirrors Grok's ~500-char floor.
 */
export const MIN_SUMMARY_CHARS = 400;

/** Max LLM attempts for a full-replace pass (first try + retries). */
export const MAX_COMPACTION_ATTEMPTS = 2;

/** How many recent tool-turns to keep verbatim after the summary. */
export const PRESERVED_TAIL_TOOL_TURNS = 2;

/** Head+tail char budget for tool results kept inside the preserved window. */
const TOOL_RESULT_HEAD = 1_200;
const TOOL_RESULT_TAIL = 1_800;

export type CompactableMessage = {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: unknown;
};

/**
 * Estimate tokens for a conversation.
 * Tool-call JSON is denser than prose → /3.5; plain text → /4.
 */
export function estimateConversationTokens(messages: CompactableMessage[]): number {
  let total = 0;
  for (const m of messages) {
    const textLen = m.content?.length || 0;
    total += Math.ceil(textLen / 4);
    if (m.tool_calls) {
      total += Math.ceil(JSON.stringify(m.tool_calls).length / 3.5);
    }
    if (m.tool_call_id) {
      total += Math.ceil(m.tool_call_id.length / 4);
    }
  }
  return total;
}

/**
 * True when we should run full-replace compaction.
 *
 * `observedPromptTokens` (from the last model metrics) is preferred when
 * higher than the local estimate — providers often count more accurately.
 */
export function shouldCompact(
  messages: CompactableMessage[],
  effectiveCtx: number,
  observedPromptTokens?: number | null,
): boolean {
  if (messages.length < MIN_COMPACTION_MESSAGES) return false;
  if (effectiveCtx <= 0) return false;
  const estimated = estimateConversationTokens(messages);
  const usage = Math.max(
    estimated,
    observedPromptTokens && observedPromptTokens > 0 ? observedPromptTokens : 0,
  );
  return usage > effectiveCtx * COMPACTION_TRIGGER_RATIO;
}

/**
 * Keep head + tail of large tool results so build/test error tails survive
 * long sessions (head-only truncation was a thrash source).
 */
export function compactToolResultForHistory(content: string): string {
  if (!content || content.length <= TOOL_RESULT_HEAD + TOOL_RESULT_TAIL + 40) {
    return content;
  }
  const head = content.slice(0, TOOL_RESULT_HEAD);
  const tail = content.slice(-TOOL_RESULT_TAIL);
  const omitted = content.length - TOOL_RESULT_HEAD - TOOL_RESULT_TAIL;
  return `${head}\n\n…[${omitted} chars omitted]…\n\n${tail}`;
}

/** Structured full-replace prompt (Grok-style sections, OPENLLM wording). */
export const FULL_REPLACE_COMPACTION_PROMPT = `You are a context compaction agent for a coding assistant. Create a detailed summary of the conversation so far so the agent can continue the task without the original messages.

Preserve technical substance. Drop greetings, pleasantries, and pure repetition.

Your summary MUST use these sections, in order:

1. Primary Request and Intent
   - What the user asked for and any later refinements.

2. Key Technical Concepts
   - Stack, frameworks, important types/APIs, architectural choices.

3. Files and Code
   - Paths read, created, or edited. Note important symbols and what changed.
   - Include enough detail to avoid re-reading everything from scratch.

4. Errors and Fixes
   - Failures (build/test/edit/command), root causes, and how they were fixed (or still open).

5. Current State and Next Steps
   - What is done, what remains, active todos, running processes if any.
   - The single best next action if work is incomplete.

6. User Messages
   - High-fidelity list of user instructions/corrections (not tool results).

Rules:
- Output ONLY the six sections as plain text. No preamble, no XML wrapper.
- Keep file paths, function names, error strings, and command outcomes exact.
- Prefer concrete facts over vague summaries.
- If a section has nothing, write "None." under that heading.`;

const REQUIRED_SECTION_HEADINGS = [
  /1\.\s*Primary Request/i,
  /2\.\s*Key Technical/i,
  /3\.\s*Files/i,
  /4\.\s*Errors/i,
  /5\.\s*Current State/i,
  /6\.\s*User Messages/i,
];

/** Strip fences/preamble and measure usable summary body. */
export function cleanCompactionSummary(raw: string): string {
  let text = (raw || '').trim();
  if (!text) return '';
  text = text.replace(/^(here('s| is) (a |the )?summary[:\s]*)/i, '').trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```\s*$/, '').trim();
  }
  return text;
}

/**
 * A summary is healthy when it is long enough and covers most required sections.
 * We require ≥4 of 6 section headings so slightly reworded headings still pass.
 */
export function isHealthyCompactionSummary(summary: string): boolean {
  const cleaned = cleanCompactionSummary(summary);
  if (cleaned.length < MIN_SUMMARY_CHARS) return false;
  const hits = REQUIRED_SECTION_HEADINGS.filter((re) => re.test(cleaned)).length;
  return hits >= 4;
}

export function isDegenerateCompactionSummary(summary: string): boolean {
  return !isHealthyCompactionSummary(summary);
}

/**
 * Facts that must survive compaction verbatim. An LLM summary can paraphrase
 * away the one constraint the user cared about, so explicit user constraints
 * and unresolved tool errors are re-appended to every summary.
 */
export function extractPinnedFacts(messages: CompactableMessage[]): string[] {
  const facts: string[] = [];
  for (const m of messages) {
    const content = m.content || '';
    if (m.role === 'user' && !content.startsWith('[SYSTEM:')) {
      for (const line of content.split(/\n+/)) {
        const trimmed = line.trim();
        if (
          trimmed.length >= 12 &&
          /\b(must|never|always|don't|do not|only|required|constraint)\b/i.test(trimmed)
        ) {
          facts.push(trimmed.length > 240 ? `${trimmed.slice(0, 240)}…` : trimmed);
        }
      }
    } else if (m.role === 'tool') {
      const first = (content.split('\n')[0] || '').trim();
      if (/^(error|failed|error:|failed:)|exit [1-9]/i.test(first)) {
        facts.push(first.slice(0, 200));
      }
    }
  }
  return [...new Set(facts)].slice(0, 12);
}

/** Append the pinned-facts block unless the summary already carries it. */
export function withPinnedFacts(summary: string, messages: CompactableMessage[]): string {
  if (summary.includes('## Pinned facts (verbatim)')) return summary;
  const facts = extractPinnedFacts(messages);
  if (facts.length === 0) return summary;
  return `${summary}\n\n## Pinned facts (verbatim)\n${facts.map((fact) => `- ${fact}`).join('\n')}`;
}

/** Heuristic fallback when the LLM fails or returns junk. */
export function buildHeuristicCompactionSummary(messages: CompactableMessage[]): string {
  const fileOps: string[] = [];
  const errors: string[] = [];
  const decisions: string[] = [];
  const userMsgs: string[] = [];

  for (const m of messages) {
    const c = m.content || '';
    if (m.role === 'user' && c && !c.startsWith('[SYSTEM:')) {
      userMsgs.push(c.length > 300 ? `${c.slice(0, 300)}…` : c);
    } else if (m.role === 'tool') {
      const first = c.split('\n')[0] || '';
      if (/Updated |Created |Deleted |Renamed |Applied patch|Wrote /i.test(first)) {
        fileOps.push(first.slice(0, 200));
      }
      if (/error|failed|not found|exit [1-9]/i.test(c.slice(0, 500))) {
        errors.push(first.slice(0, 200));
      }
    } else if (m.role === 'assistant') {
      const sentences = c.split(/[.!?\n]+/).filter((s) => s.trim().length > 20);
      if (sentences.length > 0) {
        decisions.push(sentences.slice(0, 2).join('. ').slice(0, 240));
      }
    }
  }

  const uniq = (arr: string[], n: number) => [...new Set(arr)].slice(0, n);

  return withPinnedFacts([
    '1. Primary Request and Intent',
    userMsgs[0] || 'Continue the coding task from prior context.',
    '',
    '2. Key Technical Concepts',
    decisions.length > 0 ? uniq(decisions, 5).map((d) => `- ${d}`).join('\n') : 'None.',
    '',
    '3. Files and Code',
    fileOps.length > 0 ? uniq(fileOps, 12).map((f) => `- ${f}`).join('\n') : 'None.',
    '',
    '4. Errors and Fixes',
    errors.length > 0 ? uniq(errors, 8).map((e) => `- ${e}`).join('\n') : 'None.',
    '',
    '5. Current State and Next Steps',
    `Compacted ${messages.length} earlier messages. Resume from the preserved recent tool turns below.`,
    '',
    '6. User Messages',
    userMsgs.length > 0 ? uniq(userMsgs, 6).map((u) => `- ${u}`).join('\n') : 'None.',
  ].join('\n'), messages);
}

/**
 * Split history into: system msgs, first user, middle (to summarize),
 * and a tool-pair-safe tail of recent turns.
 */
export function splitForFullReplace(
  messages: CompactableMessage[],
  tailToolTurns: number = PRESERVED_TAIL_TOOL_TURNS,
): {
  systemMessages: CompactableMessage[];
  firstUser: CompactableMessage[];
  middle: CompactableMessage[];
  preservedTail: CompactableMessage[];
} {
  const systemMessages = messages.filter((m) => m.role === 'system');
  const nonSystem = messages.filter((m) => m.role !== 'system');

  const firstUserIdx = nonSystem.findIndex((m) => m.role === 'user');
  const firstUser = firstUserIdx >= 0 ? [nonSystem[firstUserIdx]] : [];

  const preservedTail: CompactableMessage[] = [];
  let toolTurnCount = 0;
  for (let i = nonSystem.length - 1; i >= 0 && toolTurnCount < tailToolTurns; i--) {
    const m = nonSystem[i];
    preservedTail.unshift(m);
    if (m.role === 'assistant') {
      toolTurnCount++;
    }
  }

  const tailStart = nonSystem.length - preservedTail.length;
  const middleStart = firstUserIdx >= 0 ? firstUserIdx + 1 : 0;
  let middle = nonSystem.slice(middleStart, Math.max(middleStart, tailStart));

  if (firstUserIdx >= tailStart) {
    middle = [];
  }

  return { systemMessages, firstUser, middle, preservedTail };
}

export type FullReplaceOptions = {
  modelName: string;
  apiKey?: string | null;
  /** Optional provider hint for cloud models. */
  provider?: string | null;
  signal?: AbortSignal;
  /** Override max LLM attempts (default MAX_COMPACTION_ATTEMPTS). */
  maxAttempts?: number;
};

/**
 * Call the model to produce a structured full-replace summary.
 * Retries once on degenerate output; falls back to heuristic.
 */
export async function sampleFullReplaceSummary(
  middle: CompactableMessage[],
  options: FullReplaceOptions,
): Promise<{ summary: string; usedLlm: boolean; attempts: number }> {
  if (middle.length === 0) {
    return { summary: buildHeuristicCompactionSummary([]), usedLlm: false, attempts: 0 };
  }

  const maxAttempts = options.maxAttempts ?? MAX_COMPACTION_ATTEMPTS;
  const compactionAgent = getAgent('compaction');
  const systemPrompt =
    compactionAgent?.systemPrompt || FULL_REPLACE_COMPACTION_PROMPT;

  const middleForModel = trimMiddleForCompactionCall(middle);

  let attempts = 0;
  let lastClean = '';

  for (let i = 0; i < maxAttempts; i++) {
    attempts++;
    try {
      const retryNote =
        i === 0
          ? 'Summarize the above conversation using the required six sections.'
          : 'Your previous summary was too short or missing sections. Expand with concrete file paths, errors, and next steps. Use all six numbered sections.';

      const messages: { role: string; content: string }[] = [
        { role: 'system', content: systemPrompt },
        ...middleForModel.map((m) => ({
          role: m.role === 'tool' ? 'user' : m.role,
          content:
            m.role === 'tool'
              ? `[tool result${m.tool_call_id ? ` ${m.tool_call_id}` : ''}]\n${m.content}`
              : m.content,
        })),
        { role: 'user', content: retryNote },
      ];

      const response = await codingAgentChat(
        options.modelName,
        messages,
        [],
        options.apiKey ?? null,
        options.provider ?? null,
        undefined,
        options.signal,
        undefined,
        90_000,
      );

      const cleaned = cleanCompactionSummary(response.content || '');
      lastClean = cleaned;
      if (isHealthyCompactionSummary(cleaned)) {
        return { summary: withPinnedFacts(cleaned, middle), usedLlm: true, attempts };
      }
    } catch {
      // try again or fall through to heuristic
    }
  }

  if (lastClean.length >= MIN_SUMMARY_CHARS / 2) {
    return {
      summary: withPinnedFacts(
        `${lastClean}\n\n(Note: summary was incomplete; recent tool turns below are authoritative.)`,
        middle,
      ),
      usedLlm: true,
      attempts,
    };
  }

  return {
    summary: buildHeuristicCompactionSummary(middle),
    usedLlm: false,
    attempts,
  };
}

/** Keep middle under ~100k chars so the compaction call itself fits. */
function trimMiddleForCompactionCall(middle: CompactableMessage[]): CompactableMessage[] {
  const MAX_CHARS = 100_000;
  let total = middle.reduce((s, m) => s + (m.content?.length || 0), 0);
  if (total <= MAX_CHARS) return middle;

  const result = middle.map((m) => ({ ...m }));
  for (let i = 0; i < result.length && total > MAX_CHARS; i++) {
    const idx =
      Math.floor(result.length / 2) +
      (i % 2 === 0 ? Math.floor(i / 2) : -Math.ceil(i / 2));
    if (idx < 0 || idx >= result.length) continue;
    const m = result[idx];
    if (m.role === 'tool' && m.content.length > 800) {
      const next = `${m.content.slice(0, 400)}\n…\n${m.content.slice(-300)}`;
      total -= m.content.length - next.length;
      result[idx] = { ...m, content: next };
    }
  }
  return result;
}

export type FullReplaceResult = {
  messages: CompactableMessage[];
  summary: string;
  usedLlm: boolean;
  attempts: number;
  tokensBefore: number;
  tokensAfter: number;
};

/**
 * Full-replace compaction: summarize the middle of the conversation into one
 * system message, keep system prompts + first user + recent tool turns.
 */
export async function fullReplaceCompact(
  messages: CompactableMessage[],
  options: FullReplaceOptions,
): Promise<FullReplaceResult> {
  const tokensBefore = estimateConversationTokens(messages);
  const { systemMessages, firstUser, middle, preservedTail } = splitForFullReplace(messages);

  if (middle.length === 0) {
    return {
      messages,
      summary: '',
      usedLlm: false,
      attempts: 0,
      tokensBefore,
      tokensAfter: tokensBefore,
    };
  }

  const { summary, usedLlm, attempts } = await sampleFullReplaceSummary(middle, options);

  // Drop stale working-memory / prior compaction blocks — caller re-injects WM.
  const keptSystem = systemMessages.filter(
    (m) =>
      !m.content.startsWith('[WORKING MEMORY]') &&
      !m.content.startsWith('[CONTEXT COMPACTION'),
  );

  const compactedMiddle: CompactableMessage = {
    role: 'system',
    content:
      `[CONTEXT COMPACTION — authoritative summary of earlier work]\n` +
      `The following replaces ${middle.length} earlier messages. ` +
      `Trust this summary plus the recent tool turns that follow.\n\n${summary}`,
  };

  const next = [...keptSystem, ...firstUser, compactedMiddle, ...preservedTail];

  return {
    messages: next,
    summary,
    usedLlm,
    attempts,
    tokensBefore,
    tokensAfter: estimateConversationTokens(next),
  };
}

/**
 * Compact middle messages (compat wrapper used by subagents).
 * Prefers full-replace LLM summary; falls back to heuristic.
 */
export async function compactMessages(
  messages: CompactableMessage[],
  modelName?: string,
  apiKey?: string | null,
  provider?: string | null,
  signal?: AbortSignal,
): Promise<CompactableMessage[]> {
  if (!modelName) {
    const { systemMessages, firstUser, middle, preservedTail } = splitForFullReplace(messages);
    if (middle.length === 0) return messages;
    const summary = buildHeuristicCompactionSummary(middle);
    return [
      ...systemMessages.filter((m) => !m.content.startsWith('[WORKING MEMORY]')),
      ...firstUser,
      {
        role: 'system',
        content:
          `[CONTEXT COMPACTION — authoritative summary of earlier work]\n` +
          `The following replaces ${middle.length} earlier messages.\n\n${summary}`,
      },
      ...preservedTail,
    ];
  }

  const result = await fullReplaceCompact(messages, {
    modelName,
    apiKey,
    provider,
    signal,
  });
  return result.messages;
}
