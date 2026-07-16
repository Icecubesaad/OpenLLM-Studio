import { codingAgentChat } from './tauri';
import { CODING_TOOLS } from './tools';
import { ToolExecutor } from './toolExecutor';
import { getAgent, SUBAGENT_RESTRICTED_TOOLS } from './agents';
import type { AgentDefinition } from './agents';
import { applyOutputLimit, COMPLETION_PATTERNS } from './agentConstants';
import { getSubagentContextBudget, getOutputCapForModel } from './modelTiers';

// ─── Per-session model mutex ───
// Each session gets its own lock so subagents in different sessions can
// run in parallel. Subagents within the same session still serialize to
// avoid context corruption.

interface MutexState {
  queue: Array<() => void>;
  locked: boolean;
  reentrantCount: number;
}

const sessionMutexes = new Map<string, MutexState>();

function getOrCreateMutex(sessionId: string): MutexState {
  let mutex = sessionMutexes.get(sessionId);
  if (!mutex) {
    mutex = { queue: [], locked: false, reentrantCount: 0 };
    sessionMutexes.set(sessionId, mutex);
  }
  return mutex;
}

function cleanupMutex(sessionId: string): void {
  const mutex = sessionMutexes.get(sessionId);
  if (mutex && !mutex.locked && mutex.queue.length === 0) {
    sessionMutexes.delete(sessionId);
  }
}

export async function acquireModelMutex(sessionId: string = 'default'): Promise<void> {
  const mutex = getOrCreateMutex(sessionId);
  if (mutex.reentrantCount > 0) {
    mutex.reentrantCount++;
    return;
  }
  if (!mutex.locked) {
    mutex.locked = true;
    mutex.reentrantCount = 1;
    return;
  }
  return new Promise<void>((resolve) => {
    mutex.queue.push(resolve);
  });
}

export function releaseModelMutex(sessionId: string = 'default'): void {
  const mutex = sessionMutexes.get(sessionId);
  if (!mutex) return;
  if (mutex.reentrantCount > 1) {
    mutex.reentrantCount--;
    return;
  }
  mutex.reentrantCount = 0;
  if (mutex.queue.length > 0) {
    const next = mutex.queue.shift()!;
    next();
  } else {
    mutex.locked = false;
    cleanupMutex(sessionId);
  }
}

/** Wrap a model API call with mutex acquisition/release for a session. */
export async function callWithMutex<T>(fn: () => Promise<T>, sessionId: string = 'default'): Promise<T> {
  await acquireModelMutex(sessionId);
  try {
    return await fn();
  } finally {
    releaseModelMutex(sessionId);
  }
}

// ─── Subagent runtime ───

export interface SubagentParams {
  agentName: string;
  description: string;
  workspaceRoot: string;
  modelName: string;
  apiKey?: string | null;
  signal?: AbortSignal;
  onToken?: (token: string, agentName: string) => void;
  onToolDelta?: (delta: unknown, agentName: string) => void;
  onStep?: (step: number, total: number) => void;
  /** Session ID for per-session mutex isolation. Subagents in different
   *  sessions run in parallel; subagents in the same session serialize. */
  sessionId?: string;
  /** Optional per-call model override. Takes precedence over the agent's
   *  default model and the parent model. */
  modelOverride?: string;
  /** Context seed to inherit from the parent agent. Contains file reads,
   *  directory listings, and grep results the parent already performed.
   *  Injected as "## Parent Context" so the subagent doesn't waste steps
   *  re-discovering what the parent already knows. */
  contextSeed?: string;
}

export interface SubagentResult {
  result: string;
  stepsUsed: number;
  completed: boolean;
  /** Files the subagent read during its run. Used by the parent agent to
   *  avoid re-reading files the subagent already examined. */
  filesRead?: string[];
}

function estimateTokenCount(text: string): number {
  // Rough estimate: ~4 characters per token
  return Math.ceil(text.length / 4);
}

/**
 * Run a subagent with a restricted tool set and system prompt.
 * Uses the global model mutex so only one model call runs at a time.
 */
