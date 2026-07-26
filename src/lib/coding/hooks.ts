/**
 * P-3: Hooks system — PreToolUse / PostToolUse / PostToolBatch / Stop
 *
 * Modeled after Claude Code's hook system. One mechanism unlocks:
 * - Policy-as-code (deny/warn/rewrite tool calls by rule)
 * - MCP governance gateway (inspect every MCP tool call)
 * - Eval/telemetry logging (structured events → audit log)
 * - Skills on steroids (user/team hooks shared like skills)
 *
 * Hooks are TS functions registered per event. They run synchronously
 * in the agent loop (PreToolUse can block a tool call; PostToolUse can
 * inject feedback). PostToolBatch fires after all parallel tool calls
 * resolve, before the next model call — this is where verification fires.
 */

// ── Hook event types ──

export type HookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolBatch'
  | 'Stop'
  | 'UserPromptSubmit';

/** Input passed to PreToolUse hooks. */
export interface PreToolUseInput {
  toolName: string;
  args: Record<string, unknown>;
  toolCallId: string;
  sessionId?: string;
  step: number;
}

/** Decision returned by PreToolUse hooks. */
export interface PreToolUseDecision {
  /** 'allow' = proceed, 'deny' = block the tool call, 'ask' = prompt user. */
  action: 'allow' | 'deny' | 'ask';
  /** Optional reason shown to the model when denied. */
  reason?: string;
  /** Optionally rewrite the args before execution. */
  rewrittenArgs?: Record<string, unknown>;
}

/** Input passed to PostToolUse hooks. */
export interface PostToolUseInput {
  toolName: string;
  args: Record<string, unknown>;
  toolCallId: string;
  result: string;
  isError: boolean;
  sessionId?: string;
  step: number;
}

/** Decision returned by PostToolUse hooks. */
export interface PostToolUseDecision {
  /** Optional message to inject into the conversation after this tool. */
  injectMessage?: string;
  /** If true, suppress the tool result from the model (hide it). */
  suppressResult?: boolean;
}

/** Input passed to PostToolBatch hooks. */
export interface PostToolBatchInput {
  toolResults: Array<{
    toolName: string;
    toolCallId: string;
    result: string;
    isError: boolean;
  }>;
  sessionId?: string;
  step: number;
}

/** Decision returned by PostToolBatch hooks. */
export interface PostToolBatchDecision {
  /** Optional system message to inject before the next model call. */
  injectMessage?: string;
}

/** Input passed to Stop hooks. */
export interface StopInput {
  reason: 'completion' | 'max_steps' | 'user_stop' | 'error';
  summary?: string;
  stepsUsed: number;
  sessionId?: string;
}

/** Input passed to UserPromptSubmit hooks. */
export interface UserPromptSubmitInput {
  prompt: string;
  sessionId?: string;
}

export interface UserPromptSubmitDecision {
  /** Optionally rewrite the user prompt before processing. */
  rewrittenPrompt?: string;
  /** If true, block the prompt entirely. */
  blocked?: boolean;
  reason?: string;
}

// ── Hook registration ──

type PreToolUseHook = (input: PreToolUseInput) => PreToolUseDecision | Promise<PreToolUseDecision>;
type PostToolUseHook = (input: PostToolUseInput) => PostToolUseDecision | Promise<PostToolUseDecision>;
type PostToolBatchHook = (input: PostToolBatchInput) => PostToolBatchDecision | Promise<PostToolBatchDecision>;
type StopHook = (input: StopInput) => void | Promise<void>;
type UserPromptSubmitHook = (input: UserPromptSubmitInput) => UserPromptSubmitDecision | Promise<UserPromptSubmitDecision>;

interface HookRegistry {
  preToolUse: PreToolUseHook[];
  postToolUse: PostToolUseHook[];
  postToolBatch: PostToolBatchHook[];
  stop: StopHook[];
  userPromptSubmit: UserPromptSubmitHook[];
}

const registry: HookRegistry = {
  preToolUse: [],
  postToolUse: [],
  postToolBatch: [],
  stop: [],
  userPromptSubmit: [],
};

/** Register a PreToolUse hook. Returns an unsubscribe function. */
export function onPreToolUse(hook: PreToolUseHook): () => void {
  registry.preToolUse.push(hook);
  return () => {
    const idx = registry.preToolUse.indexOf(hook);
    if (idx >= 0) registry.preToolUse.splice(idx, 1);
  };
}

/** Register a PostToolUse hook. Returns an unsubscribe function. */
export function onPostToolUse(hook: PostToolUseHook): () => void {
  registry.postToolUse.push(hook);
  return () => {
    const idx = registry.postToolUse.indexOf(hook);
    if (idx >= 0) registry.postToolUse.splice(idx, 1);
  };
}

