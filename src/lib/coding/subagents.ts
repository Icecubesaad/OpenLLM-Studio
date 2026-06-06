import { codingAgentChat } from './tauri';
import { CODING_TOOLS } from './tools';
import { ToolExecutor } from './toolExecutor';
import { getAgent, SUBAGENT_RESTRICTED_TOOLS } from './agents';
import type { AgentDefinition } from './agents';
import { isSmallLocalModel, applyOutputLimit } from './agentConstants';

// ─── Global model mutex ───

let mutexQueue: Array<() => void> = [];
let mutexLocked = false;
let mutexReentrantCount = 0;

export async function acquireModelMutex(): Promise<void> {
  // Re-entrant: if we already hold the mutex, allow re-entry
  if (mutexReentrantCount > 0) {
    mutexReentrantCount++;
    return;
  }
  if (!mutexLocked) {
    mutexLocked = true;
    mutexReentrantCount = 1;
    return;
  }
  return new Promise<void>((resolve) => {
    mutexQueue.push(resolve);
  });
}

export function releaseModelMutex(): void {
  // Re-entrant: decrement count and only actually release when all nested calls unwind
  if (mutexReentrantCount > 1) {
    mutexReentrantCount--;
    return;
  }
  mutexReentrantCount = 0;
  if (mutexQueue.length > 0) {
    const next = mutexQueue.shift()!;
    next();
  } else {
    mutexLocked = false;
  }
}

/** Wrap a model API call with mutex acquisition/release. */
export async function callWithMutex<T>(fn: () => Promise<T>): Promise<T> {
  await acquireModelMutex();
  try {
    return await fn();
  } finally {
    releaseModelMutex();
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
}

export interface SubagentResult {
  result: string;
  stepsUsed: number;
  completed: boolean;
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
  const { agentName, description, workspaceRoot, modelName, apiKey, signal, onToken, onToolDelta: _onToolDelta, onStep } = params;

  const agentDef = getAgent(agentName);
  if (!agentDef) {
    return { result: `Error: Unknown agent "${agentName}"`, stepsUsed: 0, completed: false };
  }

  const isSmall = isSmallLocalModel(modelName);
  const maxSteps = agentDef.maxSteps ?? 25;
  const systemPrompt = agentDef.systemPrompt || buildDefaultSubagentPrompt(agentDef);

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
  const executor = new ToolExecutor(workspaceRoot, modelName);
  executor.setModelName(modelName);

  // Build initial messages
  const apiMessages = buildMessages(systemPrompt, description, isSmall);

  let stepsUsed = 0;
  let completed = false;
  let lastResult = '';
  const subagentToolCallIds = new Set<string>();
  const loopHistory: Array<{ toolName: string; primaryArg: string; searchHash: string; wasError: boolean }> = [];
  let consecutiveErrors = 0;

  for (let step = 0; step < maxSteps; step++) {
    onStep?.(step + 1, maxSteps);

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

    // Call API with mutex
    const response = await callWithMutex(async () => {
      if (apiKey) {
        return await codingAgentChat(modelName, apiMessages, toolDefs, apiKey, null, undefined, signal);
      }
      return await codingAgentChat(modelName, apiMessages, toolDefs, undefined, null, undefined, signal);
    });

    stepsUsed++;

    if (signal?.aborted) {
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

        resultContent = applyOutputLimit(resultContent, isSmall);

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
      lastResult = '(empty response)';
      completed = true;
      break;
    }

    // Check token budget — stop if we're getting too long
    const totalTokens = estimateTokenCount(JSON.stringify(apiMessages));
    if (totalTokens > 24000) {
      lastResult = `(stopped: context budget exceeded after ${step + 1} steps)`;
      completed = true;
      break;
    }
  }

  return { result: lastResult, stepsUsed, completed };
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
  _isSmall: boolean,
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

const COMPLETION_PATTERNS_SUBAGENT = [
  /\btask\s+(is\s+)?(complete|completed|finished|done)/i,
  /\b(done|finished|complete)\b/i,
];

function isCompletionText(text: string): boolean {
  return COMPLETION_PATTERNS_SUBAGENT.some((p) => p.test(text));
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
 * Compact middle messages using a compaction agent.
 * Preserves the first user message + last 2 tool turns + all system messages.
 * Returns the compacted message array.
 */
export function compactMessages(
  messages: { role: string; content: string; tool_call_id?: string }[],
): { role: string; content: string; tool_call_id?: string }[] {
  // Separate system messages (preserve them)
  const systemMessages = messages.filter((m) => m.role === 'system');
  const nonSystem = messages.filter((m) => m.role !== 'system');

  if (nonSystem.length < MIN_COMPACTION_MESSAGES) return messages;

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
      // Check if this assistant had tool calls — if not, it's a text turn
      toolTurnCount++;
    }
  }

  // Middle messages are what remains between first user and preserved tail
  const firstIdx = firstUserIdx >= 0 ? firstUserIdx + 1 : 0;
  const lastIdx = nonSystem.length - preservedTail.length;
  const middle = nonSystem.slice(firstIdx, lastIdx);

  if (middle.length < 3) return messages;

  // Build a summary of the middle section
  const summary = buildCompactionSummary(middle);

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