export async function runSubagent(params: SubagentParams): Promise<SubagentResult> {
  const { agentName, description, workspaceRoot, modelName, modelOverride, apiKey, signal, onToken, onToolDelta: _onToolDelta, onStep, sessionId, contextSeed } = params;

  const agentDef = getAgent(agentName);
  if (!agentDef) {
    return { result: `Error: Unknown agent "${agentName}"`, stepsUsed: 0, completed: false };
  }

  // Resolve effective model: explicit override > agent default > parent model
  const effectiveModel = modelOverride ?? agentDef.model ?? modelName;
  const effectiveCtx = getSubagentContextBudget(effectiveModel);

  const maxSteps = agentDef.maxSteps ?? 25;
  let systemPrompt = agentDef.systemPrompt || buildDefaultSubagentPrompt(agentDef);

  // Inject parent context seed so subagent doesn't re-discover what parent knows
  if (contextSeed) {
    systemPrompt += `\n\n## Parent Context\nThe parent agent has already gathered this information. Do NOT re-read these files or re-run these searches:\n${contextSeed}`;
  }

  // Build tool definitions filtered to this agent's allowed tools
  const allowedTools = getFilteredTools(agentDef);
  const agentToolsDefs = CODING_TOOLS.filter((t) => allowedTools.has(t.name));
  const toolDefs = agentToolsDefs.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(t.parameters).map(([name, param]) => [
            name,
            { type: param.type, description: param.description },
          ])
        ),
        required: Object.entries(t.parameters)
          .filter(([, param]) => param.required)
          .map(([name]) => name),
      },
    },
  }));

  // Create executor with all tools allowed (the restricted set is enforced by
  // the tool definitions sent to the model — the executor handles the full set
  // so that the subagent's tool output processing works for any allowed tool)
  const executor = new ToolExecutor(workspaceRoot, effectiveModel);
  executor.setModelName(effectiveModel);

  // Build initial messages
  let apiMessages: { role: string; content: string; tool_call_id?: string }[] = buildMessages(systemPrompt, description);

  let stepsUsed = 0;
  let completed = false;
  let lastResult = '';
  const filesRead = new Set<string>();
  const subagentToolCallIds = new Set<string>();
  const loopHistory: Array<{ toolName: string; primaryArg: string; searchHash: string; wasError: boolean }> = [];
  let consecutiveErrors = 0;

  for (let step = 0; step < maxSteps; step++) {
    executor.beginStep(step + 1);
    onStep?.(step + 1, maxSteps);

    // Inject remaining-step budget reminder so the subagent can pace itself
    const remainingSteps = maxSteps - step;
    apiMessages.push({
      role: 'system',
      content: `[SYSTEM: You have ${remainingSteps} of ${maxSteps} steps remaining. Pace yourself and call attempt_completion before you run out.]`,
    });

    // ─── Loop detection before API call ───
    // Inject corrective prompt if oscillation or repeat is detected
    if (step > 1) {
      const recentWindow = loopHistory.slice(-6);

      // Exact repeat: same (toolName + primaryArg) appeared 3+ times recently
      const seen = new Map<string, number>();
      let duplicateKey = '';
      for (const entry of recentWindow) {
        const key = loopDetectionKey(entry);
        const count = (seen.get(key) || 0) + 1;
        seen.set(key, count);
        if (count >= 3 && entry.primaryArg) { duplicateKey = key; break; }
      }

      // Oscillation: any key repeats >= 3 times across the full window
      let oscillationKey = '';
      if (!duplicateKey && recentWindow.length >= 6) {
        const allCounts = new Map<string, number>();
        for (const entry of recentWindow) {
          if (!entry.primaryArg) continue;
          const key = loopDetectionKey(entry);
          const count = (allCounts.get(key) || 0) + 1;
          allCounts.set(key, count);
          if (count >= 3) { oscillationKey = key; break; }
        }
      }

      // Consecutive errors on the same tool — chain with else-if to avoid
      // pushing multiple corrective system messages in the same turn.
      if (consecutiveErrors >= 3) {
        const lastTool = loopHistory.length > 0 ? loopHistory[loopHistory.length - 1].toolName : 'unknown';
        apiMessages.push({
          role: 'system',
          content: `[SYSTEM: The tool "${lastTool}" has failed ${consecutiveErrors} times in a row. Stop retrying this operation and call attempt_completion with what you have done so far.]`,
        });
        consecutiveErrors = 0;
      } else if (duplicateKey) {
        apiMessages.push({
          role: 'system',
          content: `[SYSTEM: You are repeating the same operation (${duplicateKey}). Stop and call attempt_completion with what you have done so far, or try a different approach.]`,
        });
      } else if (oscillationKey) {
        apiMessages.push({
          role: 'system',
          content: `[SYSTEM: You are oscillating between the same few operations (${oscillationKey}). Stop and call attempt_completion with a summary of what was accomplished.]`,
        });
      }
    }

    // Compact context before it grows past the trigger threshold
    if (shouldCompact(apiMessages, effectiveCtx)) {
      apiMessages = await compactMessages(apiMessages, effectiveModel);
    }

    let response: { content?: string; tool_calls?: Array<{ id: string; type?: string; function: { name: string; arguments?: string } }> } | undefined;
    try {
      const mutexSessionId = sessionId ?? 'default';
      response = await callWithMutex(async () => {
        if (apiKey) {
          return await codingAgentChat(effectiveModel, apiMessages, toolDefs, apiKey, null, undefined, signal, mutexSessionId);
        }
        return await codingAgentChat(effectiveModel, apiMessages, toolDefs, undefined, null, undefined, signal, mutexSessionId);
      }, mutexSessionId);
    } catch (err) {
      await executor.rollbackStep();
      lastResult = `Error: ${err instanceof Error ? err.message : String(err)}`;
      completed = false;
      break;
    }

    stepsUsed++;

    if (signal?.aborted) {
      await executor.rollbackStep();
      lastResult = '(stopped: user cancelled)';
      completed = true;
      break;
    }

    const content = response.content || '';
    const toolCalls = response.tool_calls || [];

    // Check for text-based completion patterns
    if (content && toolCalls.length === 0) {
      // No tool calls — check if agent is done
      const trimmed = content.trim();
      if (isCompletionText(trimmed) || step >= maxSteps - 1) {
        lastResult = trimmed;
        completed = true;
        break;
      }
    }

    // Process tool calls
    if (toolCalls.length > 0) {
      let allResults: { role: string; content: string; tool_call_id?: string }[] = [];
      let hasSuccessfulTool = false;

      for (const tc of toolCalls) {
        const toolName = tc.function?.name;
        let args: Record<string, unknown> = {};

        try {
          args = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          args = {};
        }

        subagentToolCallIds.add(tc.id);

        // Check this is an allowed tool
        if (!allowedTools.has(toolName)) {
          allResults.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: `Error: Tool "${toolName}" is not available for this agent. Available tools: ${Array.from(allowedTools).join(', ')}`,
          });
          continue;
        }

        // Execute tool (subagents auto-approve all tools)
        const execResult = await executor.executeToolWithLimits(toolName, args);
        let resultContent = execResult.result;

        // Handle approval-required tools — auto-approve for subagents
        if (execResult.needsApproval) {
          if (execResult.command) {
            resultContent = await executor.runApprovedCommand(execResult.command);
          } else {
            resultContent = 'Error: Tool requires approval but subagents cannot pause for approval.';
          }
        }

        resultContent = applyOutputLimit(resultContent, getOutputCapForModel(effectiveModel));

        // Track pending edits
        if (execResult.pendingEdit) {
          resultContent += ` [edit id: ${execResult.pendingEdit.id}]`;
        }

        const isError = resultContent.toLowerCase().startsWith('error');
        if (!isError) hasSuccessfulTool = true;

        allResults.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: resultContent,
        });

        // Track loop history
        let primaryArg = '';
        let searchHash = '';
        primaryArg = String(args.path || args.command || args.query || args.search || '');
        searchHash = String(args.search || '').slice(0, 80);
        loopHistory.push({ toolName, primaryArg, searchHash, wasError: isError });
        // Track files read for parent context inheritance
        if (toolName === 'read_file' && !isError && primaryArg) {
          filesRead.add(primaryArg);
        }
      }

      // Update consecutive error counter
      consecutiveErrors = hasSuccessfulTool ? 0 : consecutiveErrors + 1;

      // Add messages to the API conversation (assistant + tool results)
      apiMessages.push({
        role: 'assistant',
        content: content || '',
      });

      for (const r of allResults) {
        apiMessages.push(r as { role: 'tool'; content: string; tool_call_id: string });
      }

      // Stream token to parent if callback provided
      onToken?.(content, agentName);
    } else if (content) {
      // Text-only response with no tool calls
      apiMessages.push({ role: 'assistant', content });

      // Check if we should continue
      if (step >= maxSteps - 1) {
        lastResult = content;
        completed = true;
        break;
      }
    }

    // Check for completion via attempt_completion tool call.
    // The previous implementation checked response.content for "__COMPLETION__"
    // but that marker lives in the tool result, not the LLM's text output,
    // so the check never fired — causing an extra API call where the model
    // would ramble/hallucinate after seeing the completion marker in context.
    const hadAttemptCompletion = toolCalls.some(tc => tc.function?.name === 'attempt_completion');
    if (hadAttemptCompletion) {
      const attemptCall = toolCalls.find(tc => tc.function?.name === 'attempt_completion');
      let summary = 'Task complete';
      if (attemptCall) {
        try {
          const args = JSON.parse(attemptCall.function.arguments || '{}');
          summary = String(args.summary || args.result || 'Task complete');
        } catch {
          // Fall back to default summary if arguments are malformed.
        }
      }
      lastResult = summary;
      completed = true;
      break;
    }

    // Guard against empty responses
    if (!content && toolCalls.length === 0) {
      await executor.rollbackStep();
      lastResult = '(empty response)';
      completed = true;
      break;
    }

    // Check token budget — stop if we're getting too long
    const totalTokens = estimateTokenCount(JSON.stringify(apiMessages));
    if (totalTokens > effectiveCtx) {
      await executor.rollbackStep();
      lastResult = `(stopped: context budget exceeded after ${step + 1} steps)`;
      completed = true;
      break;
    }

    executor.endStep();
  }

  return { result: lastResult, stepsUsed, completed, filesRead: Array.from(filesRead) };
}

