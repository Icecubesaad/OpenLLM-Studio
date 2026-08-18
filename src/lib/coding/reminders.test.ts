import { describe, it, expect } from 'vitest';
import {
  wrapReminder,
  formatWithReminders,
  classifyTodoItems,
  createReminderRunState,
  evaluateTodoNudge,
  evaluateTodoGate,
  DEFAULT_REMINDER_POLICY,
  DEFAULT_TODO_NUDGE_THRESHOLD,
} from './reminders';

describe('wrapReminder', () => {
  it('wraps text in system-reminder tags', () => {
    const out = wrapReminder('hello');
    expect(out).toBe('<system-reminder>\nhello\n</system-reminder>');
  });

  it('escapes closing tags in body', () => {
    const out = wrapReminder('a</system-reminder>b');
    expect(out).toContain('<\\/system-reminder>');
  });
});

describe('formatWithReminders', () => {
  it('appends wrapped reminders', () => {
    const out = formatWithReminders('output', ['nudge']);
    expect(out).toContain('output');
    expect(out).toContain('<system-reminder>');
    expect(out).toContain('nudge');
  });

  it('returns output unchanged when empty', () => {
    expect(formatWithReminders('only', [])).toBe('only');
  });
});

describe('classifyTodoItems', () => {
  it('splits pending and completed', () => {
    const c = classifyTodoItems(['[x] done', '[ ] open', 'bare open']);
    expect(c.completed).toEqual(['done']);
    expect(c.pending).toEqual(['open', 'bare open']);
    expect(c.open).toEqual(['open', 'bare open']);
  });

  it('tracks and strips the in-progress marker before pending todos', () => {
    const c = classifyTodoItems(['[x] research', '[•] implement', '[ ] verify']);
    expect(c.completed).toEqual(['research']);
    expect(c.inProgress).toEqual(['implement']);
    expect(c.pending).toEqual(['verify']);
    expect(c.open).toEqual(['implement', 'verify']);
  });
});

describe('evaluateTodoNudge', () => {
  it('does not fire before threshold', () => {
    const state = createReminderRunState();
    for (let i = 1; i < DEFAULT_TODO_NUDGE_THRESHOLD; i++) {
      const d = evaluateTodoNudge({
        policy: DEFAULT_REMINDER_POLICY,
        state,
        step: i,
        hadToolCalls: true,
        calledTodoWrite: false,
        todos: [],
      });
      expect(d.fire).toBe(false);
    }
  });

  it('fires after threshold without todowrite', () => {
    const state = createReminderRunState();
    let last: ReturnType<typeof evaluateTodoNudge> = { fire: false };
    for (let i = 1; i <= DEFAULT_TODO_NUDGE_THRESHOLD; i++) {
      last = evaluateTodoNudge({
        policy: DEFAULT_REMINDER_POLICY,
        state,
        step: i,
        hadToolCalls: true,
        calledTodoWrite: false,
        todos: [],
      });
    }
    expect(last.fire).toBe(true);
    if (last.fire) {
      expect(last.reminder).toMatch(/todowrite/i);
    }
  });

  it('resets on todowrite', () => {
    const state = createReminderRunState(true);
    for (let i = 1; i <= 5; i++) {
      evaluateTodoNudge({
        policy: DEFAULT_REMINDER_POLICY,
        state,
        step: i,
        hadToolCalls: true,
        calledTodoWrite: false,
        todos: ['[ ] a'],
      });
    }
    const reset = evaluateTodoNudge({
      policy: DEFAULT_REMINDER_POLICY,
      state,
      step: 6,
      hadToolCalls: true,
      calledTodoWrite: true,
      todos: ['[x] a'],
    });
    expect(reset.fire).toBe(false);
    expect(state.stepsSinceTodoWrite).toBe(0);
  });

  it('includes open todos in reminder body', () => {
    const state = createReminderRunState(true);
    state.stepsSinceTodoWrite = DEFAULT_TODO_NUDGE_THRESHOLD - 1;
    const d = evaluateTodoNudge({
      policy: DEFAULT_REMINDER_POLICY,
      state,
      step: 20,
      hadToolCalls: true,
      calledTodoWrite: false,
      todos: ['[ ] fix login', '[ ] add tests'],
    });
    expect(d.fire).toBe(true);
    if (d.fire) {
      expect(d.reminder).toContain('fix login');
      expect(d.reminder).toContain('add tests');
    }
  });
});

describe('evaluateTodoGate', () => {
  it('fires on text-only with open todos and work done', () => {
    const state = createReminderRunState(true);
    const d = evaluateTodoGate({
      policy: DEFAULT_REMINDER_POLICY,
      state,
      textOnly: true,
      todos: ['[ ] still open'],
      workWasDone: true,
    });
    expect(d.fire).toBe(true);
    if (d.fire) {
      expect(d.reminder).toContain('still open');
      expect(d.reminder).toMatch(/tool call/i);
    }
    expect(state.todoGateFires).toBe(1);
  });

  it('does not fire when all todos complete', () => {
    const state = createReminderRunState(true);
    const d = evaluateTodoGate({
      policy: DEFAULT_REMINDER_POLICY,
      state,
      textOnly: true,
      todos: ['[x] done'],
      workWasDone: true,
    });
    expect(d.fire).toBe(false);
  });

  it('respects max fires cap', () => {
    const state = createReminderRunState(true);
    const policy = {
      ...DEFAULT_REMINDER_POLICY,
      todoGate: { enabled: true, maxFiresPerPrompt: 1 },
    };
    const first = evaluateTodoGate({
      policy,
      state,
      textOnly: true,
      todos: ['[ ] a'],
      workWasDone: true,
    });
    const second = evaluateTodoGate({
      policy,
      state,
      textOnly: true,
      todos: ['[ ] a'],
      workWasDone: true,
    });
    expect(first.fire).toBe(true);
    expect(second.fire).toBe(false);
  });

  it('skips when completion already signaled', () => {
    const state = createReminderRunState(true);
    const d = evaluateTodoGate({
      policy: DEFAULT_REMINDER_POLICY,
      state,
      textOnly: true,
      todos: ['[ ] a'],
      workWasDone: true,
      completionSignaled: true,
    });
    expect(d.fire).toBe(false);
  });
});
