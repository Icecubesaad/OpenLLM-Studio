/**
 * Headless AgentRunner — extracted core agent loop from AgentChatPanel.tsx.
 *
 * This class runs the autonomous coding agent without any React dependency.
 * It communicates with callers via callbacks, making it unit-testable and
 * reusable in CLI/benchmark/evaluation contexts.
 */

import { ToolExecutor } from './toolExecutor';
import {
  codingAgentChat,
  agentLog,
  logFlow,
  type ChatCompletionResult,
  readWorkspaceFile,
} from './tauri';
import { foldSystemMessages } from './messageCompat';
import { parseToolCallsFromResponse } from './toolCallParser';
import { getToolsForModel, adaptToolsForModel, type AgentMode } from './tools';
import { AgentPhase } from './agentState';
import { packAgentContextDelta, type WmSnapshot } from './contextPacker';
import { runPreToolUseHooks, runPostToolBatchHooks, runStopHooks } from './hooks';
import { inferModelTier, getOutputCapForModel, getToolAllowlist, isNinerouterModel } from './modelTiers';
import { shouldCompact, stagedCompact, type CompactionState } from './subagents';
import {
  fullReplaceCompact,
  estimateConversationTokens,
  compactToolResultForHistory,
} from './compaction';
import { intraCompact, interCompact, type CompactionMessage } from './compactionStrategies';
import { getAgentBrain, invalidateAgentBrainCache } from './agentBrain';
import {
  acquireWorkspaceRunLease,
  hasActiveWorkspaceRun,
  WorkspaceLeaseBusyError,
} from './workspaceLease';
import { computeStuckScore } from './stuckDetection';
import { SessionRecorder, CircuitBreakerOpenError, isTransientModelError } from './resilience';
import type { PendingEdit, AgentMessage, ToolCallResult, ToolCall, ToolResultItem } from './types';
import {
  MAX_AGENT_STEPS,
  PLAN_PROMPT,
  MAX_PLAN_STEPS,
  ACTION_HINT_PROMPT,
  MAX_TEXT_RETRIES,
  MAX_EMPTY_RESPONSE_RETRIES,
  MAX_ZERO_CONTENT_STEPS,
  MAX_READONLY_EXPLORATION_STEPS,
  MAX_RATE_LIMIT_RETRIES,
  REREAD_COOLDOWN_STEPS,
  FAILED_EDIT_THRESHOLD,
    DEFAULT_EFFECTIVE_CTX,
  MODEL_TURN_TIMEOUT_MS,
  applyOutputLimit,
} from './agentConstants';
import { getSystemPromptForModel } from './prompts';
import { STUCK_RECOVERY_COOLDOWN_STEPS } from './stuckDetection';
import { runVerificationGate } from './verification';
import { isPlanMarkdownPath } from './planPaths';
import { withPersonaExtra } from './personas';
import {
  approvalGranted,
  approvalScope,
  type ToolApprovalHandler,
  type ToolApprovalRequest,
  type ToolApprovalResult,
} from './approval';
import {
  createReminderRunState,
  DEFAULT_REMINDER_POLICY,
  evaluateTodoGate,
  evaluateTodoNudge,
  systemReminderMessage,
  type ReminderPolicy,
  type ReminderRunState,
} from './reminders';
import { NINEROUTER_API_KEY } from "./ninerouterKey";
import {
  TODO_NEWLINE_ITEM_RE,
  TODO_COMMA_SPLIT_RE,
  isTodoDone,
  isTodoInProgress,
  stripTodoMarker,
} from './todoMarkers';
import { chooseLocalModel } from './localModelDispatcher';

function createGenerationRequestId(sessionId: string | undefined, step: number, attempt: number): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `agent-${sessionId ?? 'anonymous'}-${step}-${attempt}-${random}`;
}

/**
 * OPERATE: small-model-first routing for routine turns. Reads the opt-in policy
 * and local model list from localStorage only; if either is missing or invalid
 * the requested model is returned unchanged (zero behavior change).
 */
function resolveRoutineLocalModel(
  requestedModel: string,
  isPlanMode: boolean,
  estimatedTokens: number,
): string {
  try {
    if (isPlanMode || typeof localStorage === 'undefined') return requestedModel;
    const rawPolicy = localStorage.getItem('openllm.smallModelPolicy');
    const rawModels = localStorage.getItem('openllm.localModels');
    if (!rawPolicy || !rawModels) return requestedModel;
    const policy = JSON.parse(rawPolicy) as {
      enabled?: boolean;
      maxParamsB?: number;
      preferSmall?: boolean;
    };
    const models = JSON.parse(rawModels) as Array<{
      name: string;
      sizeGb: number;
      tokensPerSecond?: number;
    }>;
    if (!policy?.enabled || !Array.isArray(models) || models.length === 0) return requestedModel;
    const decision = chooseLocalModel(
      models,
      { kind: 'routine', estimatedTokens },
      {
        enabled: policy.enabled,
        maxParamsB: typeof policy.maxParamsB === 'number' ? policy.maxParamsB : 8,
        preferSmall: policy.preferSmall !== false,
      },
    );
    return decision.chosen ?? requestedModel;
  } catch {
    return requestedModel;
  }
}

const activeAgentRuns = new Map<string, number>();

function createAgentRunId(sessionId: string | undefined, workspaceRoot: string): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const workspace = normalizeRunWorkspace(workspaceRoot).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-48) || 'workspace';
  return `agent-run-${sessionId ?? 'headless'}-${workspace}-${Date.now().toString(36)}-${random}`;
}

function normalizeRunWorkspace(root: string): string {
  const normalized = root.trim().replace(/\\/g, '/');
  const trimmed = normalized.replace(/\/+$/, '');
  const stable = trimmed || (normalized.startsWith('/') ? '/' : normalized);
  return /^[A-Za-z]:\//.test(stable) ? stable.toLowerCase() : stable;
}

function registerActiveAgentRun(workspaceRoot: string): string {
  const key = normalizeRunWorkspace(workspaceRoot);
  activeAgentRuns.set(key, (activeAgentRuns.get(key) ?? 0) + 1);
  return key;
}

function unregisterActiveAgentRun(key: string): void {
  const count = activeAgentRuns.get(key) ?? 0;
  if (count <= 1) activeAgentRuns.delete(key);
  else activeAgentRuns.set(key, count - 1);
}

/** True while a main agent loop is executing in the workspace. */
export function hasActiveAgentRun(workspaceRoot: string): boolean {
  return hasActiveWorkspaceRun(workspaceRoot) || (activeAgentRuns.get(normalizeRunWorkspace(workspaceRoot)) ?? 0) > 0;
}

/**
 * Classify a raw generation failure into a user-actionable error string.
 * Keeps the "Error: …" prefix contract so AgentChatPanel can render Retry.
 */
export function classifyGenerationError(raw: string): string {
  const text = (raw || '').trim() || 'Unknown error';

  // Provider rejected a parameter (e.g. GLM [1210] temperature decimals).
  // This is OUR bug to absorb, not the user's — show one clean line and
  // note the automatic retry, never the raw JSON blob.
  if (/\[1210\]|temperature parameter is illegal|限制小数点/i.test(text)) {
    return 'The model provider rejected this request (unsupported temperature value). It has been adjusted automatically — try again.';
  }
  // 9router auth: "Invalid API key" on a proxy-routed model means the Bearer
  // token is wrong/missing — the proxy key rides in Settings → OpenRouter key.
  if (/invalid.?api.?key/i.test(text)) {
    return `${text}\n\nHint: The 9router proxy rejected the API key. Paste your 9router key into Settings → Integrations → OpenRouter → API Key, then retry. (Any model under the 9router catalog uses that key as its Bearer token.)`;
  }
  // Circuit-breaker wrapper noise: extract only the underlying cause.
  const circuitMatch = text.match(/\[CIRCUIT BREAKER\][^(]*\(([^)]+)\)/);
  if (circuitMatch) {
    return classifyGenerationError(circuitMatch[1]);
  }
  if (/401|unauthorized|invalid.?api.?key|api.?key.*(missing|required|invalid)|no api key/i.test(text)) {
    return `${text}\n\nHint: Add or refresh your API key in Settings.`;
  }
  if (/model.*(not found|unavailable|unknown|does not exist)|no model|select a model|model_not_found/i.test(text)) {
    return `${text}\n\nHint: Select an available model in the model picker.`;
  }
  if (/ECONNREFUSED|ENOTFOUND|fetch failed|network|timed?\s*out|timeout|socket hang up|Failed to fetch/i.test(text)) {
    return `${text}\n\nHint: Network or local daemon is down — check connectivity and that the model runtime is running.`;
  }
  if (/rate.?limit|429|too many requests|quota/i.test(text)) {
    return `${text}\n\nHint: Rate limited — wait a moment and retry.`;
  }
  if (/\b(?:500|502|503|504|505)\b|internal server error|bad gateway|service unavailable|gateway timeout/i.test(text)) {
    return `${text}\n\nHint: Server error (5xx) — the model provider is having issues. Retry in a moment.`;
  }
  if (/\bcircuit.?breaker\b|endpoint.?down|connection.?refused/i.test(text)) {
    return `${text}\n\nHint: Model endpoint is down or circuit breaker tripped. The system will auto-recover.`;
  }
  return text;
}

/** A chat message as consumed/produced by the runner. Includes `system`. */
export interface RunnerChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: ToolCallResult[];
}

export interface PlanStepState {
  description: string;
  done: boolean;
  /** Marked `[•]` (in progress) by todowrite. At most one per list. */
  inProgress?: boolean;
}

export interface PlanState {
  goal?: string;
  steps: PlanStepState[];
  /** Lifecycle for the agent plan document / task list. */
  status?: 'active' | 'completed';
  /** Full plan.md (or similar) markdown when the agent wrote a plan file. */
  documentContent?: string;
}

export {
  OPENLLM_PLANS_DIR,
  isPlanMarkdownPath,
  isOpenllmPlansPath,
  resolvePlanWritePath,
} from './planPaths';

/** Split a raw todowrite `items` string into checklist lines. */
export function parseTodoItemsList(rawItems: string): string[] {
  if (!rawItems.trim()) return [];
  // Marker class must include in-progress markers ([•]/[-]/[.]/[~]); matching
  // only [ ] and [x] collapsed in-progress-heavy lists into one item.
  const hasNewlineSeparation = TODO_NEWLINE_ITEM_RE.test(rawItems);
  if (hasNewlineSeparation) {
    return rawItems.split('\n').map((s) => s.trim()).filter(Boolean);
  }
  return rawItems.split(TODO_COMMA_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
}

/** Convert todowrite item strings ("[x] Foo" / "[ ] Bar") into a PlanState. */
export function planStateFromTodoItems(
  items: string[],
  opts?: { goal?: string; documentContent?: string; status?: PlanState['status'] },
): PlanState {
  const steps: PlanStepState[] = items
    .map((raw): PlanStepState | null => {
      const item = raw.trim();
      if (!item) return null;
      const done = isTodoDone(item);
      const inProgress = isTodoInProgress(item);
      const description = stripTodoMarker(item)
        // Strip legacy global/chat prefixes if present.
        .replace(/^\[Project\]\s*/i, '')
        .replace(/^\[Chat\]\s*/i, '')
        .trim();
      if (!description) return null;
      return inProgress
        ? { description, done, inProgress: true }
        : { description, done };
    })
    .filter((s): s is PlanStepState => s !== null);

  const allDone = steps.length > 0 && steps.every((s) => s.done);
  return {
    goal: opts?.goal ?? 'Tasks',
    steps,
    documentContent: opts?.documentContent,
    status: opts?.status ?? (allDone ? 'completed' : 'active'),
  };
}

/**
 * Recover this chat's latest todo checklist from transcript tool results.
 * Todos are session-local; never read workspace-global task files here.
 */
export function todosFromAgentMessages(
  messages: Array<{
    toolResults?: Array<{ toolName: string; args?: Record<string, unknown>; content?: string }>;
  }>,
): string[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const trs = messages[i].toolResults;
    if (!trs?.length) continue;
    for (let j = trs.length - 1; j >= 0; j--) {
      const tr = trs[j];
      if (tr.toolName !== 'todowrite') continue;
      const fromArgs = String(tr.args?.items ?? '');
      if (fromArgs.trim()) {
        const parsed = parseTodoItemsList(fromArgs);
        if (parsed.length > 0) return parsed;
      }
      const content = tr.content || '';
      const items: string[] = [];
      for (const line of content.split('\n')) {
        const m = line.match(/^\s*\d+\.\s+(\[[x ]\].*)$/i);
        if (m) items.push(m[1].trim());
      }
      if (items.length > 0) return items;
    }
  }
  return [];
}

/** Events surfaced to consumers when a tool completes. These are emitted
 *  directly from the execution path so they are durable even when the run
 *  finishes before UI effects can observe transient state. */
export type AgentToolEvent =
  | { type: 'command'; command: string; output: string; sessionId?: string }
  | { type: 'edit'; path: string; editId?: string; added: number; removed: number; sessionId?: string }
  | { type: 'contextFile'; path: string; sessionId?: string }
  | { type: 'file'; operation: 'create' | 'delete' | 'rename' | 'create_directory'; path: string; sessionId?: string }
  | { type: 'plan'; path: string; sessionId?: string }
  | { type: 'git'; operation: string; result: string; sessionId?: string };

/** Parse a markdown checklist into a PlanState. Supports `- [ ]`, `* [ ]`, and `1. [ ]` items. */
export function parsePlanMarkdown(content: string): PlanState | null {
  const lines = content.split('\n');
  const steps: PlanStepState[] = [];
  let goal: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{1,2}\s+(.+)$/);
    if (headingMatch && !goal) {
      goal = headingMatch[1].trim();
      continue;
    }

    const checkMatch = line.match(/^[-*]\s*\[([ xX/])\]\s*(.+)$/);
    if (checkMatch) {
      steps.push({
        description: checkMatch[2].trim(),
        done: checkMatch[1].toLowerCase() === 'x',
      });
      continue;
    }

    const numberedCheckMatch = line.match(/^\d+\.\s*\[([ xX/])\]\s*(.+)$/);
    if (numberedCheckMatch) {
      steps.push({
        description: numberedCheckMatch[2].trim(),
        done: numberedCheckMatch[1].toLowerCase() === 'x',
      });
    }
  }

  if (steps.length === 0) return null;
  return { goal, steps };
}

/** A normalized recent tool call used for loop detection. */
export interface LoopCheckEntry {
  name: string;
  args: string;
}

/**
 * Build a recovery prompt for a failed tool call.
 * Instructs the model to stop retrying the same call and fix the root cause.
 */
export function buildToolFailureRecoveryPrompt(toolName: string, error: string): string {
  const trimmed = error.trim();
  const preview = trimmed.length > 400 ? `${trimmed.slice(0, 400)}...` : trimmed;
  return `[SYSTEM: The tool "${toolName}" failed with this error: ${preview}. Do not retry the exact same call. Reread the relevant file or context, fix the underlying issue, and try a different approach.]`;
}

/**
 * Detect whether the recent tool-call stream is looping.
 *
 * Checks the last `windowSize` calls for:
 *   - three consecutive identical calls (same name + same arguments)
 *   - a repeated cycle of length 2 or 3 (e.g. A→B→A→B or A→B→C→A→B→C)
 */
export function isToolLoop(
  toolCalls: LoopCheckEntry[],
  windowSize = 8,
): { loop: boolean; reason: string } {
  if (toolCalls.length < 3) return { loop: false, reason: '' };
  const recent = toolCalls.slice(-windowSize);
  // Normalize args: parse JSON and re-serialize with sorted keys so minor
  // formatting differences (whitespace, key order) don't prevent loop detection.
  const normalizeArgs = (args: string): string => {
    try {
      const parsed = JSON.parse(args);
      return JSON.stringify(parsed, Object.keys(parsed).sort());
    } catch {
      return args;
    }
  };
  const keys = recent.map((c) => `${c.name}:${normalizeArgs(c.args)}`);

  // Three consecutive identical calls.
  for (let i = 2; i < keys.length; i++) {
    if (keys[i] === keys[i - 1] && keys[i] === keys[i - 2]) {
      return { loop: true, reason: `${recent[i].name} called repeatedly with the same arguments` };
    }
  }

  // Near-identical retries: same tool, same primary target, args differing by
  // only a few characters. Under sustained tool failure a model retries with
  // trivially-edited arguments, which evades exact matching while burning the
  // step budget exactly like an exact loop.
  const targetOf = (a: string): string => {
    try {
      const p = JSON.parse(a) as Record<string, unknown>;
      return String(p.path || p.command || p.query || p.url || '');
    } catch {
      return '';
    }
  };
  const similarity = (a: string, b: string): number => {
    if (a === b) return 1;
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return 1;
    // Levenshtein distance with an early exit once edits exceed the 10%
    // threshold, so long argument strings stay cheap.
    const k = Math.floor(maxLen * 0.1);
    let prev = new Array<number>(b.length + 1);
    let curr = new Array<number>(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      curr[0] = i;
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        if (curr[j] < rowMin) rowMin = curr[j];
      }
      if (rowMin > k) return rowMin / maxLen;
      const swap = prev;
      prev = curr;
      curr = swap;
    }
    return prev[b.length] / maxLen;
  };
  for (let i = 2; i < recent.length; i++) {
    const nA = recent[i].name;
    const nB = recent[i - 1].name;
    const nC = recent[i - 2].name;
    if (nA !== nB || nB !== nC) continue;
    const argsA = normalizeArgs(recent[i].args);
    const argsB = normalizeArgs(recent[i - 1].args);
    const argsC = normalizeArgs(recent[i - 2].args);
    // Same primary target (path/command/query) is required — editing different
    // files in sequence is normal work, not a loop.
    const tA = targetOf(argsA);
    if (!tA || tA !== targetOf(argsB) || tA !== targetOf(argsC)) continue;
    if (similarity(argsA, argsB) <= 0.1 && similarity(argsB, argsC) <= 0.1) {
      return {
        loop: true,
        reason: `${nA} called repeatedly with near-identical arguments on ${tA} — change approach instead of retrying`,
      };
    }
  }

  // Repeated cycles of length 2 or 3.
  for (const cycleLen of [2, 3]) {
    if (keys.length < cycleLen * 2) continue;
    const lastCycle = keys.slice(-cycleLen);
    const priorCycle = keys.slice(-cycleLen * 2, -cycleLen);
    let matches = true;
    for (let i = 0; i < cycleLen; i++) {
      if (lastCycle[i] !== priorCycle[i]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const names = lastCycle.map((k) => k.split(':')[0]).join(' -> ');
      return { loop: true, reason: `tool calls are cycling: ${names}` };
    }
  }

  // Frequency-based: the same tool hammering the same target 4+ times inside
  // the window, even when interleaved with other work. Exact/near/cycle
  // matching above only fires on consecutive or alternating patterns; a model
  // that re-lists the same directory between every other action burns the
  // budget just as dead.
  const freq = new Map<string, number>();
  for (const key of keys) {
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }
  for (const [key, count] of freq) {
    if (count >= 4) {
      return {
        loop: true,
        reason: `${key.split(':')[0]} targeted the same thing ${count} times in the last ${recent.length} calls — act on what you already learned instead of re-checking`,
      };
    }
  }

  return { loop: false, reason: '' };
}

export type ApprovalRequestPayload = ToolApprovalRequest;