function getFilteredTools(agentDef: AgentDefinition): Set<string> {
  const allowed = agentDef.allowedTools === 'all'
    ? CODING_TOOLS.map((t) => t.name)
    : agentDef.allowedTools;
  return new Set(allowed.filter((n) => !SUBAGENT_RESTRICTED_TOOLS.has(n)));
}

function loopDetectionKey(entry: { toolName: string; primaryArg: string; searchHash: string }): string {
  return entry.searchHash && (entry.toolName === 'edit_file' || entry.toolName === 'write_file')
    ? `${entry.toolName}::${entry.primaryArg}::${entry.searchHash}`
    : `${entry.toolName}::${entry.primaryArg}`;
}

function buildMessages(
  systemPrompt: string,
  description: string,
): { role: string; content: string }[] {
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: description },
  ];
}

function buildDefaultSubagentPrompt(agentDef: AgentDefinition): string {
  const toolList = agentDef.allowedTools === 'all'
    ? 'all available tools'
    : agentDef.allowedTools.join(', ');
  return `You are "${agentDef.displayName}" — ${agentDef.description}.

Available tools: ${toolList}

Work autonomously and call attempt_completion when done. Keep responses concise and focused.`;
}

function isCompletionText(text: string): boolean {
  return COMPLETION_PATTERNS.some((p) => p.test(text));
}

