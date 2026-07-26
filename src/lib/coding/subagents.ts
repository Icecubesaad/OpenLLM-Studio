import { codingAgentChat } from './tauri';
import { CODING_TOOLS } from './tools';
import { ToolExecutor } from './toolExecutor';
import { getAgent, SUBAGENT_RESTRICTED_TOOLS, MAX_SUBAGENT_DEPTH, getMaxSubagentsPerSession } from './agents';
import type { AgentDefinition } from './agents';
import { applyOutputLimit, COMPLETION_PATTERNS } from './agentConstants';
import { getSubagentContextBudget, getOutputCapForModel } from './modelTiers';
import { runVerificationGate } from './verification';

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

// ─── Background subagent registry ───
// Tracks subagents dispatched with background:true so the parent can poll
// their status via check_subagent / list_subagents tools.

const backgroundSubagents = new Map<string, BackgroundSubagentHandle>();
const sessionSubagentCounts = new Map<string, number>();

/** Generate a unique subagent ID. */
function generateSubagentId(): string {
  return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Increment the subagent count for a session, enforcing the cap. */
function incrementSessionCount(sessionId: string): boolean {
  const current = sessionSubagentCounts.get(sessionId) ?? 0;
  if (current >= getMaxSubagentsPerSession()) return false;
  sessionSubagentCounts.set(sessionId, current + 1);
  return true;
}

/** Check if the session has reached its subagent cap. */
export function isSessionAtCapacity(sessionId: string = 'default'): boolean {
  return (sessionSubagentCounts.get(sessionId) ?? 0) >= getMaxSubagentsPerSession();
}

/** Get the current subagent count for a session. */
export function getSessionSubagentCount(sessionId: string = 'default'): number {
  return sessionSubagentCounts.get(sessionId) ?? 0;
}

/** Register a background subagent handle. */
export function registerBackgroundSubagent(handle: BackgroundSubagentHandle): void {
  backgroundSubagents.set(handle.subagentId, handle);
}

/** Get a background subagent handle by ID. */
export function getBackgroundSubagent(subagentId: string): BackgroundSubagentHandle | undefined {
  return backgroundSubagents.get(subagentId);
}

/** List all background subagents, optionally filtered by session. */
export function listBackgroundSubagents(): BackgroundSubagentHandle[] {
  return Array.from(backgroundSubagents.values());
}

/** Update a background subagent's status/result. */
export function updateBackgroundSubagent(subagentId: string, status: BackgroundSubagentHandle['status'], result?: SubagentResult): void {
  const handle = backgroundSubagents.get(subagentId);
  if (handle) {
    handle.status = status;
    if (result) handle.result = result;
  }
}

/**
 * Production fix: Clean up completed/failed background subagents that have
 * been sitting in the map for longer than `maxAgeMs`. Prevents unbounded
 * memory growth in long-running sessions with many subagent spawns.
 * Call periodically (e.g. after each agent step or on session switch).
 */
export function cleanupBackgroundSubagents(maxAgeMs: number = 5 * 60 * 1000): number {
  const now = Date.now();
  let removed = 0;
  for (const [id, handle] of backgroundSubagents) {
    if (handle.status !== 'running' && now - handle.startedAt > maxAgeMs) {
      backgroundSubagents.delete(id);
      removed++;
    }
  }
  // Also clean up session counts for sessions with no active subagents.
  for (const [sessionId, count] of sessionSubagentCounts) {
    if (count <= 0) {
      sessionSubagentCounts.delete(sessionId);
    }
  }
  return removed;
}

// ─── Live activity registry (UI progress) ───
// A lightweight pub/sub that emits subagent lifecycle events so the UI can
// render live progress (Claude Code / Codex style). Node-safe: uses a plain
// EventTarget polyfill when window is unavailable (tests / Node).

/** A single subagent's live activity state, mirrored to the UI. */
export interface SubagentActivity {
  id: string;
  agentName: string;
  description: string;
  status: 'starting' | 'running' | 'completed' | 'failed';
  step: number;
  maxSteps: number;
  /** Human-readable label of the tool currently executing, if any. */
  currentTool?: string;
  /** Files read so far (for display in the inspector). */
  filesRead: string[];
  startedAt: number;
  endedAt?: number;
  /** Short preview of the result (set on completion). */
  resultPreview?: string;
  /** Parent session ID (for filtering). */
  sessionId?: string;
  /** Shared ID across all subagents in the same batch_task call. */
  batchId?: string;
}

const subagentActivities = new Map<string, SubagentActivity>();
let activityTarget: EventTarget | null = null;

function getActivityTarget(): EventTarget {
  if (!activityTarget) {
    // In Node (tests), EventTarget is available globally in Node 18+.
    // In the browser/Tauri, it's always present.
    const ET = (typeof window !== 'undefined' ? window.EventTarget : globalThis.EventTarget);
    activityTarget = new ET();
  }
  return activityTarget;
}

const ACTIVITY_EVENT = 'subagent-activity';

/** Subscribe to all subagent activity updates. Returns an unsubscribe fn. */
export function subscribeSubagentActivity(cb: (activity: SubagentActivity) => void): () => void {
  const target = getActivityTarget();
  const handler = (e: Event) => cb((e as CustomEvent<SubagentActivity>).detail);
  target.addEventListener(ACTIVITY_EVENT, handler);
  return () => target.removeEventListener(ACTIVITY_EVENT, handler);
}

/** Emit a snapshot to all subscribers (internal). */
function emitSubagentActivity(activity: SubagentActivity): void {
  getActivityTarget().dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: activity }));
}