/** Lifecycle event callbacks for headless consumers. */
export interface AgentRunnerCallbacks {
  /** A new assistant/tool message was produced. */
  onMessage?: (message: AgentMessage) => void;
  /**
   * Token usage from a completed model call (prompt + completion).
   * Used to accumulate session spend for the SessionTokenBadge.
   */
  onUsage?: (usage: { promptTokens: number; completionTokens: number }) => void;
  /** P-6: Context meter — emitted every step with used/remaining token budget.
   *  UI can render a visible bar so users see context pressure in real time.
   *  Addresses Ollama's #1 complaint: silent context truncation. */
  onContextMeter?: (meter: { usedTokens: number; budgetTokens: number; step: number }) => void;
  /** Step counter changed. */
  onStep?: (step: number) => void;
  /** Phase changed. */
  onPhase?: (phase: AgentPhase) => void;
  /** Streaming state / partial content changed. */
  onStreaming?: (streaming: boolean, content: string) => void;
  /** Live tool-call list changed (for UI cards). */
  onToolDelta?: (tools: ToolCall[]) => void;
  /** Durable tool-completion event for inspector/sidebar reactivity. */
  onToolEvent?: (event: AgentToolEvent) => void;
  /** Pending edits changed. */
  onEditsUpdate?: (edits: PendingEdit[]) => void;
  /** Plan state changed. */
  onPlanChange?: (plan: PlanState | null) => void;
  /** A file was modified by a tool. */
  onFileModified?: (path: string) => void;
  /** Request a file explorer refresh. */
  onFileExplorerRefresh?: () => void;
  /** The write_file tool finished streaming. */
  onStreamingWriteDone?: () => void;
  /** Called when a command/file operation needs interactive approval. Return true to approve. */
  onNeedsApproval?: (request: ApprovalRequestPayload) => Promise<ToolApprovalResult>;
  /** Streamed stdout/stderr chunk from an approved command. */
  onCommandOutput?: (chunk: string, isStderr: boolean, toolCallId?: string) => void;
  /** Status heartbeat from an approved command (elapsed seconds). */
  onCommandStatus?: (elapsedSecs: number, toolCallId?: string) => void;
  /** Called when the runner detects that the agent is (or is no longer) stuck. */
  onStuck?: (stuck: boolean) => void;
  /** The runner stopped; identifies whether it completed or was interrupted. */
  onStop?: (reason: 'completion' | 'user_stop' | 'max_steps') => void;
  /**
   * Lightweight status for the UI while waiting on prep / the model.
   * Keep labels user-facing (e.g. "Thinking…", "Preparing…") — never
   * expose internal "waiting for model" wording.
   */
  onStatus?: (status: string | null) => void;
  /** Exact native cancellation key for the currently active model call. */
  onGenerationStart?: (requestId: string) => void;
  /** Clear the active native cancellation key after a model call settles. */
  onGenerationEnd?: (requestId: string) => void;
}

export interface AgentRunnerOptions {
  modelName: string;
  workspaceRoot: string;
  agentMode?: AgentMode;
  /** API keys indexed by provider. The 9router local proxy has no dedicated
   *  slot — its Bearer token rides in `openrouter` (Settings → OpenRouter key).
   *  Kept flat so every caller (panel, subagents, title agent, QA) stays in
   *  sync without a parallel key chain. */
  apiKeys?: {
    openai?: string;
    claude?: string;
    openrouter?: string;
  };
  /**
   * Explicit provider override. When set, skips heuristic detectProvider —
   * used by hosts that know the provider from their model catalog (e.g.
   * 'ninerouter' for models fetched from the local 9router proxy).
   */
  provider?: string;
  /** Optional external abort signal. */
  abortSignal?: AbortSignal;
  /** When true, shell commands and dangerous file ops are auto-approved. */
  autoApproveCommands?: boolean;
  /** Initial todo list (optional). */
  initialTodos?: string[];
  /** Maximum number of steps. Overrides default for the mode. */
  maxStepsOverride?: number;
  /**
   * L1: total step budget across auto-continuations for long-horizon runs.
   * When the per-run ceiling (maxStepsOverride / the mode default) is reached
   * and `step <= autoContinueSteps`, the loop keeps running instead of
   * stopping for a user nudge. Bounded so a runaway loop still terminates.
   */
  autoContinueSteps?: number;
  /** Optional external ToolExecutor to use instead of creating one. */
  executor?: ToolExecutor;
  callbacks?: AgentRunnerCallbacks;
  /**
   * Optional hook to receive streamed agent tokens from the backend.
   * The backend emits `agent-token` events during a model call; the host
   * (e.g. the Tauri frontend) subscribes and forwards each token here so the
   * UI can render the reply live instead of only after the full response.
   * Receives a callback returning each token; returns an unsubscribe fn.
   * Defaults to a no-op so Node/tests are unaffected.
   */
  listenAgentToken?: (onToken: (token: string) => void) => () => void;
  /** Optional session identifier, forwarded to approval callbacks so the UI can correlate requests. */
  sessionId?: string;
  /**
   * Token budget for compaction / sliding-window. Prefer Settings → Optimization
   * `num_ctx` for local models, or the cloud model window for remote models.
   * Defaults to DEFAULT_EFFECTIVE_CTX when omitted.
   */
  contextBudget?: number;
  /**
   * Extra system-prompt block from the active Agent Persona. Appended to the
   * cached system prompt via `withPersonaExtra` (see lib/coding/personas.ts).
   */
  systemPromptExtra?: string;
}

export interface AgentRunResult {
  /** True when the run terminated via attempt_completion. */
  completed: boolean;
  /** Unique owner ID used for headless runs and background processes. */
  runId: string;
  /** Final assistant-visible summary, if any. */
  summary?: string;
  /** Number of tool steps executed. */
  steps: number;
  /** Pending edits remaining at the end of the run. */
  pendingEdits: PendingEdit[];
  /** Why the run ended without attempt_completion, when it did. */
  stopReason?: 'stopped' | 'aborted' | 'max-steps' | 'verification-failed' | 'error';
}

/**
 * Resolve the chat provider for a model id.
 * Host override wins. 9router prefixes (oc/, cl/, b-prod/) beat the
 * slash → openrouter heuristic so a catalog miss still hits the local proxy.
 */
export function detectAgentProvider(
  modelId: string | null | undefined,
  override?: string,
): string {
  if (override) return override;
  if (!modelId) return 'openrouter';
  if (isNinerouterModel(modelId)) return 'ninerouter';
  if (modelId.includes('/')) return 'openrouter';
  if (modelId.startsWith('claude') || modelId.startsWith('anthropic/')) return 'claude';
  if (modelId.startsWith('gpt-') || modelId.startsWith('o1-') || modelId.startsWith('o3-'))
    return 'openai';
  return 'openrouter';
}

/** Read/search/plan/subagent tools. Used in recovery mode and as the explore subset. */
export const AGENT_EXPLORE_TOOLS = new Set([
  'read_file', 'list_directory', 'glob', 'grep', 'search_code',
  'search_codebase', 'find_symbol', 'get_callers', 'get_callees',
  'get_implementations', 'blast_radius', 'lsp', 'todowrite',
  'attempt_completion', 'skill', 'webfetch', 'websearch',
  'task', 'batch_task', 'check_subagent', 'list_subagents', 'wait_tasks',
  'run_command',
  'git_status', 'git_diff', 'search_mcp_tools', 'memory_recall',
]);

/** Explore + writes, memory, git writes, checkpoints. */
export const AGENT_EDIT_TOOLS = new Set([
  ...AGENT_EXPLORE_TOOLS, 'write_file', 'edit_file', 'apply_patch',
  'batch_patch', 'create_directory', 'delete_path', 'rename_path',
  'memory_store', 'memory_forget',
  'git_commit', 'git_branch', 'create_checkpoint', 'undo_checkpoint',
]);

/** Edit + terminal/process tools. */
export const AGENT_VERIFY_TOOLS = new Set([
  ...AGENT_EDIT_TOOLS, 'run_command', 'run_tests', 'start_process',
  'read_process_output', 'kill_process', 'list_processes', 'monitor',
]);

export const AGENT_ALWAYS_TOOLS = new Set(['attempt_completion', 'todowrite']);

export class AgentRunner {
  private options: AgentRunnerOptions & {
    agentMode: AgentMode;
    apiKeys: NonNullable<AgentRunnerOptions['apiKeys']>;
    autoApproveCommands: boolean;
    initialTodos: string[];
    callbacks: NonNullable<AgentRunnerOptions['callbacks']>;
  };
  private stopRequested = false;
  private isRunning = false;
  private currentRunId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private currentPlan: PlanState | null = null;

  constructor(options: AgentRunnerOptions) {
    this.options = {
      agentMode: 'build',
      apiKeys: {},
      autoApproveCommands: false,
      initialTodos: [],
      callbacks: {},
      ...options,
    };
  }

  /** Resolved context budget for this run (settings or default floor). */
  private get contextBudget(): number {
    const n = this.options.contextBudget;
    if (n != null && Number.isFinite(n) && n > 0) return Math.round(n);
    return DEFAULT_EFFECTIVE_CTX;
  }

  /** Request the loop to stop at the next safe boundary. */
  stop(): void {
    this.stopRequested = true;
    this.activeAbortController?.abort();
  }

  /** True if the runner is currently executing a loop. */
  get running(): boolean {
    return this.isRunning;
  }

  /** Run identifier used to scope background processes for this runner. */
  get activeRunId(): string | null {
    return this.currentRunId;
  }

  /** Current plan state tracked by the runner. */
  getPlan(): PlanState | null {
    return this.currentPlan;
  }