// ─── Auto-compaction ───

export const COMPACTION_TRIGGER_RATIO = 0.75;
export const MIN_COMPACTION_MESSAGES = 8;

/**
 * Check if messages should be compacted.
 * Returns true if total estimated tokens > ratio * effectiveCtx.
 */
export function shouldCompact(
  messages: { role: string; content: string }[],
  effectiveCtx: number,
): boolean {
  if (messages.length < MIN_COMPACTION_MESSAGES) return false;
  const total = estimateTokenCount(JSON.stringify(messages));
  return total > effectiveCtx * COMPACTION_TRIGGER_RATIO;
}

/**
 * Compact middle messages, optionally using an LLM for summarization.
 * Preserves the first user message + last 2 tool turns + all system messages.
 * When modelName is provided, uses the compaction agent (a text-only model call)
 * to produce a rich summary instead of the heuristic aggregation.
 */
export async function compactMessages(
  messages: { role: string; content: string; tool_call_id?: string }[],
  modelName?: string,
): Promise<{ role: string; content: string; tool_call_id?: string }[]> {
  // Separate system messages (preserve them)
  const systemMessages = messages.filter((m) => m.role === 'system');
  const nonSystem = messages.filter((m) => m.role !== 'system');

  // Find first user message
  const firstUserIdx = nonSystem.findIndex((m) => m.role === 'user');
  const firstUser = firstUserIdx >= 0 ? [nonSystem[firstUserIdx]] : [];

  // Keep last 2 tool turns (a tool turn = assistant + following tool messages)
  const preservedTail: typeof nonSystem = [];
  let toolTurnCount = 0;
  for (let i = nonSystem.length - 1; i >= 0 && toolTurnCount < 2; i--) {
    const m = nonSystem[i];
    preservedTail.unshift(m);
    if (m.role === 'tool') {
      // Count backwards: this tool message is part of a turn. The turn starts
      // at the preceding assistant message.
    }
    if (m.role === 'assistant' && m.content) {
      toolTurnCount++;
    }
  }

  // Middle messages are what remains between first user and preserved tail
  const firstIdx = firstUserIdx >= 0 ? firstUserIdx + 1 : 0;
  const lastIdx = nonSystem.length - preservedTail.length;
  const middle = nonSystem.slice(firstIdx, lastIdx);

  if (middle.length === 0) return messages;

  // Try LLM-based summarization first
  let summary: string;
  if (modelName) {
    try {
      summary = await compactWithLLM(middle, modelName);
    } catch {
      summary = buildCompactionSummary(middle);
    }
  } else {
    summary = buildCompactionSummary(middle);
  }

  const compactedMiddle: { role: string; content: string } = {
    role: 'system',
    content: `[CONTEXT COMPACTION — REFERENCE ONLY] The following is a summary of earlier conversation that has been compacted to save space:\n\n${summary}`,
  };

  return [
    ...systemMessages,
    ...firstUser,
    compactedMiddle,
    ...preservedTail,
  ];
}