/** Register / update a subagent activity entry and emit to subscribers. */
export function upsertSubagentActivity(activity: SubagentActivity): void {
  subagentActivities.set(activity.id, activity);
  emitSubagentActivity(activity);
}

/** Get a subagent activity by ID. */
export function getSubagentActivity(id: string): SubagentActivity | undefined {
  return subagentActivities.get(id);
}

/** List all subagent activities, optionally filtered by session. */
export function listSubagentActivities(sessionId?: string): SubagentActivity[] {
  const all = Array.from(subagentActivities.values());
  if (sessionId) return all.filter((a) => a.sessionId === sessionId);
  return all;
}

/** Clear activities for a session (call on session switch / clear). */
export function clearSubagentActivities(sessionId?: string): void {
  if (!sessionId) {
    subagentActivities.clear();
    return;
  }
  for (const [id, a] of subagentActivities) {
    if (a.sessionId === sessionId) subagentActivities.delete(id);
  }
}

/** Build a rich context seed from structured parent context. */
function buildRichContextSeed(parentContext: ParentContext, contextSeed?: string): string | undefined {
  const parts: string[] = [];
  if (contextSeed) parts.push(contextSeed);
  if (parentContext.filesRead?.length) {
    parts.push(`Files already read: ${parentContext.filesRead.join(', ')}\nDo NOT re-read these files.`);
  }
  if (parentContext.recentSearches?.length) {
    parts.push(`Recent searches performed:\n${parentContext.recentSearches.map(s => `  - ${s}`).join('\n')}`);
  }
  if (parentContext.planState) {
    parts.push(`Current plan state:\n${parentContext.planState}`);
  }
  if (parentContext.pendingEdits?.length) {
    parts.push(`Pending edits (not yet committed):\n${parentContext.pendingEdits.map(e => `  - ${e}`).join('\n')}`);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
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
  /** Nesting depth of this subagent. 0 = direct child of the main agent.
   *  At MAX_SUBAGENT_DEPTH, task/batch_task tools are removed. */
  depth?: number;
  /** Structured parent context: recent searches, plan state, pending edits. */
  parentContext?: ParentContext;
  /** ID of the parent subagent (for nested background subagents). */
  parentSubagentId?: string;
  /** Optional role label for the agent graph (e.g. "reviewer"). */
  agentRole?: string;
  /** Shared ID across all subagents in the same batch_task call (UI grouping). */
  batchId?: string;
}

/** Structured context passed from parent to subagent for richer inheritance. */
export interface ParentContext {
  filesRead?: string[];
  recentSearches?: string[];
  planState?: string;
  pendingEdits?: string[];
}

/** Result of a background subagent — stored for later polling. */
export interface BackgroundSubagentHandle {
  subagentId: string;
  agentName: string;
  description: string;
  status: 'running' | 'completed' | 'failed';
  result?: SubagentResult;
  startedAt: number;
  depth: number;
  /** ID of the parent subagent, or null if spawned by the main agent. */
  parentSubagentId?: string;
  /** Optional role label (e.g. "reviewer", "tester") for the agent graph. */
  agentRole?: string;
  /** Child subagent IDs spawned by this subagent. */
  childIds?: string[];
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
  const { agentName, description, workspaceRoot, modelName, modelOverride, apiKey, signal, onToken, onToolDelta: _onToolDelta, onStep, sessionId, contextSeed, depth = 0, parentContext, batchId } = params;

  const agentDef = getAgent(agentName);
  if (!agentDef) {
    return { result: `Error: Unknown agent "${agentName}"`, stepsUsed: 0, completed: false };
  }

  // Enforce session subagent cap
  const sid = sessionId ?? 'default';
  if (!incrementSessionCount(sid)) {
    return { result: `Error: Subagent spawn limit reached (${getMaxSubagentsPerSession()} per session). Complete remaining work directly.`, stepsUsed: 0, completed: false };
  }

  // Resolve effective model: explicit override > agent default > parent model
  // SG-7: Model router — explore agents (read-only) can use a smaller, faster
  // model for routine "find the function definition" tasks. The parent model
  // is used for edit/general agents that need full reasoning capability.
  // Configure via the agent definition's `model` field or the global
  // EXPLORE_MODEL_OVERRIDE constant below.
  const EXPLORE_MODEL_OVERRIDE: string | null = null; // Set to e.g. 'qwen3-4b' to route explore agents to a small model
  const isExploreAgent = agentDef.name === 'explore' || (
    agentDef.allowedTools !== 'all' &&
    !agentDef.allowedTools.some((t) => ['write_file', 'edit_file', 'apply_patch', 'run_command'].includes(t))
  );
  const effectiveModel = modelOverride
    ?? agentDef.model
    ?? (isExploreAgent && EXPLORE_MODEL_OVERRIDE ? EXPLORE_MODEL_OVERRIDE : modelName);
  const effectiveCtx = getSubagentContextBudget(effectiveModel);

  // Support both maxTurns (Claude Code convention) and maxSteps (legacy)
  const maxSteps = agentDef.maxTurns ?? agentDef.maxSteps ?? 25;
  let systemPrompt = agentDef.systemPrompt || buildDefaultSubagentPrompt(agentDef);

  // Build rich context seed from structured parent context + plain seed
  const effectiveSeed = parentContext
    ? buildRichContextSeed(parentContext, contextSeed)
    : contextSeed;

  // SG-6: Parent context goes in the USER message, not the system prompt.
  // This keeps the system prompt frozen across subagent steps so the KV
  // cache prefix (system + tool schemas) can be reused via --cache-reuse.
  // Previously it was appended to systemPrompt, which changed the prefix
  // every time parent context differed between subagent spawns.
  const parentContextBlock = effectiveSeed
    ? `\n\n## Parent Context\nThe parent agent has already gathered this information. Do NOT re-read these files or re-run these searches:\n${effectiveSeed}`
    : '';

  // Inject depth awareness so the subagent knows its nesting level
  if (depth > 0) {
    systemPrompt += `\n\n## Subagent Depth\nYou are running at nesting depth ${depth}. Maximum depth is ${MAX_SUBAGENT_DEPTH}.`;
  }

  // Inject effort level if specified (controls reasoning depth)
  if (agentDef.effort) {
    systemPrompt += `\n\n## Reasoning Effort\nYour effort level is set to "${agentDef.effort}". Adjust your reasoning depth accordingly: low = concise answers, medium = balanced, high = thorough analysis, xhigh = exhaustive reasoning.`;
  }

  // Build tool definitions filtered to this agent's allowed tools (+ depth restriction)
  const allowedTools = getFilteredTools(agentDef, depth);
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

  // ─── Live activity registry ───
  const activityId = generateSubagentId();
  const activitySessionId = sessionId;
  const activityEntry: SubagentActivity = {
    id: activityId,
    agentName,
    description,
    status: 'starting',
    step: 0,
    maxSteps,
    filesRead: [],
    startedAt: Date.now(),
    sessionId: activitySessionId,
    batchId,
  };
  upsertSubagentActivity(activityEntry);

  // Build initial messages — parent context goes in the user message (SG-6)
  let apiMessages: { role: string; content: string; tool_call_id?: string }[] = buildMessages(systemPrompt, description + parentContextBlock);

  let stepsUsed = 0;
  let completed = false;
  let lastResult = '';
  const filesRead = new Set<string>();
  const editedFilesThisSubagent = new Set<string>();
  const subagentToolCallIds = new Set<string>();
  const loopHistory: Array<{ toolName: string; primaryArg: string; searchHash: string; wasError: boolean }> = [];
  let consecutiveErrors = 0;

  for (let step = 0; step < maxSteps; step++) {
    executor.beginStep(step + 1);
    onStep?.(step + 1, maxSteps);

    // Emit live activity update
    activityEntry.status = 'running';
    activityEntry.step = step + 1;
    upsertSubagentActivity({ ...activityEntry });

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

    // Compact context before it grows past the trigger threshold.
    // SG-3: Use staged compaction to preserve plan state, verification
    // results, and edited files across compaction (the old compactMessages
    // lost all of this, causing subagents to re-do work).
    if (shouldCompact(apiMessages, effectiveCtx)) {
      const subagentCompactionState: CompactionState = {
        editedFiles: Array.from(editedFilesThisSubagent),
        planState: parentContext?.planState,
      };
      apiMessages = stagedCompact(apiMessages, effectiveCtx, subagentCompactionState);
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

        // Update live activity with current tool
        if (toolName) {
          activityEntry.currentTool = toolName;
          upsertSubagentActivity({ ...activityEntry });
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
          // Track edited file paths for the verification gate (SG-2)
          const editPath = String(args.path || args.file || '');
          if (editPath) editedFilesThisSubagent.add(editPath);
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
          activityEntry.filesRead = Array.from(filesRead);
          upsertSubagentActivity({ ...activityEntry });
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
      // ── Subagent verification gate (SG-2) ──
      // Verify edited files before allowing the subagent to report "done".
      // If verification fails, inject the error and let the subagent fix it
      // (up to 2 extra steps). This prevents subagents from shipping broken
      // code back to the parent agent.
      if (editedFilesThisSubagent.size > 0 && step < maxSteps - 2) {
        try {
          const gate = await runVerificationGate({
            workspaceRoot,
            paths: Array.from(editedFilesThisSubagent),
          });
          if (!gate.passed) {
            // Don't complete — inject error and let the subagent fix it.
            const failSummary = gate.results
              .filter((r) => !r.passed)
              .map((r) => `${r.command}: ${(r.stderr || r.stdout).slice(0, 300)}`)
              .join('\n');
            apiMessages.push({
              role: 'system',
              content: `[SYSTEM: Verification FAILED. You cannot complete until these errors are fixed:\n${failSummary}\nFix the errors and try again.]`,
            });
            // Don't break — let the loop continue so the subagent can fix.
            executor.endStep();
            continue;
          }
        } catch {
          // Verification infrastructure error — don't block completion.
        }
      }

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

  // Emit final activity state
  activityEntry.status = completed ? 'completed' : 'failed';
  activityEntry.endedAt = Date.now();
  activityEntry.resultPreview = lastResult.slice(0, 300);
  upsertSubagentActivity({ ...activityEntry });

  return { result: lastResult, stepsUsed, completed, filesRead: Array.from(filesRead) };
}

/**
 * Run a subagent in the background. Returns a handle immediately.
 * The parent can poll via check_subagent / list_subagents.
 */
export function runSubagentBackground(params: SubagentParams): BackgroundSubagentHandle {
  const subagentId = generateSubagentId();
  const depth = params.depth ?? 0;
  const handle: BackgroundSubagentHandle = {
    subagentId,
    agentName: params.agentName,
    description: params.description,
    status: 'running',
    startedAt: Date.now(),
    depth,
    parentSubagentId: params.parentSubagentId,
    agentRole: params.agentRole,
    childIds: [],
  };
  registerBackgroundSubagent(handle);

  // Register this child on the parent's childIds list (agent graph)
  if (params.parentSubagentId) {
    const parent = getBackgroundSubagent(params.parentSubagentId);
    if (parent) {
      if (!parent.childIds) parent.childIds = [];
      parent.childIds.push(subagentId);
    }
  }

  // Fire and forget — update the handle when done
  runSubagent(params)
    .then((result) => {
      updateBackgroundSubagent(subagentId, 'completed', result);
    })
    .catch((err) => {
      updateBackgroundSubagent(subagentId, 'failed', {
        result: `Error: ${err instanceof Error ? err.message : String(err)}`,
        stepsUsed: 0,
        completed: false,
      });
    });

  return handle;
}

/**
 * Run multiple subagents in parallel. Each gets its own derived session ID
 * so they don't serialize on each other's mutex. Results are returned in
 * the same order as the input tasks.
 */
export async function runBatchSubagents(
  tasks: Array<Omit<SubagentParams, 'depth'>>,
  parentDepth: number = 0,
): Promise<SubagentResult[]> {
  const childDepth = parentDepth + 1;

  // Check depth limit
  if (childDepth > MAX_SUBAGENT_DEPTH) {
    return tasks.map(() => ({
      result: `Error: Maximum subagent depth (${MAX_SUBAGENT_DEPTH}) reached. Cannot spawn nested subagents.`,
      stepsUsed: 0,
      completed: false,
    }));
  }

  // Check session capacity
  const sessionId = tasks[0]?.sessionId ?? 'default';
  const available = getMaxSubagentsPerSession() - getSessionSubagentCount(sessionId);
  if (available < tasks.length) {
    return tasks.map((_, i) => i < available ? {
      result: '__PENDING__',
      stepsUsed: 0,
      completed: false,
    } : {
      result: `Error: Subagent spawn limit reached (${getMaxSubagentsPerSession()} per session).`,
      stepsUsed: 0,
      completed: false,
    });
  }

  // Dispatch all in parallel — each with its own derived session ID
  const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const results = await Promise.all(
    tasks.map((task, i) => {
      const childSessionId = `${task.sessionId ?? 'default'}-sub-${i}`;
      return runSubagent({ ...task, sessionId: childSessionId, depth: childDepth, batchId });
    }),
  );

  return results;
}

function getFilteredTools(agentDef: AgentDefinition, depth: number = 0): Set<string> {
  const allowed = agentDef.allowedTools === 'all'
    ? CODING_TOOLS.map((t) => t.name)
    : agentDef.allowedTools;
  let filtered = allowed.filter((n) => !SUBAGENT_RESTRICTED_TOOLS.has(n));

  // Remove disallowedTools (Claude Code parity)
  if (agentDef.disallowedTools && agentDef.disallowedTools.length > 0) {
    const deny = new Set(agentDef.disallowedTools);
    filtered = filtered.filter((n) => !deny.has(n));
  }

  // At max depth, remove task and batch_task so the subagent can't nest further
  if (depth >= MAX_SUBAGENT_DEPTH) {
    filtered = filtered.filter((n) => n !== 'task' && n !== 'batch_task');
  }

  return new Set(filtered);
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

// ─── Staged compaction pipeline (4.5) ───
// Replaces the lossy sliding-window approach with a 4-tier pipeline that
// preserves plan state, verification results, todos, and decisions.
// Modeled after opencode's compaction.ts (PRUNE_MINIMUM=20k, PROTECT=40k,
// TOOL_OUTPUT_MAX=2k, TAIL_TURNS=2) but extended with structured state.

const TOOL_RESULT_SNIP_THRESHOLD = 3000; // Tier 1: chars before snipping
const MICROCOMPACT_RATIO = 0.60;         // Tier 2: budget ratio to trigger
const STRUCTURED_SUMMARY_RATIO = 0.80;   // Tier 3: budget ratio to trigger
const HARD_WINDOW_RATIO = 0.95;          // Tier 4: budget ratio (last resort)

export interface CompactionState {
  /** Current plan/todos that MUST survive compaction. */
  planState?: string;
  /** Verification results (pass/fail) that MUST survive compaction. */
  verificationResults?: string[];
  /** Files touched this run. */
  editedFiles?: string[];
  /** Key decisions made. */
  decisions?: string[];
  /** Open errors not yet resolved. */
  openErrors?: string[];
}

/**
 * Tier 1 — Snip: replace large tool results with 1-line summaries.
 * The model can re-read files if it needs the full content.
 */
export function snipToolResults(
  messages: { role: string; content: string; tool_call_id?: string }[],
): { role: string; content: string; tool_call_id?: string }[] {
  return messages.map((m) => {
    if (m.role !== 'tool' || m.content.length <= TOOL_RESULT_SNIP_THRESHOLD) return m;
    const firstLine = m.content.split('\n')[0].slice(0, 200);
    const lines = m.content.split('\n').length;
    return {
      ...m,
      content: `[Snipped: ${m.content.length} chars / ~${lines} lines] ${firstLine}...`,
    };
  });
}

/**
 * Tier 2 — Microcompact: collapse consecutive read/search tool results
 * into a single "Read N files: [list]" summary.
 */
export function microcompactReads(
  messages: { role: string; content: string; tool_call_id?: string }[],
): { role: string; content: string; tool_call_id?: string }[] {
  const result: typeof messages = [];
  let consecutiveReads: string[] = [];

  const flushReads = () => {
    if (consecutiveReads.length > 1) {
      result.push({
        role: 'tool',
        content: `[Microcompacted: ${consecutiveReads.length} read/search results] Files: ${consecutiveReads.join(', ')}`,
        tool_call_id: `micro-${Date.now()}`,
      });
    } else if (consecutiveReads.length === 1) {
      // Single read — keep as-is (already in result from the loop below).
    }
    consecutiveReads = [];
  };

  for (const m of messages) {
    // Detect if this is a read-only tool result by checking if the previous
    // assistant message called a read tool. We use a heuristic: tool results
    // that start with file content patterns or "Skipped:" are reads.
    const isReadResult = m.role === 'tool' && (
      m.content.startsWith('Skipped:') ||
      m.content.startsWith('1|') ||
      m.content.startsWith('// ') ||
      m.content.startsWith('import ') ||
      m.content.startsWith('export ') ||
      m.content.startsWith('const ') ||
      m.content.startsWith('function ') ||
      m.content.startsWith('#') ||
      m.content.startsWith('<') ||
      m.content.startsWith('{') ||
      m.content.includes('Total files:') ||
      m.content.includes('matches found')
    );

    if (isReadResult && m.content.length > 200) {
      const pathMatch = m.content.match(/^(?:Skipped: You already read |Reading )"?([^"\n]+)/);
      consecutiveReads.push(pathMatch?.[1] || `read-${consecutiveReads.length}`);
      if (consecutiveReads.length === 1) {
        // Keep the first read in case we don't get a consecutive run.
        result.push(m);
      }
    } else {
      flushReads();
      result.push(m);
    }
  }
  flushReads();
  return result;
}

/**
 * Tier 3 — Structured summary: build a compaction summary that explicitly
 * preserves plan state, verification results, todos, decisions, and errors.
 * This is the key improvement over the lossy sliding window.
 */
export function buildStructuredSummary(
  messages: { role: string; content: string }[],
  state: CompactionState,
): string {
  const parts: string[] = [];

  // Always preserve plan/todos.
  if (state.planState) {
    parts.push(`## Plan\n${state.planState}`);
  }

  // Preserve verification results.
  if (state.verificationResults && state.verificationResults.length > 0) {
    parts.push(`## Verification\n${state.verificationResults.join('\n')}`);
  }

  // Preserve edited files.
  if (state.editedFiles && state.editedFiles.length > 0) {
    parts.push(`## Files Touched\n${state.editedFiles.map(f => `- ${f}`).join('\n')}`);
  }

  // Preserve decisions.
  if (state.decisions && state.decisions.length > 0) {
    parts.push(`## Decisions\n${state.decisions.map(d => `- ${d}`).join('\n')}`);
  }

  // Preserve open errors.
  if (state.openErrors && state.openErrors.length > 0) {
    parts.push(`## Open Errors\n${state.openErrors.map(e => `- ${e}`).join('\n')}`);
  }

  // Extract file operations and key decisions from the messages being compacted.
  const heuristic = buildCompactionSummary(messages);
  if (heuristic && !heuristic.startsWith('(')) {
    parts.push(`## Activity Summary\n${heuristic}`);
  }

  return parts.join('\n\n');
}

/**
 * Staged compaction: apply tiers 1-4 based on context pressure.
 * Returns compacted messages. Call this instead of slidingWindowCompactMessages
 * when you want to preserve structured state across compaction.
 */
export function stagedCompact(
  messages: { role: string; content: string; tool_call_id?: string }[],
  effectiveCtx: number,
  state: CompactionState,
): { role: string; content: string; tool_call_id?: string }[] {
  const totalTokens = estimateTokenCount(JSON.stringify(messages));
  const ratio = totalTokens / effectiveCtx;

  // Tier 1: Always snip large tool results (cheap, no information loss for the model).
  let result = snipToolResults(messages);

  if (ratio < MICROCOMPACT_RATIO) return result;

  // Tier 2: Collapse consecutive reads.
  result = microcompactReads(result);
  const afterTier2 = estimateTokenCount(JSON.stringify(result));
  if (afterTier2 / effectiveCtx < STRUCTURED_SUMMARY_RATIO) return result;

  // Tier 3: Structured summary of middle messages.
  // Preserve system messages, first user message, and last 2 turns.
  const systemMessages = result.filter((m) => m.role === 'system');
  const nonSystem = result.filter((m) => m.role !== 'system');
  const firstUserIdx = nonSystem.findIndex((m) => m.role === 'user');
  const firstUser = firstUserIdx >= 0 ? [nonSystem[firstUserIdx]] : [];

  const preservedTail: typeof nonSystem = [];
  let toolTurnCount = 0;
  for (let i = nonSystem.length - 1; i >= 0 && toolTurnCount < 2; i--) {
    preservedTail.unshift(nonSystem[i]);
    if (nonSystem[i].role === 'assistant' && nonSystem[i].content) toolTurnCount++;
  }

  const firstIdx = firstUserIdx >= 0 ? firstUserIdx + 1 : 0;
  const lastIdx = nonSystem.length - preservedTail.length;
  const middle = nonSystem.slice(firstIdx, lastIdx);

  if (middle.length > 0) {
    const summary = buildStructuredSummary(middle, state);
    const compactedMiddle = {
      role: 'system' as const,
      content: `[CONTEXT COMPACTION — Tier 3 structured summary]\n\n${summary}`,
    };
    result = [...systemMessages, ...firstUser, compactedMiddle, ...preservedTail];
  }

  const afterTier3 = estimateTokenCount(JSON.stringify(result));
  if (afterTier3 / effectiveCtx < HARD_WINDOW_RATIO) return result;

  // Tier 4: Hard sliding window (last resort).
  return slidingWindowCompactMessages(result);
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
