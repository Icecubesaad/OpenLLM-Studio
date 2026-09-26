/**
 * System-reminder injection for the coding agent (Grok Build P1 approx).
 *
 * Two cross-cutting policies:
 *  - **TodoNudge**: after N tool-using steps without `todowrite`, remind the
 *    model to track multi-step work.
 *  - **TodoGate**: when the model ends a turn with text only while open todos
 *    remain, block completion and inject a reminder (capped per prompt).
 *
 * Pure TS — no PTY / coordinator. Callers wrap with `<system-reminder>` and
 * push as system/user messages into the chat transcript.
 */

import { isTodoDone, isTodoInProgress, stripTodoMarker } from './todoMarkers';

export const DEFAULT_REMINDER_TAG = 'system-reminder';

/** Steps between todowrite calls before a soft nudge fires. */
export const DEFAULT_TODO_NUDGE_THRESHOLD = 8;

/** Max TodoGate fires per user prompt (run). */
export const DEFAULT_TODO_GATE_MAX_FIRES = 2;

export interface ReminderPolicy {
  todoNudge: {
    enabled: boolean;
    /** Tool-using steps without todowrite before nudge. */
    threshold: number;
  };
  todoGate: {
    enabled: boolean;
    maxFiresPerPrompt: number;
  };
}

export const DEFAULT_REMINDER_POLICY: ReminderPolicy = {
  todoNudge: { enabled: true, threshold: DEFAULT_TODO_NUDGE_THRESHOLD },
  todoGate: { enabled: true, maxFiresPerPrompt: DEFAULT_TODO_GATE_MAX_FIRES },
};

/** Mutable counters for one agent run (one user prompt). */
export interface ReminderRunState {
  stepsSinceTodoWrite: number;
  lastNudgeAtStep: number;
  todoGateFires: number;
  /** True once todowrite has been used at least once this run (or pre-seeded). */
  hasSeenTodos: boolean;
}

export function createReminderRunState(seedHasTodos = false): ReminderRunState {
  return {
    stepsSinceTodoWrite: 0,
    lastNudgeAtStep: -1,
    todoGateFires: 0,
    hasSeenTodos: seedHasTodos,
  };
}

/** Wrap plain text in `<system-reminder>` tags. */
export function wrapReminder(
  text: string,
  tag: string = DEFAULT_REMINDER_TAG,
): string {
  const safe = text.replace(new RegExp(`</${tag}>`, 'g'), `<\\/${tag}>`);
  return `<${tag}>\n${safe}\n</${tag}>`;
}

/** Append wrapped reminders to a tool output string. */
export function formatWithReminders(
  output: string,
  reminders: string[],
  tag: string = DEFAULT_REMINDER_TAG,
): string {
  if (!reminders.length) return output;
  const wrapped = reminders.map((r) => wrapReminder(r, tag)).join('\n\n');
  return output ? `${output}\n\n${wrapped}` : wrapped;
}

export interface ClassifiedTodos {
  pending: string[];
  completed: string[];
  /** Items marked in progress (`[•]`/`[-]`/`[.]`/`[~]`). */
  inProgress: string[];
  /** in-progress first, then pending — everything not yet done. */
  open: string[];
}

/** Classify raw todowrite checklist strings. */
export function classifyTodoItems(todos: string[]): ClassifiedTodos {
  const pending: string[] = [];
  const completed: string[] = [];
  const inProgress: string[] = [];
  for (const raw of todos) {
    const t = raw.trim();
    if (!t) continue;
    // Strip ANY marker, not just [x] / [ ]. Leaving "[•]" attached made the
    // in-progress item render as "- [•] Foo" inside reminders and made it
    // indistinguishable from a pending item.
    const text = stripTodoMarker(t);
    if (!text) continue;
    if (isTodoDone(t)) {
      completed.push(text);
    } else if (isTodoInProgress(t)) {
      inProgress.push(text);
    } else {
      pending.push(text);
    }
  }
  // The active item comes first so reminders lead with what the agent was
  // actually doing.
  return { pending, completed, inProgress, open: [...inProgress, ...pending] };
}

export interface TodoNudgeInput {
  policy: ReminderPolicy;
  state: ReminderRunState;
  /** Current step number (1-based agent loop step). */
  step: number;
  /** Whether this step executed any tools (excluding pure text). */
  hadToolCalls: boolean;
  /** Whether todowrite was among this step's tools. */
  calledTodoWrite: boolean;
  todos: string[];
}

export type TodoNudgeDecision =
  | { fire: false }
  | { fire: true; reminder: string };

/**
 * Advance counters and optionally produce a TodoNudge reminder.
 * Call once per completed agent step that had tool calls.
 */