/**
 * Call the model with the compaction agent's system prompt to produce a
 * rich summary of the middle messages. No tools, no mutex — just a single
 * text generation call.
 */
async function compactWithLLM(
  middle: { role: string; content: string }[],
  modelName: string,
): Promise<string> {
  const { codingAgentChat } = await import('./tauri');
  const { getAgent } = await import('./agents');
  const compactionAgent = getAgent('compaction');
  const systemPrompt = compactionAgent?.systemPrompt ||
    'Summarize the following conversation preserving ALL important details: ' +
    'file paths, function names, bug descriptions, decisions made, and current task state.';

  const messages: { role: string; content: string }[] = [
    { role: 'system', content: systemPrompt },
    ...middle.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: 'Summarize the above conversation. Include all file paths, function names, decisions, and current task state.' },
  ];

  const response = await codingAgentChat(modelName, messages, [], null, null, undefined, undefined);
  return response.content?.trim() || buildCompactionSummary(middle);
}

function buildCompactionSummary(messages: { role: string; content: string }[]): string {
  const fileOps: string[] = [];
  const decisions: string[] = [];

  for (const m of messages) {
    const c = m.content || '';
    if (m.role === 'tool') {
      if (c.includes('Updated ') || c.includes('Created ') || c.includes('Deleted ') || c.includes('Renamed ')) {
        fileOps.push(c.split('\n')[0]);
      }
    } else if (m.role === 'assistant') {
      // Extract key decisions and conclusions
      const sentences = c.split(/[.!?\n]+/).filter((s) => s.trim().length > 20);
      if (sentences.length > 0) {
        decisions.push(sentences.slice(0, 2).join('. '));
      }
    }
  }

  const parts: string[] = [];
  if (fileOps.length > 0) {
    parts.push(`File operations (${fileOps.length}): ${fileOps.slice(0, 10).join('; ')}`);
  }
  if (decisions.length > 0) {
    parts.push(`Decisions: ${decisions.slice(0, 3).join(' | ')}`);
  }

  return parts.length > 0
    ? parts.join('\n\n')
    : `(${messages.length} messages were compacted)`;
}