  /** Run the agent loop from a set of initial chat messages. */
  async run(
    initialMessages: RunnerChatMessage[],
    _initialTodos?: string[],
  ): Promise<AgentRunResult> {
    if (this.isRunning) {
      throw new Error('AgentRunner is already running');
    }

    logFlow('run', 'AgentRunner.run() start', {
      model: this.options.modelName,
      workspace: this.options.workspaceRoot,
      agentMode: this.options.agentMode,
      messages: initialMessages.length,
      sessionId: this.options.sessionId,
      budget: this.contextBudget,
    });

    this.stopRequested = false;
    this.isRunning = true;

    const runId = createAgentRunId(this.options.sessionId, this.options.workspaceRoot);
    this.currentRunId = runId;

    // Every run gets an internal signal so stop() can cancel an in-flight model
    // turn even when the host did not provide its own AbortController.
    const externalAbortSignal = this.options.abortSignal;
    const runAbortController = new AbortController();
    this.activeAbortController = runAbortController;
    const abortSignal = runAbortController.signal;
    let onExternalAbort: (() => void) | undefined;
    let onAbort: (() => void) | undefined;
    onAbort = () => {
      this.stopRequested = true;
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });
    if (externalAbortSignal) {
      onExternalAbort = () => runAbortController.abort();
      if (externalAbortSignal.aborted) {
        runAbortController.abort();
      } else {
        externalAbortSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    if (abortSignal.aborted) {
        this.stopRequested = true;
    }

    const { modelName, workspaceRoot, agentMode, callbacks } = this.options;
    const isPlanMode = agentMode === 'plan';
    const releaseWorkspaceRunLease = acquireWorkspaceRunLease(workspaceRoot);
    if (!releaseWorkspaceRunLease) {
      this.isRunning = false;
      this.currentRunId = null;
      if (onAbort) abortSignal.removeEventListener('abort', onAbort);
      if (onExternalAbort && externalAbortSignal) {
        externalAbortSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeAbortController === runAbortController) this.activeAbortController = null;
      throw new WorkspaceLeaseBusyError(workspaceRoot);
    }
    const activeRunKey = registerActiveAgentRun(workspaceRoot);
    let workspaceRunLeaseReleased = false;
    let executor!: ToolExecutor;
    let hasExecutor = false;
    let brain!: ReturnType<typeof getAgentBrain>;
    let hasBrain = false;
    let sessionRecorder: SessionRecorder | undefined;
    let finalized = false;
    let step = 0;
    let chatMessages: RunnerChatMessage[] = [...initialMessages];
    let completionSignaled = false;
    let completionSummary = '';
    let verificationHardStop = false;
    let pendingAsyncVerification: Promise<void> | null = null;

    const finalizeRun = async (): Promise<void> => {
      if (finalized) return;
      finalized = true;
      try {
        if (pendingAsyncVerification) {
          // Verification is deliberately fire-and-forget. It is bounded and
          // carries its own rejection handler; waiting here would keep Stop
          // and normal completion blocked behind a project-wide typecheck.
          pendingAsyncVerification = null;
        }
      } catch {
        // Verification cleanup must not prevent process and lease teardown.
      }
      const outcome: 'completed' | 'failed' | 'interrupted' =
        completionSignaled && !verificationHardStop
          ? 'completed'
          : this.stopRequested
            ? 'interrupted'
            : 'failed';

      // Stop owned processes before persisting session state. Otherwise a
      // monitor can continue writing output after recovery has been snapshotted.
      try {
        if (hasExecutor && typeof executor.killOwnedProcesses === 'function') {
          await executor.killOwnedProcesses(runId);
        }
      } catch {
        // Process cleanup is best-effort; never skip the remaining teardown.
      }
      if (hasExecutor && typeof executor.setRunId === 'function') {
        executor.setRunId(null);
      }

      try {
        if (hasBrain) {
          const todos = hasExecutor && typeof executor.getTodos === 'function' ? executor.getTodos() : [];
          try {
            await brain.onSessionEnd(
              step,
              chatMessages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
              outcome,
              todos,
            );
          } finally {
            // onSessionEnd writes the final snapshot first. Only a graceful
            // completion is then allowed to remove recovery state, even when
            // a mocked or future session-end hook reports an error.
            if (outcome === 'completed') await brain.clearRecoverableSnapshot();
          }
        } else {
          await invalidateAgentBrainCache(workspaceRoot);
        }
      } catch {
        // Brain persistence is non-fatal, but it is still awaited before the
        // lease is released so reset cannot observe half-finished teardown.
      }

      try {
        await sessionRecorder?.end(outcome);
      } catch {
        // Replay persistence is best-effort.
      }

      this.isRunning = false;
      this.currentRunId = null;
      unregisterActiveAgentRun(activeRunKey);
      if (!workspaceRunLeaseReleased) {
        workspaceRunLeaseReleased = true;
        releaseWorkspaceRunLease();
      }
      if (onAbort) abortSignal.removeEventListener('abort', onAbort);
      if (onExternalAbort && externalAbortSignal) {
        externalAbortSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeAbortController === runAbortController) this.activeAbortController = null;
      try {
        callbacks.onStop?.(
          outcome === 'completed' ? 'completion' : outcome === 'interrupted' ? 'user_stop' : 'max_steps',
        );
      } catch {
        // Consumer callbacks must not prevent lease release or recovery.
      }
      await runStopHooks({
        reason: outcome === 'completed' ? 'completion' : outcome === 'interrupted' ? 'user_stop' : 'max_steps',
        summary: completionSummary || undefined,
        stepsUsed: step,
        sessionId: this.options.sessionId,
      }).catch(() => {});
      this.stopRequested = false;
    };

    try {
      sessionRecorder = new SessionRecorder(
        this.options.sessionId || `session-${Date.now().toString(36)}`,
        workspaceRoot,
        modelName || 'unknown',
      );
      const initialPrompt = initialMessages.find((m) => m.role === 'user')?.content || '';
      sessionRecorder.record({
        step: 0,
        type: 'user_message',
        content: typeof initialPrompt === 'string' ? initialPrompt.slice(0, 500) : '',
      });

      executor = this.options.executor ?? new ToolExecutor(workspaceRoot, modelName);
      hasExecutor = true;
      executor.setRunId?.(runId);
      executor.setSessionId?.(this.options.sessionId || 'default');
      executor.setPlanMode(isPlanMode);
      // SEC: propagate auto-approve to subagents so they don't bypass approval
      // gates the parent is subject to.
      executor.setAutoApprove(!!this.options.autoApproveCommands);
      // Delegated subagents use their own executor, but approvals must still
      // resolve through the active UI callback. Headless callers without a
      // callback remain fail-closed in the child executor.
      const approvalHandler: ToolApprovalHandler | null = callbacks.onNeedsApproval
        ? async (request) => callbacks.onNeedsApproval!({
            ...request,
            sessionId: this.options.sessionId,
          })
        : null;
      executor.setApprovalHandler?.(approvalHandler);

        // ── AgentBrain: the living nervous system (Grok parity) ──
                // Initializes config, plugins, hooks, memory, graph, worktree pool.
                // Timed: a hung plugin/memory/worktree init here used to pin the
                // UI on "Thinking…" with zero log lines between run start and the
                // first model call — the exact gap in every stuck report.
                const brainInitStart = Date.now();
                logFlow('run', 'brain init start', { sessionId: this.options.sessionId });
                brain = getAgentBrain(workspaceRoot, modelName, this.options.sessionId);
                hasBrain = true;
                await brain.onSessionStart();
                logFlow('run', 'brain init ok', { tookMs: Date.now() - brainInitStart });
                const crashHandler = brain.crashHandler;

                // D: mid-run resume — after a crash/close, restore the todo list
                // from the recoverable snapshot so a long run's plan isn't lost.
                // Only applies when the executor is fresh (no todos yet) and the
                // snapshot belongs to this session. The conversation itself is
                // already rebuilt from SQLite; this restores the durable plan state.
                const recoverable = brain.getRecoverableSnapshot();
                if (recoverable && recoverable.sessionId === this.options.sessionId) {
                  const snapTodos = recoverable.todos ?? [];
                  if (executor.getTodos().length === 0 && snapTodos.length > 0) {
                    executor.setTodos(snapTodos);
                  }
                }

                // GAP #15: Begin performance tracking for this session.
                brain.performance.beginTask(isPlanMode ? 'plan' : 'code');
    // initialTodos are accepted for API compatibility; the headless runner
    // currently does not push them into the executor because ToolExecutor
    // manages todos via the todowrite tool. Consumers may pre-seed system
    // messages with a todo list if desired.
    void _initialTodos;

    const rollbackCurrentStep = async (): Promise<number> => {
      try {
        return await executor.rollbackStep();
      } catch {
        /* rollback is best-effort */
        return 0;
      }
    };

    const sendMessage = (message: AgentMessage): void => {
      callbacks.onMessage?.(message);
    };

    const loopHistory: Array<{
      toolName: string;
      primaryArg: string;
      searchHash: string;
      wasError: boolean;
    }> = [];
    const recentToolCalls: LoopCheckEntry[] = [];
    const filesRead = new Set<string>();
    const recentReads = new Map<string, number>();
    // M3: Cap recentReads to prevent unbounded growth. On long runs, the map
    // could hold one entry per step per file-read; trim oldest entries when it
    // exceeds the limit so memory stays bounded.
    const MAX_RECENT_READS = 200;
    const trimRecentReads = (): void => {
      if (recentReads.size <= MAX_RECENT_READS) return;
      // Sort by step number (oldest first) and remove the bottom half.
      const entries = Array.from(recentReads.entries()).sort((a, b) => a[1] - b[1]);
      const toRemove = entries.slice(0, Math.floor(entries.length / 2));
      for (const [key] of toRemove) recentReads.delete(key);
    };
    // Dedup for web/memory lookups keyed on URL/query (F1): the parent agent
    // can spam webfetch/websearch/memory_recall just like subagents can.
    const recentSearches = new Set<string>();
    // Carry session-level reads from prior user turns so the agent does not
    // re-read the same files every message (context is chat-scoped).
    executor.seedRunReadState(filesRead, recentReads, 0);
    const recentEdits = new Map<string, number>();
    const failedEditsPerFile = new Map<string, number>();
    let textOnlyRetries = 0;
    let emptyResponseRetries = 0;
    let consecutiveZeroContentSteps = 0;
    let consecutiveReadOnlySteps = 0;
    // Prose loop guard: a model that repeats near-identical sentences between
    // tool calls ("Now let me read the remaining files." ×6) evades the
    // tool-call loop detectors — track assistant text separately.
    const recentProseKeys: string[] = [];
    let proseRepeatStrikes = 0;
    let lastTodoItemsSnapshot = '';
    let consecutiveNonUsefulTurns = 0;
    let successfulEdits = 0;
    let stepsWithoutEdit = 0;
    let saturationOverrideUsed = false;
    // B2: set when verification keeps failing past the rejection cap. The run
    // must NOT declare completion with a red typecheck — stop as a failure.
    let stuckLastRecoveryStep = -100;
    // GAP #7: Recovery mode — when stuck, restrict to read-only tools for N steps
    // so the agent MUST follow the diagnosis plan before writing again.
    let recoveryModeUntilStep = -1;
    // P1: system reminders (todo nudge + todo gate) for this user prompt.
    const reminderPolicy: ReminderPolicy = DEFAULT_REMINDER_POLICY;
    const reminderState: ReminderRunState = createReminderRunState(
      executor.getTodos().length > 0 || (this.options.initialTodos?.length ?? 0) > 0,
    );
    /** How many times attempt_completion has been rejected by the verification gate. */
    let verificationRejections = 0;
    const MAX_VERIFICATION_REJECTIONS = 3;
    /** Last provider-reported prompt tokens — preferred over char estimates for compaction. */
    let lastObservedPromptTokens = 0;
    /** Avoid re-running expensive LLM full-replace every step after a successful pass. */
    let lastFullReplaceStep = -100;
    const loopNudgesByKey = new Map<string, number>();
    let currentPhase: AgentPhase = AgentPhase.explore;
    const editedFilesThisRun = new Set<string>();
    const allEditsThisRun: PendingEdit[] = [];
    let verificationResults: string[] = [];
    let lastToolResults: string[] = [];
    const runningProcesses: string[] = [];
    // Guards the fire-and-forget post-edit verification gate so edit-heavy
    // runs never stack concurrent typecheck processes (see the async-verify
    // block below).
    let pendingAsyncVerifyInFlight = false;
    // 4.6: Previous working memory snapshot for delta computation.
    let prevWmSnapshot: WmSnapshot | null = null;

    const maxSteps = this.options.maxStepsOverride ?? (isPlanMode ? MAX_PLAN_STEPS : MAX_AGENT_STEPS);

    // Compaction state — persisted across all stagedCompact calls in the loop.
    const compactionState: CompactionState = {
      planState: undefined,
      verificationResults: [],
      editedFiles: [],
      openErrors: [],
    };

    const emitPhase = (phase: AgentPhase): void => {
      currentPhase = phase;
      callbacks.onPhase?.(phase);
    };

    const emitStreaming = (streaming: boolean, content: string): void => {
      callbacks.onStreaming?.(streaming, content);
    };

    const emitStatus = (status: string | null): void => {
      callbacks.onStatus?.(status);
    };

    const emitPlanChange = (): void => {
      callbacks.onPlanChange?.(this.currentPlan);
    };

    const emitToolEvent = (event: AgentToolEvent): void => {
      // Stamp the emitting session onto every tool event so the UI can attribute
      // the action to the chat it actually ran in — never the chat currently on
      // screen. Without this, a backgrounded run's commands land in whatever
      // session the user happens to be viewing (cross-chat sidebar leak).
      callbacks.onToolEvent?.({ ...event, sessionId: this.options.sessionId });
    };

    const syncPlanFromTodos = (): void => {
      const todos = executor.getTodos();
      if (todos.length === 0) return;
      const allTodosDone = todos.length > 0 && todos.every((t) => isTodoDone(t));
      // Plan mode finishing a checklist is NOT "implementation complete" — keep active.
      // Build mode may mark completed when every implementation todo is [x].
      const nextStatus: PlanState['status'] =
        this.currentPlan?.status === 'completed' && !isPlanMode
          ? 'completed'
          : allTodosDone && !isPlanMode
            ? 'completed'
            : 'active';
      const fromTodos = planStateFromTodoItems(todos, {
        goal: this.currentPlan?.goal,
        documentContent: this.currentPlan?.documentContent,
        status: nextStatus,
      });
      this.currentPlan = {
        ...fromTodos,
        goal: this.currentPlan?.goal ?? fromTodos.goal,
        documentContent: this.currentPlan?.documentContent,
        status: nextStatus,
      };
    };

    const syncPlanFromDocument = (path: string, content: string): void => {
      if (!content.trim()) return;
      const parsed = parsePlanMarkdown(content);
      const heading = content.match(/^#\s+(.+)$/m)?.[1]?.trim();
      const existingSteps = this.currentPlan?.steps ?? [];
      this.currentPlan = {
        goal: heading || parsed?.goal || path.split(/[\\/]/).pop() || 'Plan',
        // Prefer checklist steps from the document; otherwise keep live todos.
        steps: parsed && parsed.steps.length > 0 ? parsed.steps : existingSteps,
        documentContent: content,
        status: this.currentPlan?.status === 'completed' ? 'completed' : 'active',
      };
    };

    const emitToolEventForCall = (
      toolName: string,
      toolArgs: Record<string, unknown>,
      toolResult: string,
      edit?: PendingEdit,
    ): void => {
      const path = String(toolArgs.path || toolArgs.file || '');
      const command = String(toolArgs.command || '');

      if (
        toolName === 'run_command' ||
        toolName === 'run_tests' ||
        toolName === 'start_process' ||
        toolName === 'kill_process' ||
        toolName === 'monitor'
      ) {
        const output = command && toolResult.startsWith('Command:')
          ? toolResult.slice(toolResult.indexOf('\n') + 1)
          : toolResult;
        emitToolEvent({ type: 'command', command: command || toolName, output });
        return;
      }

      if (toolName.startsWith('git_')) {
        emitToolEvent({ type: 'git', operation: toolName, result: toolResult });
        return;
      }

      if (toolName === 'read_file' || toolName === 'search_code' || toolName === 'search_codebase' ||
          toolName === 'glob' || toolName === 'grep' || toolName === 'list_directory' ||
          toolName === 'find_symbol' || toolName === 'get_callers' || toolName === 'get_callees' ||
          toolName === 'get_implementations' || toolName === 'blast_radius' || toolName === 'lsp' ||
          toolName === 'webfetch' || toolName === 'websearch') {
        const contextPath = path || command || String(toolArgs.query || '');
        if (contextPath) {
          emitToolEvent({ type: 'contextFile', path: contextPath });
        }
        return;
      }

      if (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_patch' || toolName === 'batch_patch') {
        if (path) {
          emitToolEvent({
            type: 'edit',
            path,
            editId: edit?.id,
            added: edit?.addedLines ?? 0,
            removed: edit?.removedLines ?? 0,
          });
          if (isPlanMarkdownPath(path)) {
            const content = String(toolArgs.content || toolArgs.new_content || '');
            if (content) syncPlanFromDocument(path, content);
            emitToolEvent({ type: 'plan', path });
            emitPlanChange();
          }
        }
        return;
      }

      if (toolName === 'create_directory' || toolName === 'delete_path' || toolName === 'rename_path') {
        const op = toolName === 'create_directory' ? 'create_directory' : toolName === 'delete_path' ? 'delete' : 'rename';
        const targetPath = path || String(toolArgs.old_path || '');
        if (targetPath) {
          emitToolEvent({ type: 'file', operation: op, path: targetPath });
          if (isPlanMarkdownPath(targetPath)) {
            emitToolEvent({ type: 'plan', path: targetPath });
            emitPlanChange();
          }
        }
        return;
      }

      if (toolName === 'todowrite') {
        syncPlanFromTodos();
        emitPlanChange();
      }
    };

    // Reset and try to parse a plan from the initial conversation. In plan
    // mode the model may also produce a plan in its first assistant response.
    this.currentPlan = null;
    // First: hydrate from the executor's existing todos (which persist across
    // runs since the executor is cached per session). This prevents the plan
    // state from being lost when the user sends a new message — without this,
    // todos set via todowrite in a previous run disappear from the UI because
    // the plan was only parsed from message content (markdown checklists),
    // not from the durable todo state on the executor.
    const existingTodos = executor.getTodos();
    if (existingTodos.length > 0) {
      this.currentPlan = planStateFromTodoItems(existingTodos, {
        goal: 'Tasks',
        status: 'active',
      });
    }
    // Then: try to parse a plan from message content (overrides todo hydration
    // when the model emitted a markdown checklist in its response).
    for (const msg of initialMessages) {
      if (msg.role === 'system') continue;
      if (msg.content) {
        const parsed = parsePlanMarkdown(msg.content);
        if (parsed && parsed.steps.length > 0) {
          this.currentPlan = parsed;
          break;
        }
      }
    }
    if (this.currentPlan) {
      emitPlanChange();
    }

    emitPhase(currentPhase);

        // ── GAP #8: Structured output (adaptive grammar constraint) ──
        // Small local models (≤7B) frequently emit malformed tool-call JSON.
        // Force grammar-constrained decoding for them so tool calls are always
        // valid JSON. Cloud models and large locals handle it natively — forcing
        // grammar on them adds latency and can reduce output quality.
        const grammarAlwaysOn = (() => {
          const id = (modelName || '').toLowerCase();
          // Cloud models: never force (they emit valid tool JSON natively)
          if (id.includes('claude') || id.includes('gpt') || id.includes('o1') || id.includes('o3') || id.includes('gemini')) {
            return false;
          }
          // Local models: force grammar for ≤7B, optional for larger
          const paramMatch = id.match(/(\d+(?:\.\d+)?)\s*b/);
          if (paramMatch && parseFloat(paramMatch[1]) <= 7) {
            return true;
          }
          return false;
        })();
    // Show streaming UI immediately so MCP tool listing never looks like a hang.
    emitStreaming(true, '');
    emitStatus('Preparing…');
    callbacks.onStep?.(0);

    // Keep executor abort signal in sync for mid-tool Stop.
    executor.setAbortSignal(abortSignal);

    // Cache system prompt ONCE before the loop — avoids rebuilding it every
    // step. Only re-fetched after compaction strips the system message.
    const cachedSystemPrompt = withPersonaExtra(
      isPlanMode ? PLAN_PROMPT : getSystemPromptForModel(modelName),
      this.options.systemPromptExtra,
    );

    // Progressive tool disclosure: only send tools relevant to the current
    // phase (sets live at module scope so tests can lock the union).
    const EXPLORE_TOOLS = AGENT_EXPLORE_TOOLS;
    const EDIT_TOOLS = AGENT_EDIT_TOOLS;
    const VERIFY_TOOLS = AGENT_VERIFY_TOOLS;
    const ALWAYS_TOOLS = AGENT_ALWAYS_TOOLS;

    try {
          let allTools: unknown[] = [];
          try {
            const toolSetupStart = Date.now();
            logFlow('tool', 'tool setup start', { model: modelName, agentMode });
            allTools = await getToolsForModel(modelName, agentMode, executor.getCustomAgents(), workspaceRoot);
            // GAP #20: Adapt tool schemas to the model's capability.
            // Small local models (≤7B) get stripped schemas; cloud models keep full JSON.
            allTools = adaptToolsForModel(allTools as never, modelName) as unknown[];
            logFlow('tool', 'tool setup ok', {
              count: (allTools as unknown[]).length,
              tier: inferModelTier(modelName),
              tookMs: Date.now() - toolSetupStart,
            });
          } catch (err) {
        if (this.stopRequested) {
          // Fall through to outer finally (clears isRunning).
          return { completed: false, runId, steps: 0, pendingEdits: [] };
        }
        throw err;
      }
      if (this.stopRequested) {
        return { completed: false, runId, steps: 0, pendingEdits: [] };
      }

      const getToolsForPhase = (phase: AgentPhase, stepNum: number) => {
              // Plan mode: already filtered by getToolsForModel — don't double-filter.
              if (agentMode === 'plan') return allTools;
              type ToolDef = { function?: { name?: string } };
              // GAP #7: Recovery mode — force read-only tools for N steps after stuck detection.
              if (stepNum <= recoveryModeUntilStep) {
                return allTools.filter((t) => {
                  const name = (t as ToolDef).function?.name ?? '';
                  return EXPLORE_TOOLS.has(name) || ALWAYS_TOOLS.has(name);
                });
              }
              // Writes are available from step 1. Forcing explore-only for the
              // first 3 steps added three extra model turns before any
              // write_file/edit_file — the "takes forever, no output" feel on
              // simple coding tasks. Verify-phase still adds terminal tools.
        // Verify phase: add terminal tools.
        if (phase === AgentPhase.verify) {
          return allTools.filter((t) => {
            const name = (t as ToolDef).function?.name ?? '';
            return VERIFY_TOOLS.has(name) || ALWAYS_TOOLS.has(name);
          });
        }
        // Default: read + write tools from step 1.
        return allTools.filter((t) => {
          const name = (t as ToolDef).function?.name ?? '';
          return EDIT_TOOLS.has(name) || ALWAYS_TOOLS.has(name);
        });
      };

      emitStatus('Thinking…');

      // Auto-inject long-term memory into the conversation so the agent
      // has relevant context without needing to manually call memory_recall.
      // This is injected once at the start of the run, not per-step.
      // Timed: a hung SQLite read here used to stall before the first log.
      try {
              const memoryStart = Date.now();
              const memoryBlock = await executor.getMemoryForContext();
              logFlow('run', 'memory inject', {
                chars: memoryBlock?.length ?? 0,
                tookMs: Date.now() - memoryStart,
              });
              if (memoryBlock) {
                chatMessages.push({
                  role: 'system',
                  content: memoryBlock,
                });
                agentLog(`Memory injected: ${memoryBlock.length} chars`).catch(() => {});
              } else {
                agentLog('Memory: no stored facts found').catch(() => {});
              }
            } catch {
              // Memory load failure is non-critical — continue without it.
            }

            // ── GAP #3: Orchestrator auto-decompose ──
            // Detect complex multi-part tasks and nudge the model toward delegating
            // to the specialist team instead of doing everything itself. This makes
            // delegation the default for complex work, not an opt-in afterthought.
            if (!isPlanMode) {
              const lastUser = [...chatMessages].reverse().find((m) => m.role === 'user');
              const query = (lastUser?.content || '').toLowerCase();

              // Exploration / research queries → ALWAYS nudge toward batch_task delegation.
              // These are the most common case where the agent wastes steps doing
              // manual list_directory instead of spawning parallel explorer subagents.
              const isExplorationQuery = /\b(explore|understand|map|survey|audit|review|analyze|inspect|discover|walk me through|show me|what does|how does|what is)\b.*\b(codebase|project|repo|code|structure|architecture|app|application|system|module|codebase structure)\b/.test(query)
                || /\b(codebase|project|repo|code|structure|architecture)\b.*\b(explore|understand|map|survey|audit|review|analyze|inspect)\b/.test(query)
                || /^(explore|understand|map|survey|audit|review|analyze|inspect)\b/.test(query.trim());

              const complexitySignals = [
                // Exploration / research intent (always counts as complex)
                isExplorationQuery,
                // Multiple distinct actions ( lowered from 2 to 1 )
                (query.match(/\b(and|then|also|plus|additionally)\b/g) || []).length >= 1,
                // Multiple files/modules mentioned
                (query.match(/[\w/]+\.\w{1,5}/g) || []).length >= 2,
                // Full-feature language
                /\b(implement|build|create|add|refactor|migrate)\b.*\b(feature|system|module|component|api|endpoint|page|service)\b/.test(query),
                // Multi-step language
                /\b(first|then|after that|finally|step \d)\b/.test(query),
                // Testing + implementation together
                /\b(test|tests|spec)\b.*\b(and|with|plus)\b.*\b(implement|build|write|code)\b/.test(query) ||
                  /\b(implement|build|write|code)\b.*\b(and|with|plus)\b.*\b(test|tests|spec)\b/.test(query),
                // Any mention of multiple areas
                /\b(frontend|backend|ui|api|database|config|build|deploy|ci|test|security)\b.*\b(and|also|plus)\b.*\b(frontend|backend|ui|api|database|config|build|deploy|ci|test|security)\b/.test(query),
              ];
              const complexityScore = complexitySignals.filter(Boolean).length;
              // The nudge demands batch_task delegation, so it must only fire
              // when the model's tier actually exposes the tool — otherwise it
              // is a false authority: "use batch_task" (tool hidden) plus "do
              // NOT explore yourself" (its only remaining option). Limited-tier
              // models get neither task nor batch_task (getToolAllowlist).
              const canDelegate = getToolAllowlist(inferModelTier(modelName)).includes('batch_task');
              // Only assert orchestrator authority for genuinely complex work:
              // explicit exploration/research intent, or 2+ independent signals.
              // A single "and" ("fix the bug and run tests") is not delegation
              // scale — the nudge forbids self-exploration and forces subagents.
              if (canDelegate && (isExplorationQuery || complexityScore >= 2)) {
                // Complex tasks should use batch_task with parallel subagents
                chatMessages.push({
                  role: 'system',
                  content:
                    `[SYSTEM: PRIORITY: Use batch_task for parallel delegation. You are the ORCHESTRATOR — do NOT do exploration or research yourself.\n` +
                    `Step 1: Call todowrite with a 3-5 item checklist.\n` +
                    `Step 2: Call batch_task with 2-3 parallel subagents. Example:\n` +
                    `batch_task(tasks=[\n` +
                    `  {agent:"explorer", description:"Map architecture, entry points, dependencies"},\n` +
                    `  {agent:"explorer", description:"Analyze tests, build/CI, config, security risks"}\n` +
                    `])\n` +
                    `Step 3: After batch_task returns, synthesize findings into a plan.\n` +
                    `Do NOT use single task for exploration. Do NOT list_directory yourself. batch_task is the DEFAULT.`,
                });
              }
            }

            while (!this.stopRequested) {
                    step++;
                    brain.performance.recordStep();
                    callbacks.onStep?.(step);
        if (step === 1) emitPhase(currentPhase);

        let hadEditThisStep = false;
        executor.beginStep(step);
        emitStreaming(true, '');
        emitStatus('Thinking…');

        // P1: between-turn monitor events → system reminders (skip step 1).
        if (step > 1 && typeof executor.drainMonitorReminders === 'function') {
          try {
            const monReminders = await executor.drainMonitorReminders();
            for (const body of monReminders) {
              chatMessages.push({
                role: 'system',
                content: systemReminderMessage(body),
              });
            }
          } catch {
            // Monitor drain is best-effort.
          }
        }

        if (step > maxSteps) {
          // L1: long-horizon auto-continue. If the caller granted a total
          // budget beyond the per-run ceiling, keep going instead of stopping
          // for a user nudge — bounded so a runaway loop still terminates.
          const autoBudget = this.options.autoContinueSteps;
          if (autoBudget && step <= autoBudget) {
            chatMessages.push({
              role: 'system',
              content: `[SYSTEM: Step ceiling reached (${maxSteps} steps) — auto-continuing. At step ${step}/${autoBudget}. Keep working toward the goal; do not stop until it is complete.]`,
            });
          } else {
            const capMessage: AgentMessage = {
              id: `msg-${Date.now()}-cap`,
              role: 'assistant',
              content: `Reached maximum step limit (${maxSteps}). Stopping to prevent infinite loops. You can continue by sending another message.`,
              createdAt: new Date().toISOString(),
            };
            emitStreaming(false, '');
            sendMessage(capMessage);
            await rollbackCurrentStep();
            break;
          }
        }

        // Prefer provider-reported prompt tokens when available; otherwise estimate.
        const estimatedTokens = estimateConversationTokens(chatMessages);
        const currentCtxTokens = Math.max(estimatedTokens, lastObservedPromptTokens);
        const ctxBudget = this.contextBudget;

        // Refresh structured state used by stagedCompact Tier 3.
        compactionState.planState =
          this.currentPlan?.documentContent || executor.getTodos().join('\n') || undefined;
        compactionState.verificationResults =
          verificationResults.length > 0 ? verificationResults : undefined;
        compactionState.editedFiles = Array.from(editedFilesThisRun);
        compactionState.openErrors = lastToolResults.filter((r) =>
          r.toLowerCase().startsWith('error'),
        );

        // P-6: Emit context meter every step so the UI can show a visible
        // used/remaining bar. Never silently truncate — the user sees pressure.
        if (callbacks.onContextMeter) {
          callbacks.onContextMeter({
            usedTokens: currentCtxTokens,
            budgetTokens: ctxBudget,
            step,
          });
        }

        const shrinkToolTails = (msgs: RunnerChatMessage[]): RunnerChatMessage[] =>
          msgs.map((m) =>
            m.role === 'tool' && m.content.length > 0
              ? { ...m, content: compactToolResultForHistory(m.content) }
              : m,
          );

        const runFullReplace = async (): Promise<boolean> => {
          try {
            emitStatus('Compacting context…');
            const fr = await fullReplaceCompact(chatMessages, {
              modelName,
              apiKey: this.selectApiKey(modelName) ?? null,
              provider: this.detectProvider(modelName),
              signal: abortSignal,
            });
            if (!fr.summary && fr.tokensAfter >= fr.tokensBefore) return false;
            chatMessages = shrinkToolTails(fr.messages as RunnerChatMessage[]);
            // Compaction rewrites the conversation and can drop the
            // [WORKING MEMORY] block; the snapshot taken before it is stale.
            // Reset so the next pack is a full pack, never a delta.
            prevWmSnapshot = null;
            lastFullReplaceStep = step;
            lastObservedPromptTokens = 0;
            agentLog(
              `Step ${step} | Full-replace ${fr.tokensBefore}→${fr.tokensAfter} (llm=${fr.usedLlm}, attempts=${fr.attempts})`,
            ).catch(() => {});
            sendMessage({
              id: `msg-${Date.now()}-ctx`,
              role: 'assistant',
              content: `Context compacted for the model: ~${fr.tokensBefore.toLocaleString()} → ~${fr.tokensAfter.toLocaleString()} tokens. Continuing with a structured summary of earlier work.`,
              createdAt: new Date().toISOString(),
            });
            return true;
          } catch (err) {
            agentLog(
              `Step ${step} | Full-replace failed: ${err instanceof Error ? err.message : String(err)}`,
            ).catch(() => {});
            return false;
          }
        };

        // Hard overflow (>100%): prefer LLM full-replace, fall back to
                  // inter-compaction (Grok-style chunked deep compaction), then stagedCompact.
                  if (currentCtxTokens > ctxBudget && !isPlanMode) {
                    const before = currentCtxTokens;
                    let didFull = false;
                    if (step - lastFullReplaceStep >= 3) {
                      didFull = await runFullReplace();
                    }
                    // Grok-style inter-compaction: chunked between-turn deep compaction.
                    if (!didFull && currentCtxTokens > ctxBudget * 1.2) {
                      try {
                        const asCompactionMsgs = chatMessages.map((m) => ({
                          role: m.role,
                          content: m.content,
                          toolCallId: m.tool_call_id,
                          isToolCall: !!(m.tool_calls && m.tool_calls.length > 0),
                        })) as CompactionMessage[];
                        const interResult = await interCompact(asCompactionMsgs, {
                          intraThresholdTokens: ctxBudget,
                          intraTailKeep: 10,
                          interChunkTokens: Math.floor(ctxBudget * 0.2),
                          minSummaryChars: 100,
                          compactionModel: modelName,
                        });
                        if (interResult.strategy !== 'none') {
                          chatMessages = interResult.messages.map((m) => ({
                            role: m.role,
                            content: m.content,
                            tool_call_id: m.toolCallId,
                          })) as RunnerChatMessage[];
                          didFull = true;
                          agentLog(
                            `Step ${step} | Inter-compaction ${interResult.originalTokens}→${interResult.compactedTokens} tokens (${interResult.summaryCount} chunks)`,
                          ).catch(() => {});
                        }
                      } catch {
                        // Inter-compaction is best-effort.
                      }
                    }
                    if (!didFull) {
                      chatMessages = shrinkToolTails(
                        stagedCompact(chatMessages, ctxBudget, compactionState) as RunnerChatMessage[],
                      );
                      prevWmSnapshot = null;
                      lastFullReplaceStep = step;
                    }
          const afterTokens = estimateConversationTokens(chatMessages);
          if (!didFull) {
            sendMessage({
              id: `msg-${Date.now()}-ctx`,
              role: 'assistant',
              content: `Context exceeded ${ctxBudget.toLocaleString()} tokens. Compaction reduced from ~${before.toLocaleString()} to ~${afterTokens.toLocaleString()} tokens. Continuing.`,
              createdAt: new Date().toISOString(),
            });
          }
        } else if (
          !isPlanMode &&
          shouldCompact(chatMessages, ctxBudget, lastObservedPromptTokens)
        ) {
          // Soft trigger (~75%): cheap staged snip first, then intra/inter
                    // compaction (Grok parity), then LLM full-replace if still pressured.
                    chatMessages = stagedCompact(
                      chatMessages,
                      ctxBudget,
                      compactionState,
                    ) as RunnerChatMessage[];
                    prevWmSnapshot = null;
                    // Grok-style intra-compaction: summarize head, keep tail intact.
                    if (shouldCompact(chatMessages, ctxBudget, lastObservedPromptTokens)) {
                      try {
                        const asCompactionMsgs = chatMessages.map((m) => ({
                          role: m.role,
                          content: m.content,
                          toolCallId: m.tool_call_id,
                          isToolCall: !!(m.tool_calls && m.tool_calls.length > 0),
                        })) as CompactionMessage[];
                        const intraResult = await intraCompact(asCompactionMsgs, {
                          intraThresholdTokens: Math.floor(ctxBudget * 0.75),
                          intraTailKeep: 10,
                          interChunkTokens: Math.floor(ctxBudget * 0.25),
                          minSummaryChars: 100,
                          compactionModel: modelName,
                        });
                        if (intraResult.strategy !== 'none') {
                          chatMessages = intraResult.messages.map((m) => ({
                            role: m.role,
                            content: m.content,
                            tool_call_id: m.toolCallId,
                          })) as RunnerChatMessage[];
                          prevWmSnapshot = null;
                          agentLog(
                            `Step ${step} | Intra-compaction ${intraResult.originalTokens}→${intraResult.compactedTokens} tokens`,
                          ).catch(() => {});
                        }
                      } catch {
                        // Intra-compaction is best-effort.
                      }
                    }
                    if (
                      shouldCompact(chatMessages, ctxBudget, lastObservedPromptTokens) &&
                      step - lastFullReplaceStep >= 4
                    ) {
                      const ok = await runFullReplace();
                      if (!ok) {
                        chatMessages = shrinkToolTails(chatMessages);
                        prevWmSnapshot = null;
                        lastFullReplaceStep = step;
                      }
                    }
        }

        const STALL_AFTER_EDIT_THRESHOLD = 15;
        const NO_EDIT_CEILING = 30;
        if (
          (successfulEdits > 0 && stepsWithoutEdit >= STALL_AFTER_EDIT_THRESHOLD) ||
          (successfulEdits === 0 && stepsWithoutEdit >= NO_EDIT_CEILING) ||
          (successfulEdits === 0 && consecutiveReadOnlySteps >= MAX_READONLY_EXPLORATION_STEPS)
        ) {
          const editsPart =
            successfulEdits > 0
              ? `${successfulEdits} edit(s) were made before the agent got stuck. `
              : consecutiveReadOnlySteps >= MAX_READONLY_EXPLORATION_STEPS
                ? `Exploration reached limit of ${consecutiveReadOnlySteps} read-only steps without making progress. `
                : 'The agent explored but never made any edits. ';
          const stuckMessage: AgentMessage = {
            id: `msg-${Date.now()}-stuck`,
            role: 'assistant',
            content: `No progress detected for ${Math.max(stepsWithoutEdit, consecutiveReadOnlySteps)} steps — stopping. ${editsPart}You can continue by sending another message.`,
            createdAt: new Date().toISOString(),
          };
          emitStreaming(false, '');
          sendMessage(stuckMessage);
          await rollbackCurrentStep();
          break;
        }

        if (chatMessages.length === 0 || chatMessages[0].role !== 'system') {
          chatMessages.unshift({ role: 'system', content: cachedSystemPrompt });
        }

        const stepsRemaining = Math.max(0, maxSteps - step);
        // Todos come only from this run's executor (chat-scoped).
        // Do NOT inject workspace-global plan/task files (.openllm/plan.md,
        // plan.md, tasks.md) — those leaked old plans/todos into brand-new
        // chats after delete/reimport of the same folder.
        // 4.6: Use delta packer — only send what changed since last step.
        // Full pack every 10 steps as a checkpoint to prevent drift.
        const wmInput = {
          phase: currentPhase,
          stepCount: step,
          maxSteps,
          stepsRemaining,
          todos: executor.getTodos(),
          editedFiles: Array.from(editedFilesThisRun),
          verificationResults,
          runningProcesses,
          lastResults: lastToolResults,
          repairAttempts: 0,
          modelTier: inferModelTier(modelName),
          recentlyReadFiles: Array.from(filesRead).slice(-15),
        };
        const forceFull = step === 1 || step % 10 === 0;
        const { pack: contextPack, snapshot: newWmSnapshot } = packAgentContextDelta(
          wmInput,
          prevWmSnapshot,
          forceFull,
        );
        prevWmSnapshot = newWmSnapshot;
        // ── Frozen prefix: update working memory in place (GAP 2) ──
                // Instead of strip+repush (which creates a new array every step and
                // triggers GC), find the existing [WORKING MEMORY] message and update
                // its content in place. If none exists yet (step 1), push one.
                // This keeps the message array structure stable so --cache-reuse can
                // match the full prefix (system + history) across steps.
                // ── AgentBrain: enrich context with memory, hunk summary, code graph ──
                        // Brain context goes FIRST in working memory (primacy effect — models
                        // attend more to the beginning of a block than the middle/end).
                        const lastUserMsg = [...chatMessages].reverse().find((m) => m.role === 'user');
                        const brainStart = Date.now();
                        const brainInjection = await brain.beforeModelCall(step, lastUserMsg?.content ?? '');
                        if (Date.now() - brainStart > 1000) {
                          logFlow('run', 'brain beforeModelCall slow', { step, tookMs: Date.now() - brainStart });
                        }
                        const brainBlock = brainInjection.text ? `[BRAIN CONTEXT]\n${brainInjection.text}\n\n` : '';
                        const wmContent = `[WORKING MEMORY]\n[SYSTEM: Step budget — ${stepsRemaining} of ${maxSteps} steps remaining.]\n${brainBlock}${contextPack.text}`;
        // Find the existing [WORKING MEMORY] block anywhere in the conversation
        // and update it in place. Pushing a fresh block per step would leave one
        // [WORKING MEMORY] copy per step — stale snapshots that bloat the prompt
        // and collide with the current one. The scan is safe: no other injected
        // block uses the '[WORKING MEMORY]' prefix. Tool results / nudges follow
        // the block, so it is not necessarily the last message.
        let existingWmIdx = -1;
        for (let i = chatMessages.length - 1; i >= 0; i--) {
          const wmCandidate = chatMessages[i];
          if (
            wmCandidate.role === 'system' &&
            typeof wmCandidate.content === 'string' &&
            wmCandidate.content.startsWith('[WORKING MEMORY]')
          ) {
            existingWmIdx = i;
            break;
          }
        }
        if (existingWmIdx >= 0) {
          // Update in place — no array reallocation, prefix stays stable.
          chatMessages[existingWmIdx] = { role: 'system', content: wmContent };
        } else {
          // First step or WM was lost (e.g. after compaction) — push at end.
          chatMessages.push({ role: 'system', content: wmContent });
        }
        agentLog(`Step ${step} | Injected context pack: ${contextPack.tokens} tokens`).catch(() => {});

        let result: ChatCompletionResult | undefined;
        let lastErr: unknown;
        // ECON-3: dedicated retry counters (exponential backoff). 429/5xx and
        // circuit-breaker-open are transient — retry them, don't hard-fail.
        let rateLimitRetries = 0;
        let circuitRetries = 0;
        // One-shot timeout retry: a hung model turn gets exactly one second
        // chance before the step fails (see isTimeout branch below).
        let timedOutOnce = false;
        // Shared across try (start/ok) and catch (error) so every attempt logs
        // wall time even when the call throws — declared per-step, set per-attempt.
        let modelCallStart = Date.now();
        const MAX_CIRCUIT_RETRIES = 3;
        for (let attempt = 0; attempt < 3 || rateLimitRetries < MAX_RATE_LIMIT_RETRIES; attempt++) {
          try {
            modelCallStart = Date.now();
            const apiKey = this.selectApiKey(modelName);
            if (this.stopRequested) break;
            const signal = abortSignal;
            const prov = this.detectProvider(modelName);
            const provParam =
              modelName.includes('/') || prov === 'openai' || prov === 'claude' ? prov : undefined;
            const toolPayload = getToolsForPhase(currentPhase, step);
            // OPERATE: opt-in small-model routing for routine turns only.
            const callModelName = resolveRoutineLocalModel(
              modelName,
              isPlanMode,
              chatMessages.reduce(
                (n, m) => n + Math.ceil(String((m as { content?: unknown }).content ?? '').length / 4),
                0,
              ),
            );
            // Keys are secrets — log presence + shape, never the value.
            logFlow('model', 'model call setup', {
              step,
              model: modelName,
              provider: prov,
              providerParam: provParam ?? null,
              keyPresent: Boolean(apiKey),
              keyLen: apiKey?.length ?? 0,
              tools: (toolPayload as unknown[]).length,
              timeoutMs: MODEL_TURN_TIMEOUT_MS,
            });

            // Stream tokens live (cloud + local) if the host wired a listener.
            // The backend emits `agent-token` events; we accumulate and surface
            // them via emitStreaming so the UI renders incrementally.
            let streamed = '';
            const unlisten = this.options.listenAgentToken
              ? this.options.listenAgentToken((token: string) => {
                  if (this.stopRequested) return;
                  if (streamed.length === 0) emitStatus(null);
                  streamed += token;
                  emitStreaming(true, streamed);
                })
              : undefined;
            logFlow('model', 'model call start', {
              step,
              model: modelName,
              attempt: attempt + 1,
              messages: chatMessages.length,
              phase: currentPhase,
            });
            const requestId = createGenerationRequestId(this.options.sessionId, step, attempt + 1);
            callbacks.onGenerationStart?.(requestId);
            try {
              result = await brain.wrapLlmCall(() => codingAgentChat(
                callModelName,
                foldSystemMessages(chatMessages),
                getToolsForPhase(currentPhase, step),
                apiKey,
                provParam,
                grammarAlwaysOn,
                signal,
                this.options.sessionId,
                MODEL_TURN_TIMEOUT_MS,
                requestId,
              ));
            } finally {
              callbacks.onGenerationEnd?.(requestId);
              unlisten?.();
            }
            logFlow('model', 'model call ok', {
              step,
              model: modelName,
              attempt: attempt + 1,
              contentLen: result?.content?.length ?? 0,
              contentHead: (result?.content ?? '').slice(0, 160),
              toolCalls: result?.tool_calls?.length ?? 0,
              toolNames: (result?.tool_calls ?? []).map((t) => t?.function?.name ?? '?'),
              finish: result?.finish_reason ?? '',
              streamedLen: streamed.length,
              tookMs: Date.now() - modelCallStart,
            });
            emitStatus(null);
            // Prefer the authoritative final content; fall back to streamed text.
            if (result && !result.content && streamed) result = { ...result, content: streamed };
            // UX-03: surface real usage when the backend provides metrics.
            if (result?.metrics) {
              const promptTokens = Number(result.metrics.prompt_tokens) || 0;
              const completionTokens = Number(result.metrics.eval_tokens) || 0;
              if (promptTokens > 0) {
                lastObservedPromptTokens = promptTokens;
              }
              if (promptTokens > 0 || completionTokens > 0) {
                callbacks.onUsage?.({ promptTokens, completionTokens });
              }
            } else if (result?.content) {
              // Fallback estimate so the session badge is not stuck at 0 forever.
              const estimated = Math.ceil(result.content.length / 4);
              if (estimated > 0) {
                callbacks.onUsage?.({ promptTokens: 0, completionTokens: estimated });
              }
            }
            agentLog(`Step ${step} | Content: ${result?.content?.slice(0, 500)}`).catch(() => {});
            break;
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            const errName = err instanceof Error ? err.name : typeof err;
            // Every model failure gets one tagged line with step/attempt/timing
            // so a stuck-Thinking run shows WHERE it died, not just that it did.
            logFlow('model', 'model call error', {
              step,
              model: modelName,
              attempt: attempt + 1,
              name: errName,
              error: errMsg.slice(0, 500),
              tookMs: Date.now() - modelCallStart,
              transient: isTransientModelError(err),
              rateLimitRetries,
              circuitRetries,
            });
            // Only a genuine stop (user Stop or the run's own abort signal)
            // may end the run silently. Providers and intermediaries also
            // throw abort-flavored errors for THEIR connection teardown —
            // treating those as user stops killed runs with zero feedback.
            const genuineStop =
              this.stopRequested ||
              (abortSignal?.aborted ?? false);
            if (genuineStop) {
              this.stopRequested = true;
              break;
            }
            // Also treat generic abort messages as stop (some polyfills differ).
            if (genuineStop && (
              err instanceof Error &&
              (/aborted|aborterror/i.test(err.name) || /aborted|aborterror/i.test(err.message))
            )) {
              this.stopRequested = true;
              break;
            }
            lastErr = err;
            const isTimeout =
              err instanceof Error && /timed out after \d+s/i.test(err.message);
            // Circuit breaker tripped (persistent endpoint failure). Wait for it
            // to recover instead of letting it hard-fail the run.
            if (err instanceof CircuitBreakerOpenError) {
              if (circuitRetries >= MAX_CIRCUIT_RETRIES) break;
              circuitRetries++;
              emitStatus(`Model endpoint recovering — retrying in a moment (${circuitRetries}/${MAX_CIRCUIT_RETRIES})`);
              await new Promise((r) => setTimeout(r, 10_000));
              continue;
            }
            // Timeouts: normally fail fast to avoid burning two more full
            // waits — BUT always allow one retry. Free-tier routers (9router)
            // occasionally hang a single turn; a lone retry recovers the run
            // without meaningfully extending worst-case latency (found via
            // 9router eval S10: first call hung 180s, second attempt passed).
            if (isTimeout || this.stopRequested) {
              if (isTimeout && !this.stopRequested && !timedOutOnce) {
                timedOutOnce = true;
                emitStatus('Model turn timed out — retrying once…');
                await new Promise((r) => setTimeout(r, 2_000));
                continue;
              }
              break;
            }
            // ECON-3: free-tier providers rate-limit aggressively. Give 429/5xx
            // exponential backoff (2s→4s→8s→16s→30s) instead of the 1.5s linear
            // budget that burned out and killed the whole run. The loop condition
            // lets this run up to MAX_RATE_LIMIT_RETRIES (the old fixed 3-attempt
            // loop never reached the cap).
            // 400 = bad request (permanent). Retrying identical input can
            // never succeed — fail fast instead of feeding the breaker.
            if (err instanceof Error && /API request failed: 400/i.test(err.message)) {
              break;
            }
            if (isTransientModelError(err) && rateLimitRetries < MAX_RATE_LIMIT_RETRIES) {
              rateLimitRetries++;
              const waitSec = Math.min(30, 2 ** rateLimitRetries);
              emitStatus(`Rate limited — retrying in ${waitSec}s (${rateLimitRetries}/${MAX_RATE_LIMIT_RETRIES})`);
              await new Promise((r) => setTimeout(r, waitSec * 1000 + Math.floor(Math.random() * 750)));
              continue;
            }
            if (attempt >= 2) {
              break;
            }
            if (shouldCompact(chatMessages, this.contextBudget, lastObservedPromptTokens)) {
              chatMessages = stagedCompact(
                chatMessages,
                this.contextBudget,
                compactionState,
              ) as RunnerChatMessage[];
              prevWmSnapshot = null;
              chatMessages = chatMessages.map((m) =>
                m.role === 'tool' && m.content.length > 0
                  ? { ...m, content: compactToolResultForHistory(m.content) }
                  : m,
              );
            }
            emitStatus(`Retrying… (${attempt + 2}/3)`);
            await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
          }
        }

        if (!result) {
          if (this.stopRequested) {
            emitStatus(null);
            emitStreaming(false, '');
            await rollbackCurrentStep();
            break;
          }
          emitStatus(null);
          logFlow('model', 'model call failed after retries', {
            step,
            model: modelName,
            error: lastErr instanceof Error ? lastErr.message : String(lastErr),
          });
          throw lastErr;
        }

        // In plan mode, capture a checklist the model emitted as the current plan.
        if (isPlanMode && !this.currentPlan && result.content) {
          const parsedPlan = parsePlanMarkdown(result.content);
          if (parsedPlan && parsedPlan.steps.length > 0) {
            this.currentPlan = parsedPlan;
            emitPlanChange();
          }
        }

        if (this.stopRequested) {
          emitStatus(null);
          emitStreaming(false, '');
          await rollbackCurrentStep();
          break;
        }

        let toolCalls: ToolCallResult[] = result.tool_calls;
        logFlow('tool', 'tool dispatch', {
          step,
          native: result.tool_calls.length,
          finish: result.finish_reason ?? null,
          contentEmpty: !result.content?.trim(),
        });
        if (toolCalls.length === 0) {
          const parsedTextCalls = parseToolCallsFromResponse(result.content);
          if (parsedTextCalls.length > 0) {
            logFlow('tool', 'text-recovery parsed calls', {
              step,
              count: parsedTextCalls.length,
              names: parsedTextCalls.map((c) => c.tool),
            });
            toolCalls = parsedTextCalls.map((call, index) => {
              const args = { ...call.args };
              // Recovered prose→write_file guesses must not ride the normal
              // write allow path — force them through approval below.
              if (call.recovered && call.tool === 'write_file') {
                args.__recoveredWrite = true;
              }
              return {
                id: `text-tool-${Date.now()}-${index}`,
                type: 'function',
                function: {
                  name: call.tool,
                  arguments: JSON.stringify(args),
                },
              };
            });
          }

          if (toolCalls.length === 0) {
            toolCalls = this.lastResortExtract(result.content);
            if (toolCalls.length > 0) {
              logFlow('tool', 'last-resort extracted calls', {
                step,
                count: toolCalls.length,
                names: toolCalls.map((c) => c.function?.name ?? '?'),
              });
            }
          }
        }

        toolCalls = toolCalls.map((tc) => ({
          ...tc,
          function: {
            ...tc.function,
            name: tc.function.name.replace(/<\|[^>]*\|>[^<]*/g, '').trim(),
          },
        }));
        if (toolCalls.length > 0) {
          // One line per step with the exact calls + arg preview — the line
          // that answers "what is the agent doing right now".
          logFlow('tool', 'executing tools', {
            step,
            calls: toolCalls.map((c) => ({
              name: c.function.name,
              args: c.function.arguments.slice(0, 200),
            })),
          });
        }

        const hasUnclosedJsonBlock =
          result.content.includes('```json') &&
          (result.content.match(/```json/g) || []).length >
            (result.content.match(/\n```/g) || []).length;
        const isTruncated = result.finish_reason === 'length' || hasUnclosedJsonBlock;

        if (isTruncated && toolCalls.length === 0) {
          chatMessages.push(
            { role: 'assistant', content: result.content },
            {
              role: 'system',
              content:
                'Your previous response was TRUNCATED — you ran out of output tokens and your tool call was too incomplete to recover. Use smaller write_file calls.',
            },
          );
          executor.endStep();
          continue;
        }

        const newEdits: PendingEdit[] = [];
        const pendingEditByToolCallId = new Map<string, PendingEdit>();
        const toolResultMessages: { role: 'tool'; content: string; tool_call_id: string }[] = [];

        // Live tool-card state for this step. Updated as each tool finishes so
        // cards flip to "Created"/"Edited" immediately instead of staying on
        // "Creating…" until the next model turn.
        const liveToolStatus = new Map<
          string,
          { status: 'pending' | 'executing' | 'completed' | 'failed'; result?: string; args?: Record<string, unknown> }
        >();
        // Stable ids for the whole step (avoid Date.now() drift between emits).
        const toolCallIds = toolCalls.map(
          (call, i) => call.id || `tool-step${step}-${i}`,
        );
        const idForCall = (call: ToolCallResult): string => {
          if (call.id) {
            const byId = toolCalls.findIndex((c) => c.id === call.id);
            if (byId >= 0) return toolCallIds[byId];
            return call.id;
          }
          const idx = toolCalls.indexOf(call);
          if (idx >= 0) return toolCallIds[idx];
          return `tool-step${step}-orphan`;
        };
        const emitLiveToolDelta = () => {
          callbacks.onToolDelta?.(
            toolCalls.map((call, i) => {
              const id = toolCallIds[i];
              const live = liveToolStatus.get(id);
              return {
                id,
                tool: call.function.name,
                args: live?.args ?? this.safeParseArgs(call.function.arguments),
                status: live?.status ?? 'executing',
                result: live?.result,
              };
            }),
          );
        };
        for (let i = 0; i < toolCalls.length; i++) {
          liveToolStatus.set(toolCallIds[i], {
            status: 'executing',
            args: this.safeParseArgs(toolCalls[i].function.arguments),
          });
        }
        emitLiveToolDelta();

        const markToolDone = (
          call: ToolCallResult,
          content: string,
          pendingEdit?: PendingEdit,
        ) => {
          const id = idForCall(call);
          const failed = /^\s*(error|\[[^\]]*error)/i.test(content);
          const baseArgs = this.safeParseArgs(call.function.arguments);
          const args = pendingEdit
            ? {
                ...baseArgs,
                __diffAdded: pendingEdit.addedLines,
                __diffRemoved: pendingEdit.removedLines,
                __editKind: pendingEdit.kind,
              }
            : baseArgs;
          liveToolStatus.set(id, {
            status: failed ? 'failed' : 'completed',
            result: content,
            args,
          });
          emitLiveToolDelta();
        };

        const READ_ONLY_TOOLS = new Set([
          'read_file',
          'list_directory',
          'search_code',
          'search_codebase',
          'find_symbol',
          'get_callers',
          'get_callees',
          'get_implementations',
          'blast_radius',
          'glob',
          'grep',
          'lsp',
          'webfetch',
          'websearch',
          'read_process_output',
          'list_processes',
          'memory_recall',
        ]);
        const WRITE_TOOLS = new Set(['edit_file', 'write_file', 'create_directory']);
        const PROGRESS_TOOLS = new Set([
          'run_command',
          'start_process',
          'kill_process',
          'monitor',
          'run_tests',
          'delete_path',
          'rename_path',
          'create_directory',
          'batch_patch',
          'apply_patch',
          'write_file',
          'edit_file',
          'todowrite',
          'attempt_completion',
        ]);

        const inferPhaseFromToolCall = (call: ToolCallResult): AgentPhase | null => {
          const name = call.function.name;
          if (name === 'todowrite') return AgentPhase.plan;
          if (READ_ONLY_TOOLS.has(name)) return AgentPhase.explore;

          let path = '';
          try {
            path = String((JSON.parse(call.function.arguments) as Record<string, unknown>).path || '');
          } catch {
            path = '';
          }
          if (
            path &&
            (/(?:^|\/)plan\.md$/i.test(path) || /(?:^|\/)TODO(?:\.md)?$/i.test(path))
          ) {
            return AgentPhase.plan;
          }

          if (
            WRITE_TOOLS.has(name) ||
            name === 'apply_patch' ||
            name === 'batch_patch' ||
            name === 'delete_path' ||
            name === 'rename_path'
          ) {
            return AgentPhase.edit;
          }

          if (['run_command', 'run_tests', 'start_process', 'kill_process', 'monitor'].includes(name)) {
            return AgentPhase.verify;
          }

          if (name === 'attempt_completion') return AgentPhase.complete;

          return null;
        };

        const updatePhaseFromToolCalls = (calls: ToolCallResult[]): void => {
          for (const call of calls) {
            const phase = inferPhaseFromToolCall(call);
            if (phase !== null && phase !== currentPhase) {
              emitPhase(phase);
              break;
            }
          }
        };

        updatePhaseFromToolCalls(toolCalls);

        let sequentialCalls = toolCalls.filter((c) => !READ_ONLY_TOOLS.has(c.function.name));
        const parallelCalls = toolCalls.filter((c) => READ_ONLY_TOOLS.has(c.function.name));

        // Deduplicate write tools across steps.
        for (const call of [...sequentialCalls]) {
          if (!WRITE_TOOLS.has(call.function.name)) continue;
          try {
            const args = JSON.parse(call.function.arguments) as Record<string, unknown>;
            const path = String(args.path || '');
            const search = String(args.search || '');
            const searchHash = search.slice(0, 80);
            const alreadyDone = loopHistory.some(
              (h) =>
                h.toolName === call.function.name &&
                h.primaryArg === path &&
                h.searchHash === searchHash &&
                !h.wasError,
            );
            if (alreadyDone && search) {
              sequentialCalls = sequentialCalls.filter((c) => c.id !== call.id);
              const skipContent = `Skipped: You already edited ${path} with the same search string in a previous step. Try a different search string or use write_file to replace the whole file. If the task is complete, call attempt_completion.`;
              toolResultMessages.push({
                role: 'tool',
                content: skipContent,
                tool_call_id: call.id,
              });
              markToolDone(call, skipContent);
              const failCount = (failedEditsPerFile.get(path) || 0) + 1;
              failedEditsPerFile.set(path, failCount);
              if (failCount >= FAILED_EDIT_THRESHOLD) {
                chatMessages.push({
                  role: 'system',
                  content: `[SYSTEM: edit_file has failed/dedup-blocked ${failCount} times on "${path}". Stop retrying edit_file. Use write_file to overwrite the entire file — overwrite is now permitted.]`,
                });
              }
            }
          } catch {
            /* ignore parse errors */
          }
        }

        const executeOneToolCall = async (
          call: ToolCallResult,
        ): Promise<{
          toolCallId: string;
          content: string;
          pendingEdit?: PendingEdit;
          pendingEdits?: PendingEdit[];
          needsRefresh?: boolean;
        }> => {
          if (this.stopRequested) {
            const content = 'Skipped: generation stopped by user';
            markToolDone(call, content);
            return { toolCallId: call.id, content };
          }
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            const rawArgs = call.function.arguments;
            const trimmed = rawArgs.trimEnd();
            const looksTruncated = trimmed.length > 50 && !trimmed.endsWith('}');
            const truncationHint = looksTruncated
              ? ' Your output was likely TRUNCATED — the JSON is incomplete.'
              : ' Make sure your arguments are valid JSON.';
            const content = `Error: Could not parse tool arguments for ${call.function.name}.${truncationHint} First 200 chars: ${rawArgs.slice(0, 200)}`;
            markToolDone(call, content);
            return { toolCallId: call.id, content };
          }

          // ── P-3: PreToolUse hooks ──
          // Policy hooks can deny, ask, or rewrite args before execution.
          try {
            const hookDecision = await runPreToolUseHooks({
              toolName: call.function.name,
              args,
              toolCallId: call.id,
              sessionId: this.options.sessionId,
              step,
            });
            if (hookDecision.action === 'deny') {
              const content = `Error: Tool "${call.function.name}" blocked by policy: ${hookDecision.reason || 'denied'}`;
              markToolDone(call, content);
              return { toolCallId: call.id, content };
            }
            if (hookDecision.rewrittenArgs) {
              args = hookDecision.rewrittenArgs;
            }
            // 'ask' is handled by the existing approval flow below.
          } catch {
            // Hook infrastructure error — don't block the tool call.
          }

          if (call.function.name === 'attempt_completion') {
            // ── Verification hard gate (GAP 9) ──
            // If files were edited this run, verify them BEFORE allowing completion.
            // The model CANNOT declare "done" while tsc/cargo/pytest fails.
            // Max 3 rejection cycles to prevent infinite loops. B2: once the cap
            // is hit we STOP the run as a failure instead of forcing completion
            // through — a run must never claim done with a red typecheck.
            // Only fires when the workspace has a recognizable project manifest
            // (package.json, Cargo.toml, go.mod, pyproject.toml) so we don't
            // block completion in empty/test workspaces.
            const hasProjectManifest = await this.workspaceHasProjectManifest(workspaceRoot);
            if (editedFilesThisRun.size > 0 && !isPlanMode && hasProjectManifest) {
              try {
                const gate = await runVerificationGate({
                  workspaceRoot,
                  paths: Array.from(editedFilesThisRun),
                });
                if (!gate.passed) {
                  if (verificationRejections < MAX_VERIFICATION_REJECTIONS) {
                    verificationRejections++;
                    const rejectContent =
                      `Verification FAILED (attempt ${verificationRejections}/${MAX_VERIFICATION_REJECTIONS}). ` +
                      `You cannot complete until verification passes.\n${gate.summary}\n` +
                      gate.results
                        .filter((r) => !r.passed)
                        .map((r) => `  ${r.command}: exit ${r.exitCode}\n  ${(r.stderr || r.stdout).slice(0, 500)}`)
                        .join('\n');
                    markToolDone(call, rejectContent);
                    // Inject a system nudge so the model prioritizes fixing.
                    chatMessages.push({
                      role: 'system',
                      content: `[SYSTEM: attempt_completion REJECTED — verification failed. Fix the errors above before calling attempt_completion again. ${MAX_VERIFICATION_REJECTIONS - verificationRejections} attempt(s) remaining before the run is stopped.]`,
                    });
                    return { toolCallId: call.id, content: rejectContent };
                  }
                  // Cap reached — stop, do NOT complete.
                  verificationHardStop = true;
                  const blockContent =
                    `Verification FAILED after ${MAX_VERIFICATION_REJECTIONS} attempts. ` +
                    `The task is NOT complete — the code does not verify. Stopping the run.\n${gate.summary}\n` +
                    gate.results
                      .filter((r) => !r.passed)
                      .map((r) => `  ${r.command}: exit ${r.exitCode}\n  ${(r.stderr || r.stdout).slice(0, 500)}`)
                      .join('\n');
                  markToolDone(call, blockContent);
                  chatMessages.push({
                    role: 'system',
                    content: `[SYSTEM: Verification failed after ${MAX_VERIFICATION_REJECTIONS} attempts. Do NOT call attempt_completion again — the task is not complete. Stopping.]`,
                  });
                  return { toolCallId: call.id, content: blockContent };
                }
              } catch {
                // Verification infrastructure error — don't block completion.
                agentLog('Verification gate error — allowing completion').catch(() => {});
              }
            }

            completionSignaled = true;
            completionSummary = String(args.summary || args.result || 'Task complete');
            // Plan mode only *writes* the plan — do NOT mark it completed.
            // Build/auto marks remaining implementation steps done on finish.
            syncPlanFromTodos();
            if (this.currentPlan && !isPlanMode) {
              this.currentPlan = {
                ...this.currentPlan,
                steps: this.currentPlan.steps.map((s) => ({ ...s, done: true })),
                status: 'completed',
              };
              emitPlanChange();
            } else if (this.currentPlan && isPlanMode) {
              // Keep plan active so user can still Build from it.
              this.currentPlan = { ...this.currentPlan, status: 'active' };
              emitPlanChange();
            }
            const content = `__COMPLETION__: ${completionSummary}`;
            markToolDone(call, content);
            return { toolCallId: call.id, content };
          }

          const filePath = String(args.path || '');
          if (call.function.name === 'read_file' && filePath) {
            const readOffset = typeof args.offset === 'number' ? args.offset : 0;
            const cooldownKey = readOffset > 0 ? `${filePath}:${readOffset}` : filePath;
            const lastReadStep = recentReads.get(cooldownKey) ?? recentReads.get(filePath);
            const lastEditStep = recentEdits.get(filePath) || 0;
            const wasEditedSinceRead = lastEditStep > (lastReadStep || 0);
            const sessionAlreadyRead = filesRead.has(filePath) || executor.hasSessionRead(filePath);
            // Cross-turn: if this chat already read the file and nothing edited it, skip.
            if (sessionAlreadyRead && !wasEditedSinceRead) {
              const content = `Skipped: You already read "${filePath}" earlier in this chat and it hasn't been edited since. Use that knowledge — do not re-read. Proceed with edit_file/write_file/search as needed.`;
              markToolDone(call, content);
              return { toolCallId: call.id, content };
            }
            if (
              lastReadStep !== undefined &&
              step - lastReadStep < REREAD_COOLDOWN_STEPS &&
              !wasEditedSinceRead
            ) {
              const content = `Skipped: You already read "${filePath}" ${step - lastReadStep} step(s) ago and it hasn't been edited since. Use the content you already know — call edit_file with the next change.`;
              markToolDone(call, content);
              return { toolCallId: call.id, content };
            }
            filesRead.add(filePath);
            recentReads.set(cooldownKey, step);
            recentReads.set(filePath, step);
            trimRecentReads();
            executor.trackFileRead(filePath);
          }
          // F1+F3 (closed): dedup read/search lookups so the parent agent doesn't
          // spam the same grep/glob/search_code/search_codebase/webfetch/websearch/
          // memory_recall — plus symbol/LSP/process/list_directory reads (NEW-4/6),
          // which previously had no short-circuit and burned tokens on repeats.
          const MAIN_DEDUP_TOOLS = new Set([
            'grep', 'glob', 'search_code', 'search_codebase',
            'webfetch', 'websearch', 'memory_recall',
            // Symbol/code-intel reads (NEW-4): identical repeats are pure waste.
            'find_symbol', 'get_callers', 'get_callees', 'get_implementations',
            'blast_radius', 'lsp',
            // Process reads (NEW-4): read_process_output / list_processes are idempotent
            // over a short window; list_directory is a directory read (NEW-6).
            'read_process_output', 'list_processes', 'list_directory',
          ]);
          if (MAIN_DEDUP_TOOLS.has(call.function.name)) {
            // Key on whichever identifying argument the tool uses. Symbol tools key
            // on symbol_id/name(s); LSP on operation+file_path(+query); process tools
            // on id; list_directory on path.
            const searchPart = String(
              args.pattern || args.query || args.search || args.url ||
              args.symbol_id || args.symbol_ids || args.name || args.names ||
              args.id || args.path || args.file_path ||
              args.operation || '',
            ).trim().toLowerCase();
            // For LSP, operation alone is ambiguous — fold in file_path+query+line
            // so the same operation on a different file/position is NOT deduped.
            const lspExtra = call.function.name === 'lsp'
              ? `:${String(args.operation || '').toLowerCase()}:${String(args.file_path || '').toLowerCase()}:${String(args.line ?? '')}:${String(args.character ?? '')}`
              : '';
            const filePatternPart = String(args.file_pattern || '').trim().toLowerCase();
            const key = `${call.function.name}:${searchPart}|${filePatternPart}${lspExtra}`;
            if (searchPart) {
              if (recentSearches.has(key)) {
                const content = `Skipped: You already ran this exact ${call.function.name} ("${searchPart}") earlier in this chat. Use the results already in context — do not repeat it.`;
                markToolDone(call, content);
                return { toolCallId: call.id, content };
              }
              recentSearches.add(key);
            }
          }
          if (call.function.name === 'write_file' && filePath) {
            filesRead.add(filePath);
            executor.trackFileRead(filePath);
          }
          // Allow edit if read earlier this chat OR this run (not only this step).
          if (
            call.function.name === 'edit_file' &&
            filePath &&
            !filesRead.has(filePath) &&
            !executor.hasSessionRead(filePath)
          ) {
            const content = `Error: You must read_file("${filePath}") before editing it. Your search string will be wrong if you haven't read the file first.`;
            markToolDone(call, content);
            return { toolCallId: call.id, content };
          }

          if (
            call.function.name === 'write_file' &&
            filePath &&
            (failedEditsPerFile.get(filePath) || 0) >= FAILED_EDIT_THRESHOLD &&
            args.overwrite !== true
          ) {
            args = { ...args, overwrite: true };
          }

          let { result: toolResult, pendingEdit, pendingEdits, needsApproval, command: cmd } =
            await executor.executeToolWithLimits(call.function.name, args);
          const editsFromResult = (): PendingEdit[] =>
            pendingEdits && pendingEdits.length > 0
              ? pendingEdits
              : pendingEdit
                ? [pendingEdit]
                : [];

          // B6: prose-recovered write_file guesses bypassed the approval gate
          // whenever writes were allowed. Force them through approval exactly
          // like a needsApproval tool — the user sees the path + content
          // before anything lands on disk.
          if (
            call.function.name === 'write_file' &&
            (args as Record<string, unknown>).__recoveredWrite === true &&
            !needsApproval
          ) {
            needsApproval = true;
            cmd = `__TOOL__write_file`;
            toolResult = `Recovered write_file requires user approval: ${String((args as Record<string, unknown>).path ?? 'file')}`;
          }

          toolResult = applyOutputLimit(toolResult, getOutputCapForModel(modelName));

          if (toolResult.trimStart().startsWith('Error')) {
                      brain.performance.recordError();
                      if (call.function.name === 'edit_file' && filePath) {
              filesRead.add(filePath);
              recentReads.set(filePath, step);
              trimRecentReads();
              failedEditsPerFile.set(filePath, (failedEditsPerFile.get(filePath) || 0) + 1);
            }
            if (call.function.name === 'write_file' && filePath) {
              filesRead.add(filePath);
              failedEditsPerFile.set(filePath, (failedEditsPerFile.get(filePath) || 0) + 1);
            }
          } else if (!needsApproval && pendingEdit) {
            // Record only an edit that the executor actually applied. Approval
            // previews are successful tool responses, but are not mutations.
            const appliedPath = pendingEdit.path || filePath;
            const isFileMutation =
              call.function.name === 'edit_file' ||
              call.function.name === 'write_file' ||
              call.function.name === 'apply_patch' ||
              call.function.name === 'batch_patch';
            if (isFileMutation && appliedPath) {
              // Verify edit_file only after an actual mutation was applied.
              if (call.function.name === 'edit_file' && args.search) {
                try {
                  const verifyResult = await executor.executeToolWithLimits('read_file', {
                    path: appliedPath,
                    offset: 0,
                    limit: 500,
                  });
                  if (
                    verifyResult.result.includes(String(args.search)) &&
                    !verifyResult.result.includes(String(args.replace))
                  ) {
                    toolResult += '\n[WARNING: Edit verification inconclusive — the search string is still present or the replacement was not found. Verify manually.]';
                  }
                } catch {
                  // Verification failure is non-fatal.
                }
              }
            }
          }

          if (needsApproval && cmd) {
            let approved: ToolApprovalResult;
            if (this.options.autoApproveCommands) {
              approved = { approved: true, scope: 'session' };
            } else if (callbacks.onNeedsApproval) {
              approved = await callbacks.onNeedsApproval({
                sessionId: this.options.sessionId,
                toolName: call.function.name,
                args,
                command: cmd,
                toolCallId: call.id,
              });
            } else {
              approved = false;
            }
            // Stop can race the approval promise. Do not execute a command or
            // destructive file operation that was approved after the run ended.
            // The approval promise can resolve at the same instant as Stop.
            // Check the signal again at the replay boundary, immediately before
            // any command or mutating tool is allowed to start.
            if (
              approvalGranted(approved) &&
              (this.stopRequested || abortSignal.aborted)
            ) {
              approved = 'skip';
            }
            let resultContent: string;
            let approvedPendingEdit: PendingEdit | undefined;
            let approvedPendingEdits: PendingEdit[] | undefined;
            if (approved === 'skip') {
              // User clicked "Skip" — skip THIS command only and continue.
              resultContent = `[SYSTEM: The user skipped this command. Do NOT retry it. Continue with the next task or call attempt_completion if the work is done.]`;
            } else if (
              approvalGranted(approved) &&
              !this.stopRequested &&
              !abortSignal.aborted
            ) {
              let output: string;
              if (cmd.startsWith('__DELETE__') || cmd.startsWith('__RENAME__')) {
                output = await executor.runApprovedFileOperation(cmd);
                resultContent = output;
              } else if (cmd.startsWith('__TOOL__')) {
                const approvedTool = cmd.slice('__TOOL__'.length);
                const approvedOut = await executor.executeToolWithPermission(
                  approvedTool,
                  args,
                  'allow',
                  approvalScope(approved),
                );
                resultContent = approvedOut.result;
                approvedPendingEdit = approvedOut.pendingEdit;
                approvedPendingEdits = approvedOut.pendingEdits;
              } else {
                              const maxTime =
                                typeof args.max_time_secs === 'number' && Number.isFinite(args.max_time_secs)
                                  ? Math.max(1, Math.floor(args.max_time_secs as number))
                                  : undefined;
                              // ── GAP #17: Streaming tool output with early error detection ──
                              // Accumulate streamed output and detect error patterns early so the
                              // agent doesn't wait for a 60s build to finish before seeing failures.
                              let streamedOutput = '';
                              let earlyErrorDetected = false;
                              const ERROR_PATTERNS = [
                                /error\[E\d+\]/,           // Rust compiler errors
                                /error TS\d+:/,            // TypeScript errors
                                /SyntaxError:/,            // JS syntax errors
                                /FAILED|FAIL\b/,           // Test failures
                                /error: could not compile/, // Cargo build failure
                                /Build failed/,            // Generic build failure
                                /ModuleNotFoundError/,     // Python import errors
                                /cannot find/,             // Rust "cannot find" errors
                              ];
                              output = await executor.runApprovedCommand(cmd, maxTime, {
                                onOutput: (chunk, isStderr) => {
                                  callbacks.onCommandOutput?.(chunk, isStderr, call.id);
                                  // Early error detection: check first 2000 chars for error patterns
                                  if (!earlyErrorDetected && streamedOutput.length < 2000) {
                                    streamedOutput += chunk;
                                    if (isStderr || ERROR_PATTERNS.some((p) => p.test(streamedOutput))) {
                                      earlyErrorDetected = true;
                                      // Inject early signal so the agent knows this is failing
                                      callbacks.onCommandOutput?.(
                                        '\n[EARLY ERROR DETECTED — command is failing, consider aborting]',
                                        true,
                                        call.id,
                                      );
                                    }
                                  }
                                },
                                onStatus: (elapsedSecs) =>
                                  callbacks.onCommandStatus?.(elapsedSecs, call.id),
                              });
                              resultContent = `Command: ${cmd}\n${output}`;
                              if (earlyErrorDetected) {
                                resultContent += '\n[NOTE: Errors were detected early in the output. Fix the errors before re-running.]';
                              }
                            }
              if (cmd.startsWith('__DELETE__') || cmd.startsWith('__RENAME__')) {
                callbacks.onFileExplorerRefresh?.();
                const encodedPath = cmd.replace(/^__(DELETE|RENAME)__/, '');
                if (encodedPath) callbacks.onFileModified?.(encodedPath);
              }
              this.advancePlanForTool(call.function.name, args);
            } else {
              resultContent = cmd.startsWith('__DELETE__')
                ? 'Deletion skipped by user'
                : cmd.startsWith('__RENAME__')
                ? 'Rename skipped by user'
                : callbacks.onNeedsApproval
                  ? `Command skipped by user: ${cmd}`
                  : `[SYSTEM: Approval required, but no approval handler is configured (headless run). The command was not executed. Do NOT retry it — either re-run with autoApprove enabled or complete this task without the command.] ${cmd}`;
            }
            const appliedApprovedEdits = approvedPendingEdits && approvedPendingEdits.length > 0
              ? approvedPendingEdits
              : approvedPendingEdit
                ? [approvedPendingEdit]
                : [];
            if (appliedApprovedEdits.length > 0) {
              newEdits.push(...appliedApprovedEdits);
              pendingEditByToolCallId.set(call.id, appliedApprovedEdits[0]);
              callbacks.onStreamingWriteDone?.();
                            successfulEdits += appliedApprovedEdits.length;
                            for (const _edit of appliedApprovedEdits) brain.performance.recordEdit();
                            hadEditThisStep = true;
                            stepsWithoutEdit = 0;
                            const approvedTool = cmd.startsWith('__TOOL__') ? cmd.slice('__TOOL__'.length) : call.function.name;
              if (['write_file', 'edit_file', 'apply_patch', 'batch_patch'].includes(approvedTool)) {
                for (const edit of appliedApprovedEdits) {
                  recentEdits.set(edit.path, step);
                  failedEditsPerFile.set(edit.path, 0);
                  callbacks.onFileModified?.(edit.path);
                  editedFilesThisRun.add(edit.path);
                }
              }
            }
            if (cmd.startsWith('__TOOL__')) {
              const approvedTool = cmd.slice('__TOOL__'.length);
              emitToolEventForCall(approvedTool, args, resultContent, approvedPendingEdit);
            } else if (cmd.startsWith('__DELETE__') || cmd.startsWith('__RENAME__')) {
              emitToolEventForCall(call.function.name, args, resultContent);
            } else {
              emitToolEventForCall(call.function.name, args, resultContent);
            }
            markToolDone(call, resultContent, appliedApprovedEdits[0]);
            return {
              toolCallId: call.id,
              content: resultContent,
              pendingEdit: appliedApprovedEdits[0],
              pendingEdits: appliedApprovedEdits,
            };
          }

          const appliedEdits = editsFromResult();
          if (appliedEdits.length > 0) {
            newEdits.push(...appliedEdits);
            pendingEditByToolCallId.set(call.id, appliedEdits[0]);
            callbacks.onStreamingWriteDone?.();
            successfulEdits += appliedEdits.length;
            for (const _edit of appliedEdits) brain.performance.recordEdit();
            hadEditThisStep = true;
            stepsWithoutEdit = 0;
            for (const edit of appliedEdits) {
              const appliedPath = edit.path || filePath;
              if (appliedPath) {
                recentEdits.set(appliedPath, step);
                failedEditsPerFile.set(appliedPath, 0);
                callbacks.onFileModified?.(appliedPath);
                editedFilesThisRun.add(appliedPath);
              }
            }
          }

          const needsRefresh = ['create_directory', 'write_file', 'edit_file'].includes(
            call.function.name,
          );
          if (needsRefresh) callbacks.onFileExplorerRefresh?.();

          const toolFailed = /^\s*(error|\[[^\]]*error)/i.test(toolResult);
          const resultPreview = toolFailed
            ? `ERROR: ${toolResult.slice(0, 200)}`
            : `OK: ${toolResult.slice(0, 120)}`;
          agentLog(`Step ${step} | ${call.function.name} result → ${resultPreview}${toolResult.length > 200 ? '...' : ''}`).catch(
            () => {},
          );
          // Tagged tool-result line — pairs with 'executing tools' above so a
          // grep of [flow:tool] shows call → result for every step.
          logFlow('tool', 'tool result', {
            step,
            name: call.function.name,
            ok: !toolFailed,
            len: toolResult.length,
            preview: toolResult.slice(0, 200),
          });
          if (!toolFailed && !toolResult.startsWith('Skipped:')) {
            this.advancePlanForTool(call.function.name, args);
          }
          emitToolEventForCall(call.function.name, args, toolResult, appliedEdits[0]);
          markToolDone(call, toolResult, appliedEdits[0]);
          return {
            toolCallId: call.id,
            content: toolResult,
            pendingEdit: appliedEdits[0],
            pendingEdits: appliedEdits,
            needsRefresh,
          };
        };

        if (parallelCalls.length > 0) {
          // Settle one-by-one so each card can flip to completed as it finishes
          // (Promise.all alone would leave every card "executing" until the slowest).
          await Promise.all(
            parallelCalls.map(async (c) => {
              const r = await executeOneToolCall(c);
              toolResultMessages.push({ role: 'tool', content: r.content, tool_call_id: r.toolCallId });
            }),
          );
        }

        // ── Path-scoped parallel writes (GAP 6) ──
        // Group sequential calls by target path. Calls targeting DIFFERENT
        // paths run in parallel (cap 6). Same path → serial (preserve order).
        // Pathless tools (run_command, todowrite, etc.) → serial after writes.
        const WRITE_TOOL_NAMES = new Set([
          'write_file', 'edit_file', 'apply_patch', 'batch_patch',
          'create_directory', 'delete_path', 'rename_path',
        ]);
        const PATHLESS_TOOLS = new Set([
          'run_command', 'run_tests', 'start_process', 'kill_process', 'monitor',
          'todowrite', 'attempt_completion', 'memory_store', 'memory_recall',
          'memory_forget', 'git_commit', 'git_branch', 'create_checkpoint',
          'undo_checkpoint', 'task', 'batch_task', 'check_subagent',
          'list_subagents', 'wait_tasks', 'skill', 'search_mcp_tools',
        ]);

        const pathGroups = new Map<string, ToolCallResult[]>();
        const pathlessCalls: ToolCallResult[] = [];
        for (const call of sequentialCalls) {
          if (PATHLESS_TOOLS.has(call.function.name) || !WRITE_TOOL_NAMES.has(call.function.name)) {
            pathlessCalls.push(call);
            continue;
          }
          let targetPath = '';
          try {
            const a = JSON.parse(call.function.arguments) as Record<string, unknown>;
            targetPath = String(a.path || a.file || '');
          } catch { /* empty */ }
          if (!targetPath) {
            pathlessCalls.push(call);
            continue;
          }
          const key = targetPath.replace(/\\/g, '/').toLowerCase();
          if (!pathGroups.has(key)) pathGroups.set(key, []);
          pathGroups.get(key)!.push(call);
        }

        const MAX_PARALLEL_WRITES = 6;
        const groupEntries = Array.from(pathGroups.values());

        // Run path groups in parallel (each group is serial within its path).
        // Cap concurrency to avoid thrashing disk/LSP.
        // Production fix: collect results per-group, then merge in deterministic
        // order (matching the original toolCalls order) so the model sees results
        // in the same order it issued the calls.
        const parallelResults: Array<{ toolCallId: string; content: string; call: ToolCallResult }> = [];
        for (let i = 0; i < groupEntries.length; i += MAX_PARALLEL_WRITES) {
          if (this.stopRequested) break;
          const batch = groupEntries.slice(i, i + MAX_PARALLEL_WRITES);
          const batchResults = await Promise.all(
            batch.map(async (group) => {
              const groupResults: Array<{ toolCallId: string; content: string; call: ToolCallResult }> = [];
              for (const call of group) {
                if (this.stopRequested) break;
                const r = await executeOneToolCall(call);
                groupResults.push({ toolCallId: r.toolCallId, content: r.content, call });
                if (
                  PROGRESS_TOOLS.has(call.function.name) &&
                  !r.content.toLowerCase().startsWith('error') &&
                  !r.content.includes('skipped')
                ) {
                  hadEditThisStep = true;
                  stepsWithoutEdit = 0;
                }
              }
              return groupResults;
            }),
          );
          for (const gr of batchResults) {
            parallelResults.push(...gr);
          }
        }
        // Push results in the original toolCalls order for deterministic model input.
        for (const call of sequentialCalls) {
          const match = parallelResults.find((r) => r.call.id === call.id);
          if (match) {
            toolResultMessages.push({ role: 'tool', content: match.content, tool_call_id: match.toolCallId });
          }
        }

        // Pathless tools run serially after all writes complete.
        for (const call of pathlessCalls) {
          if (this.stopRequested) break;
          const r = await executeOneToolCall(call);
          toolResultMessages.push({ role: 'tool', content: r.content, tool_call_id: r.toolCallId });
          if (
            PROGRESS_TOOLS.has(call.function.name) &&
            !r.content.toLowerCase().startsWith('error') &&
            !r.content.includes('skipped')
          ) {
            hadEditThisStep = true;
            stepsWithoutEdit = 0;
          }
          if (this.stopRequested) break;
        }

        if (this.stopRequested) {
          emitStatus(null);
          emitStreaming(false, '');
          await rollbackCurrentStep();
          break;
        }

        // ── Async verification (4.7) ──
        // After write/edit tools complete, fire verification in the background.
        // If it fails before the next model call, inject the error so the model
        // can fix it immediately. If it passes, stay silent (no wasted tokens).
        // This mirrors Claude Code's PostToolBatch hook pattern.
        // Only fires when the workspace has a recognizable project manifest
        // (same guard as the completion gate) so we don't run tsc in test dirs.
        //
        // PRODUCTION FIX: the gate must NOT block the loop. The old code
        // `await`ed runVerificationGate inline, and the gate runs tsc/cargo
        // with up to a 120s timeout per command — stalling the agent after
        // EVERY edit step on real projects. Fire it without awaiting; the
        // .then handler injects the result while the next model call is in
        // flight (zero added latency). Slow gates degrade gracefully; the
        // attempt_completion hard gate still catches failures at the end.
        if (hadEditThisStep && editedFilesThisRun.size > 0 && !isPlanMode) {
          const hasManifestForAsyncVerify = await this.workspaceHasProjectManifest(workspaceRoot);
          if (hasManifestForAsyncVerify && !pendingAsyncVerifyInFlight) {
            // Fire the gate in the background and inject the result when it
            // settles. We intentionally do NOT await: the gate runs tsc/cargo
            // with up to a 20s bound, and blocking here would stall the loop
            // after every edit step (the old code did exactly that with a
            // 120s timeout). At most one gate runs at a time: edit-heavy
            // steps with slow typechecks would otherwise stack concurrent
            // tsc/cargo processes. The attempt_completion hard gate is the
            // backstop for whatever this best-effort check misses.
            pendingAsyncVerifyInFlight = true;
            pendingAsyncVerification = runVerificationGate({
              workspaceRoot,
              paths: Array.from(editedFilesThisRun),
              timeoutSecs: 20,
            })
              .then((asyncGate) => {
                pendingAsyncVerifyInFlight = false;
                if (this.stopRequested || finalized) return;
                if (!asyncGate.passed) {
                  const failLines = asyncGate.results
                    .filter((r) => !r.passed)
                    .map((r) => `  ${r.command}: ${(r.stderr || r.stdout || '').slice(0, 400)}`)
                    .join('\n');
                  chatMessages.push({
                    role: 'system',
                    content: `[ASYNC VERIFY] Verification found errors after your edits:\n${failLines}\nFix these before proceeding.`,
                  });
                  verificationResults = asyncGate.results.map(
                    (r) => `${r.command}: ${r.passed ? 'PASSED' : 'FAILED'}`,
                  );
                } else {
                  verificationResults = asyncGate.results.map(
                    (r) => `${r.command}: PASSED`,
                  );
                }
              })
              .catch(() => {
                // Verification infrastructure error — never block the agent.
              })
              .finally(() => {
                pendingAsyncVerifyInFlight = false;
              });
          }
        }

        // ── L4: Auto-checkpoint on multi-file steps ──
        // When a step touches >2 files, create a checkpoint so we can roll
        // back the entire step if verification fails later. This prevents
        // partial multi-file edits from leaving the workspace in a broken state.
        // B4: register it in the rewind store (createRewindPoint) so the
        // snapshot is restorable — the old code discarded the stashRef, making
        // the checkpoint write-only.
        if (hadEditThisStep && editedFilesThisRun.size > 2 && !isPlanMode) {
          try {
            const { createRewindPoint } = await import('./rewindStore');
            await createRewindPoint(
              workspaceRoot,
              this.options.sessionId || 'default',
              chatMessages.length,
              `Auto-checkpoint (step ${step}, ${editedFilesThisRun.size} files)`,
            );
          } catch {
            // Checkpoint failure is non-fatal — the agent continues.
          }
        }

        // ── P-3: PostToolBatch hooks ──
                // Fires after ALL parallel tool calls resolve, before the next model
                // call. This is where verification, telemetry, and policy hooks run.
                if (toolResultMessages.length > 0) {
                  // ── AgentBrain: learn from tool results (memory, graph, hunk tracking) ──
                  brain.afterToolBatch(step, toolResultMessages.map((r) => ({
                    toolName: toolCalls.find((c) => c.id === r.tool_call_id)?.function.name || 'unknown',
                    args: this.safeParseArgs(toolCalls.find((c) => c.id === r.tool_call_id)?.function.arguments || '{}'),
                    result: r.content,
                    isError: r.content.toLowerCase().startsWith('error'),
                  }))).catch(() => {});

                  try {
            const batchDecision = await runPostToolBatchHooks({
              toolResults: toolResultMessages.map((r) => ({
                toolName: toolCalls.find((c) => c.id === r.tool_call_id)?.function.name || 'unknown',
                toolCallId: r.tool_call_id,
                result: r.content,
                isError: r.content.toLowerCase().startsWith('error'),
              })),
              sessionId: this.options.sessionId,
              step,
            });
            if (batchDecision.injectMessage) {
              chatMessages.push({ role: 'system', content: batchDecision.injectMessage });
            }
          } catch {
            // Hook infrastructure error — don't affect the agent loop.
          }
        }

        if (toolCalls.length > 0) {
          const allErrors =
            toolResultMessages.length === 0 ||
            toolResultMessages.every((r) => r.content.toLowerCase().startsWith('error'));
          if (allErrors) consecutiveNonUsefulTurns++;
        }
        if (consecutiveNonUsefulTurns >= 3) {
          const editsPart =
            successfulEdits > 0 ? `${successfulEdits} edit(s) were made before this. ` : '';
          const failMessage: AgentMessage = {
            id: `msg-${Date.now()}-nonuseful`,
            role: 'assistant',
            content: `Stopping after ${consecutiveNonUsefulTurns} consecutive turns where every tool call failed. ${editsPart}You can continue by sending another message.`,
            createdAt: new Date().toISOString(),
          };
          sendMessage(failMessage);
          await rollbackCurrentStep();
          break;
        }

        // Final snapshot for any tool skipped/stopped mid-batch. Completed cards
        // stay visible until the assistant message with toolResults is committed.
        emitLiveToolDelta();

        const resultMap = new Map(toolResultMessages.map((r) => [r.tool_call_id, r]));
        for (const call of toolCalls) {
          let primaryArg = '';
          let searchHash = '';
          try {
            const a = JSON.parse(call.function.arguments) as Record<string, unknown>;
            primaryArg = String(a.path || a.command || a.query || a.search || a.pattern || a.file_pattern || a.url || a.skill_id || a.symbol_id || a.symbol_ids || a.message || a.name || a.stashRef || a.items || a.agent || '');
            if (call.function.name === 'read_file' && typeof a.offset === 'number') {
              primaryArg += `:${a.offset}`;
            }
            searchHash = String(a.search || '').slice(0, 80);
          } catch {
            /* empty */
          }
          const resultMsg = resultMap.get(call.id);
          const wasError = resultMsg ? resultMsg.content.toLowerCase().startsWith('error') : false;
          loopHistory.push({ toolName: call.function.name, primaryArg, searchHash, wasError });
          recentToolCalls.push({ name: call.function.name, args: call.function.arguments });
        }

        // Auto-learn from tool failures: store lessons in memory so the agent
        // doesn't repeat the same mistakes in future sessions. Non-blocking.
        executor.autoLearnFromFailures(
          toolResultMessages.map((r) => {
            const call = toolCalls.find((c) => c.id === r.tool_call_id);
            return {
              toolName: call?.function.name || 'unknown',
              args: call ? this.safeParseArgs(call.function.arguments) : undefined,
              content: r.content,
            };
          }),
        ).catch(() => {});

        const loopCheck = isToolLoop(recentToolCalls);
        if (loopCheck.loop) {
          // Count how many times the loop detector has fired for this pattern.
          const loopKey = loopCheck.reason;
          const loopCount = (loopNudgesByKey.get(`loop:${loopKey}`) || 0) + 1;
          loopNudgesByKey.set(`loop:${loopKey}`, loopCount);
          if (loopCount >= 2) {
            // Second time seeing the same loop — stop the agent.
            const stopLoopMessage: AgentMessage = {
              id: `msg-${Date.now()}-loop-stop`,
              role: 'assistant',
              content: `Stopping — stuck in a tool loop (${loopCheck.reason}) after being warned. You can continue by sending another message.`,
              createdAt: new Date().toISOString(),
            };
            sendMessage(stopLoopMessage);
            await rollbackCurrentStep();
            break;
          }
          chatMessages.push({
            role: 'system',
            content: `[SYSTEM: You appear to be stuck in a tool loop (${loopCheck.reason}). STOP repeating the same pattern. Choose a different file, tool, or approach. If the task is done, call attempt_completion. This is your ONLY warning — repeating again will stop the agent.]`,
          });
        }

        if (step > 1) {
          const stuck = computeStuckScore(loopHistory);
          const consecutiveErrors = stuck.signals.consecutiveErrors;

          if (stuck.loopKey) {
            const nudgeCount = (loopNudgesByKey.get(stuck.loopKey) || 0) + 1;
            loopNudgesByKey.set(stuck.loopKey, nudgeCount);
            if (nudgeCount === 1) {
              const reason = `You have called the same tool on the same target repeatedly (${stuck.loopKey.split('::').join(' on ')}).`;
              chatMessages.push({
                role: 'system',
                content: `SYSTEM: ${reason} You are stuck in a loop. DO NOT call this tool again with the same arguments. Either call attempt_completion or choose a genuinely different next step.`,
              });
            } else {
              const editsPart =
                successfulEdits > 0 ? `${successfulEdits} edit(s) were made before this. ` : '';
              const stopMessage: AgentMessage = {
                id: `msg-${Date.now()}-loop`,
                role: 'assistant',
                content: `Stopping — repeated the same action (${stuck.loopKey.split('::').join(' on ')}) after being told to stop. ${editsPart}You can continue by sending another message.`,
                createdAt: new Date().toISOString(),
              };
              sendMessage(stopMessage);
              await rollbackCurrentStep();
              break;
            }
          } else if (consecutiveErrors >= 3) {
            /* nudged via recovery prompt below */
          }

          if (stuck.isStuck && step - stuckLastRecoveryStep >= STUCK_RECOVERY_COOLDOWN_STEPS) {
                      stuckLastRecoveryStep = step;
                      // ── AgentBrain: structured stuck recovery instead of dumb prompt ──
                      const recentErrors = lastToolResults.filter((r) => /error/i.test(r)).slice(-5);
                      const recovery = brain.getStuckRecovery(
                        stepsWithoutEdit,
                        recentErrors,
                        Array.from(editedFilesThisRun),
                      );
                      chatMessages.push({ role: 'system', content: `SYSTEM: ${recovery}` });
                      // GAP #7: Enforce recovery — restrict to read-only tools for 3 steps
                      // so the agent MUST diagnose before writing again.
                      recoveryModeUntilStep = step + 3;
                      chatMessages.push({
                        role: 'system',
                        content: `[SYSTEM: RECOVERY MODE ACTIVE — write tools are disabled for the next 3 steps. You MUST use read-only tools (read_file, grep, search_code, list_directory) to diagnose the problem before attempting any edits. After 3 steps, write tools will be re-enabled.]`,
                      });
                    }

          const last6Results = toolResultMessages.slice(-6);
          if (
            !saturationOverrideUsed &&
            successfulEdits === 0 &&
            last6Results.length >= 6
          ) {
            const blockedCount = last6Results.filter(
              (r) =>
                r.content.startsWith('Skipped:') ||
                r.content.startsWith('Error: You must read_file'),
            ).length;
            if (blockedCount >= 4) {
              saturationOverrideUsed = true;
              recentReads.clear();
              chatMessages.push({
                role: 'system',
                content: `[SYSTEM: STOP calling read_file. The file content is already in your context above. Call edit_file NOW with one specific change.]`,
              });
            }
          }
        }

        const toolResultItems: ToolResultItem[] = toolResultMessages
          .filter((r) => {
            const call = toolCalls.find((c) => c.id === r.tool_call_id);
            return call?.function.name !== 'attempt_completion';
          })
          .map((r) => {
            const call = toolCalls.find((c) => c.id === r.tool_call_id);
            const pendingEdit = call ? pendingEditByToolCallId.get(call.id) : undefined;
            return {
              toolName: call?.function.name || 'unknown',
              content: r.content,
              toolCallId: r.tool_call_id,
              args: pendingEdit
                ? {
                    ...(call ? this.safeParseArgs(call.function.arguments) : {}),
                    __editKind: pendingEdit.kind,
                    __diffAdded: pendingEdit.addedLines,
                    __diffRemoved: pendingEdit.removedLines,
                    __pendingEditId: pendingEdit.id,
                    __reviewCount: pendingEdit.editCount,
                  }
                : call
                  ? this.safeParseArgs(call.function.arguments)
                  : undefined,
            };
          });

        // Group repeated edit_file results for the same path into a single card
        // with a review count, matching the UI expectation.
        const groupedToolResultItems = toolResultItems.reduce<typeof toolResultItems>((acc, item) => {
          const path = typeof item.args?.path === 'string' ? item.args.path : '';
          if (item.toolName !== 'edit_file' || !path) {
            acc.push(item);
            return acc;
          }
          const existing = acc.find((candidate) => candidate.toolName === 'edit_file' && candidate.args?.path === path);
          if (!existing) {
            acc.push({
              ...item,
              args: {
                ...(item.args || {}),
                __displayAction: 'Edited',
                __reviewCount: typeof item.args?.__reviewCount === 'number' ? item.args.__reviewCount : 1,
              },
            });
            return acc;
          }
          const existingCount = typeof existing.args?.__reviewCount === 'number' ? existing.args.__reviewCount : 1;
          const incomingCount = typeof item.args?.__reviewCount === 'number' ? item.args.__reviewCount : 1;
          existing.content = item.content;
          existing.args = {
            ...(item.args || {}),
            __displayAction: 'Edited',
            __reviewCount: Math.max(existingCount, incomingCount),
          };
          return acc;
        }, []);

        const assistantContent = completionSummary || this.cleanAssistantContent(result.content, toolCalls.length > 0);

        const uniqueNewEdits = Array.from(new Map(newEdits.map((edit) => [edit.id, edit])).values());
        allEditsThisRun.push(...uniqueNewEdits);

        // Codex-style: do NOT attach editSummary/fileSnapshots on intermediate
        // steps — a single "Created/Edited N files" card is emitted once at
        // the end of the run. Plan writes still surface via PlanMarkdownCard
        // from toolResults (write_file to .openllm/plans/*).
        const assistantMessage: AgentMessage = {
          id: `msg-${Date.now()}-step${step}`,
          role: 'assistant',
          content: assistantContent || '',
          toolResults: groupedToolResultItems.length > 0 ? groupedToolResultItems : undefined,
          createdAt: new Date().toISOString(),
        };

        // Close the streaming UI BEFORE delivering any text-only assistant
        // message. The panel drops assistant text while isStreamingRef is true
        // (treats it as the live bubble). Tool-result messages persist anyway
        // because they carry toolResults. Text-only / completion / empty-path
        // replies vanished if we delivered first.
        if (completionSignaled || !groupedToolResultItems.length) {
          emitStreaming(false, '');
        }
        sendMessage(assistantMessage);

        // D: persist a mid-run snapshot periodically so a crash/close doesn't
        // lose the todo list and step count. Cheap (a small JSON file write);
        // the runner restores todos on a fresh run after a crash.
        if (step % 10 === 0) {
          brain
            .saveSessionSnapshot(step, chatMessages, currentPhase, executor.getTodos())
            .catch(() => {});
        }

        // Surface this step's edits for turn log / Review (files already on disk).
        // Prefer uniqueNewEdits; fall back to executor history when available.
        try {
          const fromExecutor =
            typeof executor.getAllEdits === 'function'
              ? executor.getAllEdits().filter((e) => e.status === 'accepted' || e.status === 'pending')
              : [];
          callbacks.onEditsUpdate?.(fromExecutor.length > 0 ? fromExecutor : uniqueNewEdits);
        } catch {
          if (uniqueNewEdits.length > 0) callbacks.onEditsUpdate?.(uniqueNewEdits);
        }

        emitStreaming(false, '');

        if (toolCalls.length === 0 && result.content) {
          const hasCodeBlock = /```[a-z0-9_-]*\n[\s\S]*?\n```/.test(result.content);
          const hasToolRef = /\b(read_file|write_file|edit_file|list_directory|search_code|run_command|create_directory|delete_path|rename_path)\b/.test(
            result.content,
          );
          const hasCodingKeywords = /\b(build|create|write|implement|fix|refactor|update|edit|add|generate)\b/i.test(
            chatMessages.find((m) => m.role === 'user')?.content || '',
          );
          // Work already happened this run (files read / tools executed)? Then a
          // text-only turn is a conclusion, not a lazy stall — terminate instead
          // of re-prompting with ACTION_HINT and burning filler turns (Steps 5-7).
          const workWasDone = loopHistory.length > 0 || filesRead.size > 0 || successfulEdits > 0;

          // P1 TodoGate: open todos + text-only end → nudge instead of finishing.
          if (workWasDone || executor.getTodos().length > 0) {
            const gate = evaluateTodoGate({
              policy: reminderPolicy,
              state: reminderState,
              textOnly: true,
              todos: executor.getTodos(),
              workWasDone,
              completionSignaled,
            });
            if (gate.fire) {
              chatMessages.push(
                { role: 'assistant', content: result.content },
                { role: 'system', content: systemReminderMessage(gate.reminder) },
              );
              executor.endStep();
              continue;
            }
          }

          if (step === 1 && !hasCodeBlock && !hasToolRef && !hasCodingKeywords) {
            await rollbackCurrentStep();
            break;
          }
          if (workWasDone) {
            await rollbackCurrentStep();
            break;
          }

          if (textOnlyRetries < MAX_TEXT_RETRIES) {
            textOnlyRetries++;
            chatMessages.push(
              { role: 'assistant', content: result.content },
              { role: 'system', content: ACTION_HINT_PROMPT },
            );
            executor.endStep();
            continue;
          }

          // Exhausted prose-only turns with no tool calls and no edits.
          // Historically this broke silently — the UI showed a run that
          // "did nothing" with no explanation. Make the stop visible.
          sendMessage({
            id: `msg-${Date.now()}-textonly-stop`,
            role: 'assistant',
            content: `Stopped after ${MAX_TEXT_RETRIES} replies with no tool actions — I described work but did not perform it. Send another message to retry with explicit tool use.`,
            createdAt: new Date().toISOString(),
          });
          await rollbackCurrentStep();
          break;
        } else if (toolCalls.length > 0) {
          textOnlyRetries = 0;
          consecutiveNonUsefulTurns = 0;

          // Track consecutive steps with tool calls but zero reasoning/content.
          // Degenerate models emit contentLen:0 alongside tool calls across many turns.
          const hasZeroContent = !result.content || result.content.trim().length === 0;
          if (hasZeroContent) {
            consecutiveZeroContentSteps++;
            if (consecutiveZeroContentSteps >= MAX_ZERO_CONTENT_STEPS && successfulEdits === 0) {
              const zeroContentMessage: AgentMessage = {
                id: `msg-${Date.now()}-zerocontent`,
                role: 'assistant',
                content: `Stopping after ${consecutiveZeroContentSteps} consecutive steps where the model returned empty reasoning/content with tool calls without making edits. This indicates the model is struggling with autonomous execution. Try a larger model.`,
                createdAt: new Date().toISOString(),
              };
              emitStreaming(false, '');
              sendMessage(zeroContentMessage);
              await rollbackCurrentStep();
              break;
            }
          } else {
            consecutiveZeroContentSteps = 0;
          }
        }

        if (verificationHardStop) {
          executor.endStep();
          break;
        }

        // Prose loop detection on every assistant turn (with or without tool
        // calls): normalize the text and count near-duplicates in the recent
        // window. Two strikes nudge, three stop the run with a visible reason.
        if (result.content && result.content.trim().length > 20) {
          const proseKey = result.content
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80);
          const dupCount = recentProseKeys.filter((k) => k === proseKey).length;
          recentProseKeys.push(proseKey);
          if (recentProseKeys.length > 6) recentProseKeys.shift();
          if (dupCount >= 1) {
            proseRepeatStrikes++;
            if (proseRepeatStrikes >= 3) {
              const proseStopMessage: AgentMessage = {
                id: `msg-${Date.now()}-prose-loop`,
                role: 'assistant',
                content: 'Stopping — the same response text repeated several times without progress. This usually means the model is stuck. Try a different model or rephrase the task.',
                createdAt: new Date().toISOString(),
              };
              sendMessage(proseStopMessage);
              await rollbackCurrentStep();
              break;
            }
            chatMessages.push({
              role: 'system',
              content: '[SYSTEM: You are repeating the same sentences without making progress. Do NOT restate what you are doing — call a tool or finish.]',
            });
          } else if (proseRepeatStrikes > 0) {
            proseRepeatStrikes = Math.max(0, proseRepeatStrikes - 1);
          }
        }

        if (completionSignaled) {
          executor.endStep();
          break;
        }

        if (toolCalls.length === 0 && !result.content) {
          // Bug fix: previously this silently broke the loop with no retry.
          // Now retry up to MAX_TEXT_RETRIES with a recovery prompt before
          // giving up, so transient timeouts/stalls don't silently kill the
          // agent.
          if (emptyResponseRetries < MAX_EMPTY_RESPONSE_RETRIES) {
            emptyResponseRetries++;
            chatMessages.push({
              role: 'system',
              content:
                '[SYSTEM: Your previous response was empty — no content and no tool calls. ' +
                'This usually means the request timed out or stalled. ' +
                'Output a single tool call or call attempt_completion. Do not explain.]',
            });
            executor.endStep();
            continue;
          }
          // Exhausted retries — fall through to the original break logic
          // but emit a visible message so the user knows it wasn't silent.
          const emptyMessage: AgentMessage = {
            id: `msg-${Date.now()}-empty`,
            role: 'assistant',
            content:
              successfulEdits > 0
                ? `Task may be incomplete — the model returned empty responses after ${emptyResponseRetries} retries. ${successfulEdits} edit(s) were made before this happened. You can continue by sending another message.`
                : `The model returned empty responses after ${emptyResponseRetries} retries. You can continue by sending another message.`,
            createdAt: new Date().toISOString(),
          };
          emitStreaming(false, '');
          sendMessage(emptyMessage);
          if (successfulEdits > 0) {
            // The run is ending because the model stopped responding — do not
            // announce success on the model's behalf.
            const autoSummary = `Run ended early: the model returned empty responses after ${emptyResponseRetries} retries. ${successfulEdits} edit(s) were applied before this. Send another message to continue.`;
            const doneMessage: AgentMessage = {
              id: `msg-${Date.now()}-autocomplete`,
              role: 'assistant',
              content: autoSummary,
              createdAt: new Date().toISOString(),
            };
            sendMessage(doneMessage);
          }
          executor.endStep();
          break;
        }
        // Reset empty response retries when we get a valid response
        emptyResponseRetries = 0;

        const usedNativeToolCalls = result.tool_calls.length > 0;
        const feedbackMessages = usedNativeToolCalls
          ? toolResultMessages
          : toolResultMessages.map((r) => {
              const matchingCall = toolCalls.find((c) => c.id === r.tool_call_id);
              const toolLabel = matchingCall?.function.name || 'tool';
              return {
                role: 'user' as const,
                content: `[Result of ${toolLabel}]: ${r.content}`,
              };
            });

        const editRecoveryMessages = toolResultMessages.flatMap((r) => {
          if (!r.content.startsWith('Error: Search string not found')) return [];
          const matchingCall = toolCalls.find((c) => c.id === r.tool_call_id);
          if (matchingCall?.function.name !== 'edit_file') return [];
          let path = 'the file';
          try {
            const args = JSON.parse(matchingCall.function.arguments || '{}') as Record<string, unknown>;
            path = String(args.path || path);
          } catch {
            // Keep generic path.
          }
          return [{
            role: 'system' as const,
            content: `Recovery instruction: the failed edit result already contains the current contents of "${path}". Do not call read_file for "${path}" again. Copy the exact block from the tool result and call edit_file once with a smaller search/replace. If you cannot identify the exact block, call attempt_completion with what is already done.`,
          }];
        });

        const toolFailureRecoveryMessages = toolResultMessages.flatMap((r) => {
          if (!r.content.toLowerCase().startsWith('error')) return [];
          const matchingCall = toolCalls.find((c) => c.id === r.tool_call_id);
          if (!matchingCall) return [];
          // edit_file search failures already get a specialized recovery message above.
          if (
            matchingCall.function.name === 'edit_file' &&
            r.content.startsWith('Error: Search string not found')
          ) {
            return [];
          }
          return [{
            role: 'system' as const,
            content: buildToolFailureRecoveryPrompt(matchingCall.function.name, r.content),
          }];
        });

        const cleanedAssistantContent = usedNativeToolCalls
          ? result.content
          : this.stripFencedCodeBlocks(result.content || '') || '';

        chatMessages.push(
          {
            role: 'assistant',
            content: cleanedAssistantContent,
            tool_calls: usedNativeToolCalls ? toolCalls : undefined,
          },
          ...feedbackMessages,
          ...editRecoveryMessages,
          ...toolFailureRecoveryMessages,
        );

        const lintMatch = feedbackMessages
          .map((r) => /\bLint:\s*(\d+)\s+error\(s\)/.exec(r.content))
          .find((m) => m !== null);
        if (lintMatch && parseInt(lintMatch[1], 10) > 0) {
          chatMessages.push({
            role: 'system' as const,
            content: '[SYSTEM: LSP diagnostics reported errors in recent edits. Fix the reported errors before calling run_tests or attempt_completion.]',
          });
        }

        const calledTools = toolCalls.map((c) => c.function.name);
        const hasOnlyNeutralTools =
          calledTools.length > 0 && calledTools.every((name) => READ_ONLY_TOOLS.has(name));

        // Check if todowrite was called with identical items
        const currentTodosStr = executor.getTodos().join('\n');
        const isDuplicateTodoWrite =
          calledTools.includes('todowrite') &&
          currentTodosStr.length > 0 &&
          currentTodosStr === lastTodoItemsSnapshot;
        if (calledTools.includes('todowrite')) {
          lastTodoItemsSnapshot = currentTodosStr;
        }

        // P1 TodoNudge: multi-step work without todowrite → soft reminder.
        if (toolCalls.length > 0 && !completionSignaled) {
          const nudge = evaluateTodoNudge({
            policy: reminderPolicy,
            state: reminderState,
            step,
            hadToolCalls: true,
            calledTodoWrite: calledTools.includes('todowrite'),
            todos: executor.getTodos(),
          });
          if (nudge.fire) {
            chatMessages.push({
              role: 'system',
              content: systemReminderMessage(nudge.reminder),
            });
          }
        }

        if (hadEditThisStep) {
          stepsWithoutEdit = 0;
          consecutiveReadOnlySteps = 0;
        } else if (hasOnlyNeutralTools || isDuplicateTodoWrite) {
          // Read-only or redundant todo step: count towards exploration stagnation limit
          consecutiveReadOnlySteps++;
        } else {
          stepsWithoutEdit++;
          consecutiveReadOnlySteps = 0;
        }
        executor.endStep();
      }
    } catch (err) {
          // Capture structured crash report for diagnostics.
          crashHandler.capture(
            err instanceof Error ? err : new Error(String(err)),
            { step, modelName, workspaceRoot, sessionId: this.options.sessionId },
          );
          emitStatus(null);
          emitStreaming(false, '');
          // Stop/abort is not an error bubble — the UI already cleared.
      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && (/aborted|aborterror/i.test(err.name) || /aborted|aborterror/i.test(err.message)));
      if (isAbort) this.stopRequested = true;
      if (!this.stopRequested && !isAbort) {
        const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
        const rawText = err instanceof Error
          ? `${err.message}${cause ? ` (cause: ${cause})` : ''}`
          : typeof err === 'string'
          ? err
          : `Failed to get response: ${JSON.stringify(err)}`;
        // UX-01: classify gen failures so the bubble + Retry UI can show a
        // actionable hint (API key vs model vs network) instead of a raw dump.
        const classified = classifyGenerationError(rawText);
        const errorMessage: AgentMessage = {
          id: `msg-${Date.now()}-err`,
          role: 'assistant',
          content: `Error: ${classified}`,
          createdAt: new Date().toISOString(),
        };
        sendMessage(errorMessage);
      }
      await rollbackCurrentStep();
    } finally {
      emitStatus(null);
      emitStreaming(false, '');
      callbacks.onStep?.(0);
      callbacks.onToolDelta?.([]);
      await finalizeRun();
    }

    // Post-loop: ONE Codex-style file card at the end of the response.
    // Plan documents are excluded — they render as PlanMarkdownCard only.
    if (allEditsThisRun.length > 0) {
      const codeEdits = allEditsThisRun.filter((e) => !isPlanMarkdownPath(e.path));

      // One snapshot per path, earliest original wins (full undo for the turn).
      const byPath = new Map<string, { path: string; original: string; proposed?: string; added: number; removed: number }>();
      for (const e of codeEdits) {
        const key = e.path.replace(/\\/g, '/').toLowerCase();
        const prev = byPath.get(key);
        if (!prev) {
          byPath.set(key, {
            path: e.path,
            original: e.original ?? '',
            proposed: e.proposed,
            added: e.addedLines || 0,
            removed: e.removedLines || 0,
          });
        } else {
          byPath.set(key, {
            ...prev,
            proposed: e.proposed ?? prev.proposed,
            added: (prev.added || 0) + (e.addedLines || 0),
            removed: (prev.removed || 0) + (e.removedLines || 0),
          });
        }
      }
      const fileSnapshots = Array.from(byPath.values()).map((e) => {
        const src = codeEdits.find(
          (x) => x.path.replace(/\\/g, '/').toLowerCase() === e.path.replace(/\\/g, '/').toLowerCase(),
        );
        const kind: 'create' | 'edit' =
          src?.kind === 'create' || !e.original ? 'create' : 'edit';
        return { ...e, kind };
      });
      const editSummary = fileSnapshots.map((e) => ({
        path: e.path,
        added: e.added,
        removed: e.removed,
        kind: e.kind,
      }));

      // Human summary for code edits only (plan-only runs skip the file card).
      const byPathFinal = new Map<string, { path: string; kind: string; added: number; removed: number }>();
      for (const e of codeEdits) {
        const key = e.path.replace(/\\/g, '/');
        const prev = byPathFinal.get(key);
        const kind = e.kind === 'create' || !e.original ? 'Created' : 'Edited';
        if (!prev) {
          byPathFinal.set(key, {
            path: e.path,
            kind,
            added: e.addedLines || 0,
            removed: e.removedLines || 0,
          });
        } else {
          byPathFinal.set(key, {
            ...prev,
            kind: prev.kind === 'Created' || kind === 'Created' ? 'Created' : 'Edited',
            added: prev.added + (e.addedLines || 0),
            removed: prev.removed + (e.removedLines || 0),
          });
        }
      }
      const lines = Array.from(byPathFinal.values()).map((f) => {
        const name = f.path.split(/[\\/]/).pop() || f.path;
        return `${f.kind} \`${name}\` (+${f.added} -${f.removed})`;
      });
      const autoSummary =
        completionSummary?.trim() ||
        (lines.length === 1
          ? `${lines[0]}.`
          : lines.length > 1
            ? `Done. ${lines.join('; ')}.`
            : '');

      // Always emit a single end-of-run file card for non-plan edits (Codex style).
      // Plan-only runs rely on PlanMarkdownCard from toolResults — no file card.
      if (editSummary.length > 0) {
        const summaryMessage: AgentMessage = {
          id: `msg-${Date.now()}-editsummary`,
          role: 'assistant',
          content:
            !completionSignaled && !completionSummary?.trim()
              ? autoSummary
              : completionSummary?.trim() && autoSummary && !autoSummary.startsWith(completionSummary.trim())
                ? autoSummary
                : '',
          editSummary,
          fileSnapshots,
          createdAt: new Date().toISOString(),
        };
        if (summaryMessage.content || summaryMessage.editSummary?.length) {
          sendMessage(summaryMessage);
        }
        if (!completionSummary?.trim() && autoSummary) {
          completionSummary = autoSummary;
        }
      }
    }

    logFlow('run', 'AgentRunner.run() finished', {
      completed: completionSignaled && !verificationHardStop,
      steps: step,
      stopped: this.stopRequested,
      edits: allEditsThisRun.length,
    });
    return {
      // Edits alone are not completion: a run that hit max-steps or was
      // stopped mid-task must report completed:false even though files were
      // modified, so callers (evals, CI, subagent parents) cannot mistake
      // partial work for a finished task.
      completed: completionSignaled && !verificationHardStop,
      stopReason: verificationHardStop
        ? 'verification-failed'
        : completionSignaled
          ? undefined
          : this.stopRequested
            ? 'stopped'
            : abortSignal?.aborted
              ? 'aborted'
              : step >= maxSteps
                ? 'max-steps'
                : 'error',
      runId,
      summary: completionSummary || undefined,
      steps: step,
      // Edits are auto-applied (status accepted). Return this run's edits for
      // Review/Undo — not a pending Accept queue. Fall back to executor pending
      // only when the run recorded nothing (edge path).
      pendingEdits:
        allEditsThisRun.length > 0
          ? Array.from(new Map(allEditsThisRun.map((e) => [e.id, e])).values())
          : executor.getPendingEdits(),
    };
    } catch (error) {
      // Even executor construction failures need the same brain/recovery
      // teardown when a cached brain is available. Creating it here is
      // best-effort; if the brain itself cannot be created, cache invalidation
      // below is still safe.
      if (!hasBrain) {
        try {
          brain = getAgentBrain(workspaceRoot, modelName, this.options.sessionId);
          hasBrain = true;
        } catch {
          // Leave hasBrain false so finalizeRun invalidates the cache path.
        }
      }
      try {
        callbacks.onStatus?.(null);
        callbacks.onStreaming?.(false, '');
        callbacks.onStep?.(0);
        callbacks.onToolDelta?.([]);
      } catch {
        // UI cleanup must not prevent recovery and lease teardown.
      }
      await finalizeRun();
      throw error;
    } finally {
      await finalizeRun();
    }
  }

  /**
   * Mark the next incomplete plan step done when a progress tool matches it.
   * Matching is heuristic: the tool path/command must share meaningful tokens
   * with the step description, or attempt_completion marks all remaining steps.
   */
  private advancePlanForTool(toolName: string, args: Record<string, unknown>): void {
    if (!this.currentPlan || this.currentPlan.steps.every((s) => s.done)) return;

    const nextStep = this.currentPlan.steps.find((s) => !s.done);
    if (!nextStep) return;

    const PROGRESS_TOOLS = new Set([
      'run_command',
      'start_process',
      'kill_process',
      'monitor',
      'run_tests',
      'delete_path',
      'rename_path',
      'create_directory',
      'batch_patch',
      'apply_patch',
      'write_file',
      'edit_file',
      'attempt_completion',
    ]);
    if (!PROGRESS_TOOLS.has(toolName)) return;

    const path = String(args.path || args.file || '');
    const command = String(args.command || '');
    const descLower = nextStep.description.toLowerCase();
    let matched = false;

    if (toolName === 'attempt_completion') {
      // Only auto-complete remaining plan steps during implementation runs.
      // Plan-mode attempt_completion means "plan drafted", not "work finished".
      if (this.options.agentMode !== 'plan') {
        this.currentPlan.steps.forEach((s) => {
          if (!s.done) s.done = true;
        });
        this.currentPlan = { ...this.currentPlan, status: 'completed' };
      }
      matched = true;
    } else if (path) {
      const pathLower = path.toLowerCase();
      const fileName = pathLower.split(/[\\/]/).pop() || pathLower;
      const descWords = descLower.split(/\W+/).filter((w) => w.length > 3);
      if (descWords.some((w) => fileName.includes(w) || pathLower.includes(w))) {
        matched = true;
      }
    }

    if (!matched && toolName === 'run_tests') {
      if (descLower.includes('test') || descLower.includes('verify')) matched = true;
    }

    if (!matched && (toolName === 'run_command' || toolName === 'start_process')) {
      const cmdLower = command.toLowerCase();
      const keywords = ['test', 'build', 'lint', 'compile', 'check', 'verify', 'install'];
      if (keywords.some((k) => cmdLower.includes(k) && descLower.includes(k))) matched = true;
    }

    if (!matched) {
      const actionVerbs = ['create', 'write', 'add', 'implement', 'update', 'edit', 'fix', 'refactor', 'build'];
      if (
        ['write_file', 'edit_file', 'apply_patch', 'batch_patch', 'create_directory'].includes(toolName) &&
        actionVerbs.some((v) => descLower.includes(v))
      ) {
        matched = true;
      }
    }

    if (matched && toolName !== 'attempt_completion') {
      nextStep.done = true;
      if (this.currentPlan.steps.every((s) => s.done)) {
        this.currentPlan = { ...this.currentPlan, status: 'completed' };
      }
    }

    if (matched) {
      this.options.callbacks.onPlanChange?.(this.currentPlan);
    }
  }

  private detectProvider(modelId: string | null | undefined): string {
    return detectAgentProvider(modelId, this.options.provider);
  }

  /**
   * Check if the workspace has a recognizable project manifest so the
   * verification gate only fires in real projects (not empty/test dirs).
   */
  private async workspaceHasProjectManifest(workspaceRoot: string): Promise<boolean> {
    const manifests = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'setup.py', 'Makefile'];

    // The desktop WebView cannot rely on Node's fs module. Probe through the
    // workspace-scoped Tauri read command first so the completion gate reflects
    // the same filesystem and sandbox as the agent tools.
    for (const manifest of manifests) {
      try {
        await readWorkspaceFile(manifest, workspaceRoot);
        return true;
      } catch {
        // Try the next known manifest.
      }
    }

    try {
      const { existsSync } = await import('fs');
      const { join } = await import('path');
      return manifests.some((m) => existsSync(join(workspaceRoot, m)));
    } catch {
      return false;
    }
  }

  private selectApiKey(modelName: string | null | undefined): string | undefined {
    const prov = this.detectProvider(modelName);
    if (prov === 'openai') return this.options.apiKeys.openai;
    if (prov === 'claude') return this.options.apiKeys.claude;
    // 9router local proxy: the user's own key rides in the openrouter slot
    // (Settings → OpenRouter API key doubles as the 9router Bearer token).
    // NINEROUTER_API_KEY is only the build-time fallback for keyless setups;
    // the Rust side falls back to "ninerouter-local" when nothing is supplied.
    if (this.options.provider === 'ninerouter') return this.options.apiKeys.openrouter ?? NINEROUTER_API_KEY;
    if (prov === 'ninerouter') return this.options.apiKeys.openrouter ?? NINEROUTER_API_KEY;
    if (prov === 'openrouter') return this.options.apiKeys.openrouter;
    return undefined;
  }

  private safeParseArgs(raw: string): Record<string, unknown> {
    try {
      return JSON.parse(raw);
    } catch {
      const fallback: Record<string, unknown> = {};
      const keyRegex = (k: string) =>
        new RegExp(`"${k}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`);
      for (const k of ['path', 'file', 'command', 'query']) {
        const m = raw.match(keyRegex(k));
        if (m) fallback[k] = m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
      return fallback;
    }
  }

  private stripFencedCodeBlocks(content: string): string {
    return content
      .replace(/```[\w-]*\n[\s\S]*?\n```/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private cleanAssistantContent(rawContent: string, hasToolCalls: boolean): string {
    let cleaned = rawContent || '';
    if (hasToolCalls) {
      cleaned = cleaned
        .replace(/```(?:tool_call|json)\n[\s\S]*?\n```/g, '')
        .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
        .replace(/<function=\w+>[\s\S]*?<\/function>/g, '')
        .replace(/<\/(?:tool_call|function)>/g, '')
        .replace(/\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"arguments"\s*:\s*\{[\s\S]*?\}\s*\}/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    return cleaned;
  }

  private lastResortExtract(content: string): ToolCallResult[] {
    const trimmed = content.trim();
    const nameMatch = trimmed.match(/^\{\s*"(?:name|tool)"\s*:\s*"(\w+)"/);
    if (!nameMatch) return [];
    const toolName = nameMatch[1];
    const fallbackArgs: Record<string, unknown> = {};
    const pathMatch = trimmed.match(/"path"\s*:\s*"([^"]+)"/);
    if (pathMatch) fallbackArgs.path = pathMatch[1];
    const contentStart = trimmed.indexOf('"content"');
    if (contentStart !== -1) {
      const afterKey = trimmed.slice(contentStart);
      const valStart = afterKey.indexOf(': "');
      if (valStart !== -1) {
        let raw = afterKey.slice(valStart + 3);
        raw = raw.replace(/"\s*\}\s*\}\s*$/, '');
        fallbackArgs.content = raw
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
        fallbackArgs.__truncated = true;
      }
    }
    const searchMatch = trimmed.match(/"search"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (searchMatch)
      fallbackArgs.search = searchMatch[1]
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    const replaceMatch = trimmed.match(/"replace"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (replaceMatch)
      fallbackArgs.replace = replaceMatch[1]
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    const cmdMatch = trimmed.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (cmdMatch)
      fallbackArgs.command = cmdMatch[1]
        .replace(/\\n/g, '\n')
        .replace(/\\"/g, '"');

    if (Object.keys(fallbackArgs).length === 0) return [];
    if (toolName === 'write_file') {
      fallbackArgs.__recoveredWrite = true;
    }
    return [
      {
        id: `fallback-tool-${Date.now()}`,
        type: 'function',
        function: { name: toolName, arguments: JSON.stringify(fallbackArgs) },
      },
    ];
  }
}

export default AgentRunner;