export function evaluateTodoNudge(input: TodoNudgeInput): TodoNudgeDecision {
  const { policy, state, step, hadToolCalls, calledTodoWrite, todos } = input;

  if (calledTodoWrite) {
    state.stepsSinceTodoWrite = 0;
    state.hasSeenTodos = true;
    return { fire: false };
  }

  if (!hadToolCalls) {
    return { fire: false };
  }

  state.stepsSinceTodoWrite += 1;

  if (!policy.todoNudge.enabled) {
    return { fire: false };
  }

  // Nudge only once the agent is doing multi-step work without planning,
  // or has open todos it hasn't refreshed recently.
  const classified = classifyTodoItems(todos);
  const shouldTrack =
    state.hasSeenTodos ||
    state.stepsSinceTodoWrite >= policy.todoNudge.threshold ||
    classified.open.length > 0;

  if (!shouldTrack) {
    return { fire: false };
  }

  if (state.stepsSinceTodoWrite < policy.todoNudge.threshold) {
    return { fire: false };
  }

  // Avoid double-firing on consecutive steps without progress on the counter reset.
  if (state.lastNudgeAtStep >= 0 && step - state.lastNudgeAtStep < policy.todoNudge.threshold) {
    return { fire: false };
  }

  state.lastNudgeAtStep = step;
  // Soft reset so we don't re-fire every step; full reset only on todowrite.
  state.stepsSinceTodoWrite = 0;

  return {
    fire: true,
    reminder: buildTodoNudgeReminder(classified, state.hasSeenTodos),
  };
}

export function buildTodoNudgeReminder(
  classified: ClassifiedTodos,
  hasSeenTodos: boolean,
): string {
  if (classified.open.length > 0) {
    const lines = classified.open
      .slice(0, 8)
      .map((c) => `- ${c}`)
      .join('\n');
    const extra =
      classified.open.length > 8
        ? `\n- …and ${classified.open.length - 8} more`
        : '';
    return (
      `You have been working for several steps without updating todowrite.\n` +
      `Open items:\n${lines}${extra}\n\n` +
      `Call todowrite with the FULL list, marking finished items [x], so progress stays accurate.`
    );
  }
  if (hasSeenTodos) {
    return (
      `You have been working for several steps without updating todowrite. ` +
      `If the checklist is finished, mark all items [x] via todowrite (or call attempt_completion). ` +
      `If work remains, refresh the list with [ ] / [x] status.`
    );
  }
  return (
    `This looks like multi-step work and you have not called todowrite yet. ` +
    `Call todowrite with a short checklist of remaining steps so progress can be tracked, ` +
    `then continue with the next concrete tool call.`
  );
}

export interface TodoGateInput {
  policy: ReminderPolicy;
  state: ReminderRunState;
  /** Model produced no tool calls this turn. */
  textOnly: boolean;
  todos: string[];
  /**
   * When true, work already happened this run (edits/tools). Text-only is then
   * a candidate "ended turn" — gate may still fire if open todos remain.
   */
  workWasDone: boolean;
  /** attempt_completion already accepted this turn. */
  completionSignaled?: boolean;
}

export type TodoGateDecision =
  | { fire: false }
  | { fire: true; reminder: string };

/**
 * Pure TodoGate: block text-only turn end when open todos remain.
 * Caller injects the reminder and continues the loop instead of breaking.
 */
export function evaluateTodoGate(input: TodoGateInput): TodoGateDecision {
  const { policy, state, textOnly, todos, workWasDone, completionSignaled } =
    input;

  if (!policy.todoGate.enabled) return { fire: false };
  if (!textOnly) return { fire: false };
  if (completionSignaled) return { fire: false };
  if (!workWasDone && todos.length === 0) return { fire: false };

  const classified = classifyTodoItems(todos);
  if (classified.open.length === 0) return { fire: false };

  if (state.todoGateFires >= policy.todoGate.maxFiresPerPrompt) {
    return { fire: false };
  }

  state.todoGateFires += 1;
  return {
    fire: true,
    reminder: buildTodoGateReminder(classified.open),
  };
}

export function buildTodoGateReminder(pending: string[]): string {
  const lines = pending
    .slice(0, 12)
    .map((c) => `- ${c}`)
    .join('\n');
  const extra =
    pending.length > 12 ? `\n- …and ${pending.length - 12} more` : '';
  return (
    `You have outstanding todos but ended your turn without a tool call.\n\n` +
    `Pending:\n${lines}${extra}\n\n` +
    `Advance the next pending todo with the appropriate tool call NOW. ` +
    `If you are genuinely blocked (missing credential, denied permission, network unreachable), ` +
    `state the blocker explicitly AND mark the affected todos [x] cancelled via todowrite with a reason, ` +
    `or call attempt_completion explaining the blocker.`
  );
}

/** Format a reminder as a chat system message content string. */
export function systemReminderMessage(body: string): string {
  return wrapReminder(body);
}