// ─── Sliding-window compaction ───

export interface SlidingWindowCompactOptions {
  /** Number of recent turns to retain. */
  turnWindow?: number;
  /** Number of recent tool result messages to retain in full. */
  toolWindow?: number;
}

/**
 * Deterministic sliding-window compaction.
 *
 * Preserves:
 *   - the main system prompt + the latest [WORKING MEMORY] system message
 *   - the last `turnWindow` non-system turns (a turn starts with a user/assistant
 *     message and includes any contiguous tool messages that follow it)
 *   - the full content of the last `toolWindow` tool result messages
 *
 * Older tool results inside the kept window are replaced with a short placeholder.
 * This gives the model the recent context it needs without letting long tool
 * outputs dominate the context window.
 */
export function slidingWindowCompactMessages(
  messages: { role: string; content: string; tool_call_id?: string }[],
  options: SlidingWindowCompactOptions = {},
): { role: string; content: string; tool_call_id?: string }[] {
  const { turnWindow = 10, toolWindow = 3 } = options;

  const allSystemMessages = messages.filter((m) => m.role === 'system');
  // Preserve only the main system prompt (first non-[WORKING MEMORY] system message)
  // and the latest [WORKING MEMORY] system message. Older [WORKING MEMORY] blocks
  // contain stale step data and waste context budget.
  const mainSystemPrompt = allSystemMessages.find(
    (m) => !m.content.startsWith('[WORKING MEMORY]'),
  );
  const lastWorkingMemory = [...allSystemMessages].reverse().find(
    (m) => m.content.startsWith('[WORKING MEMORY]'),
  );
  const systemMessages = [
    ...(mainSystemPrompt ? [mainSystemPrompt] : []),
    ...(lastWorkingMemory ? [lastWorkingMemory] : []),
  ];

  const nonSystem = messages.filter((m) => m.role !== 'system');

  if (nonSystem.length === 0) return [...systemMessages];

  // Split non-system messages into turns. A turn starts at a user message and
  // includes the assistant message and any tool results that follow, up to the
  // next user message. If the conversation starts with an assistant/tool
  // message, that forms the first turn.
  const turns: Array<Array<{ role: string; content: string; tool_call_id?: string }>> = [];
  let currentTurn: Array<{ role: string; content: string; tool_call_id?: string }> = [];
  for (const m of nonSystem) {
    if (m.role === 'user') {
      if (currentTurn.length > 0) {
        turns.push(currentTurn);
      }
      currentTurn = [m];
    } else {
      if (currentTurn.length === 0 && turns.length === 0) {
        // Leading assistant/tool without a preceding user.
        currentTurn = [m];
      } else {
        currentTurn.push(m);
      }
    }
  }
  if (currentTurn.length > 0) {
    turns.push(currentTurn);
  }

  const keptTurns = turns.slice(-turnWindow);

  // Collect tool messages inside the kept window and decide which to summarize.
  const keptTools: Array<{ index: number; message: { role: string; content: string; tool_call_id?: string } }> = [];
  for (let i = 0; i < keptTurns.length; i++) {
    for (const m of keptTurns[i]) {
      if (m.role === 'tool') {
        keptTools.push({ index: i, message: m });
      }
    }
  }

  const toolsToKeepFull = new Set(
    keptTools.slice(-toolWindow).map(({ message }) => message.tool_call_id ?? message.content),
  );

  const compactedTurns = keptTurns.map((turn) =>
    turn.map((m) => {
      if (m.role !== 'tool') return m;
      const key = m.tool_call_id ?? m.content;
      if (toolsToKeepFull.has(key)) return m;
      return {
        ...m,
        content: '[Earlier tool result omitted to save context window]',
      };
    }),
  );

  return [...systemMessages, ...compactedTurns.flat()];
}