/** Register a PostToolBatch hook. Returns an unsubscribe function. */
export function onPostToolBatch(hook: PostToolBatchHook): () => void {
  registry.postToolBatch.push(hook);
  return () => {
    const idx = registry.postToolBatch.indexOf(hook);
    if (idx >= 0) registry.postToolBatch.splice(idx, 1);
  };
}

/** Register a Stop hook. Returns an unsubscribe function. */
export function onStop(hook: StopHook): () => void {
  registry.stop.push(hook);
  return () => {
    const idx = registry.stop.indexOf(hook);
    if (idx >= 0) registry.stop.splice(idx, 1);
  };
}

/** Register a UserPromptSubmit hook. Returns an unsubscribe function. */
export function onUserPromptSubmit(hook: UserPromptSubmitHook): () => void {
  registry.userPromptSubmit.push(hook);
  return () => {
    const idx = registry.userPromptSubmit.indexOf(hook);
    if (idx >= 0) registry.userPromptSubmit.splice(idx, 1);
  };
}

// ── Hook execution ──

/**
 * Run all PreToolUse hooks. Returns the most restrictive decision.
 * If ANY hook denies, the tool call is denied. If any asks, it asks.
 * Args can be rewritten by hooks (last rewrite wins).
 */
export async function runPreToolUseHooks(input: PreToolUseInput): Promise<PreToolUseDecision> {
  // Short-circuit: if no hooks registered, avoid async overhead entirely.
  if (registry.preToolUse.length === 0) return { action: 'allow' };
  let decision: PreToolUseDecision = { action: 'allow' };
  for (const hook of registry.preToolUse) {
    try {
      const result = await hook(input);
      if (result.action === 'deny') {
        return { action: 'deny', reason: result.reason || 'Blocked by policy hook' };
      }
      if (result.action === 'ask') {
        decision = { action: 'ask', reason: result.reason };
      }
      if (result.rewrittenArgs) {
        decision.rewrittenArgs = result.rewrittenArgs;
      }
    } catch {
      // Hook error — don't block the tool call.
    }
  }
  return decision;
}

/**
 * Run all PostToolUse hooks. Returns combined decisions.
 */
export async function runPostToolUseHooks(input: PostToolUseInput): Promise<PostToolUseDecision> {
  if (registry.postToolUse.length === 0) return {};
  const combined: PostToolUseDecision = {};
  for (const hook of registry.postToolUse) {
    try {
      const result = await hook(input);
      if (result.injectMessage) {
        combined.injectMessage = (combined.injectMessage || '') + result.injectMessage;
      }
      if (result.suppressResult) {
        combined.suppressResult = true;
      }
    } catch {
      // Hook error — don't affect the tool result.
    }
  }
  return combined;
}

/**
 * Run all PostToolBatch hooks. Returns combined decisions.
 * This fires after ALL parallel tool calls resolve, before the next model call.
 */
export async function runPostToolBatchHooks(input: PostToolBatchInput): Promise<PostToolBatchDecision> {
  if (registry.postToolBatch.length === 0) return {};
  const combined: PostToolBatchDecision = {};
  for (const hook of registry.postToolBatch) {
    try {
      const result = await hook(input);
      if (result.injectMessage) {
        combined.injectMessage = (combined.injectMessage || '') + result.injectMessage;
      }
    } catch {
      // Hook error — don't affect the agent loop.
    }
  }
  return combined;
}

/**
 * Run all Stop hooks (fire-and-forget, errors swallowed).
 */
export async function runStopHooks(input: StopInput): Promise<void> {
  if (registry.stop.length === 0) return;
  for (const hook of registry.stop) {
    try {
      await hook(input);
    } catch {
      // Stop hooks are best-effort.
    }
  }
}

/**
 * Run all UserPromptSubmit hooks. Returns the most restrictive decision.
 */
export async function runUserPromptSubmitHooks(input: UserPromptSubmitInput): Promise<UserPromptSubmitDecision> {
  let decision: UserPromptSubmitDecision = {};
  for (const hook of registry.userPromptSubmit) {
    try {
      const result = await hook(input);
      if (result.blocked) {
        return { blocked: true, reason: result.reason || 'Blocked by policy hook' };
      }
      if (result.rewrittenPrompt) {
        decision.rewrittenPrompt = result.rewrittenPrompt;
      }
    } catch {
      // Hook error — don't block the prompt.
    }
  }
  return decision;
}

/** Clear all registered hooks (useful for tests). */
export function clearAllHooks(): void {
  registry.preToolUse = [];
  registry.postToolUse = [];
  registry.postToolBatch = [];
  registry.stop = [];
  registry.userPromptSubmit = [];
}

/** Get the count of registered hooks per event (for diagnostics). */
export function getHookCounts(): Record<HookEvent, number> {
  return {
    PreToolUse: registry.preToolUse.length,
    PostToolUse: registry.postToolUse.length,
    PostToolBatch: registry.postToolBatch.length,
    Stop: registry.stop.length,
    UserPromptSubmit: registry.userPromptSubmit.length,
  };
}
