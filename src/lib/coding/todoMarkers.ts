/**
 * Canonical todo checklist marker handling.
 *
 * `todowrite` documents three markers: `[x]` done, `[•]` in progress (max one),
 * `[ ]` pending. Models also emit `[-]`, `[.]`, and `[~]` for "in progress".
 *
 * Every consumer (tool parser, reminder builder, plan state, UI cards) must
 * agree on this set. They previously did not: the tool parser only recognised
 * `[ ]` and `[x]`, so a checklist whose continuation lines were all in-progress
 * failed newline detection and collapsed into one garbled todo, while the
 * reminder builder left `[•]` glued to the item text.
 *
 * Pure module — no imports — so it is safe for both UI and agent-loop code.
 */

/** Marker body alternatives, without the surrounding brackets. */
const MARKER_BODY = '(?:x|X|\\u2022|-|\\.|~|\\s)';

/** Matches any checklist marker at the start of a string. */
export const TODO_MARKER_RE = new RegExp(`^\\[${MARKER_BODY}\\]\\s*`);

/** Matches a done marker (`[x]`) at the start of a string. */
export const TODO_DONE_RE = /^\[[xX]\]\s*/;

/** Matches an in-progress marker (`[•]`, `[-]`, `[.]`, `[~]`) at the start. */
export const TODO_IN_PROGRESS_RE = /^\[(?:\u2022|-|\.|~)\]\s*/;

/** True when a raw checklist string uses newline-separated items. */
export const TODO_NEWLINE_ITEM_RE = new RegExp(`\\n\\s*\\[${MARKER_BODY}\\]`);

/** Splits a comma-separated checklist on commas that precede a marker. */
export const TODO_COMMA_SPLIT_RE = new RegExp(`,\\s*(?=\\[${MARKER_BODY}\\])`);

/** Strip any leading checklist marker, returning the bare item text. */
export function stripTodoMarker(item: string): string {
  return item.replace(TODO_MARKER_RE, '').trim();
}

/** True when the item is marked done. */
export function isTodoDone(item: string): boolean {
  return TODO_DONE_RE.test(item.trim());
}

/** True when the item is marked in progress. */
export function isTodoInProgress(item: string): boolean {
  return TODO_IN_PROGRESS_RE.test(item.trim());
}

type StructuredTodo = Record<string, unknown>;

function isStructuredTodo(value: unknown): value is StructuredTodo {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function todoMarkerFrom(value: StructuredTodo): string {
  const marker = typeof value.marker === 'string' ? value.marker.trim().toLowerCase() : '';
  if (marker === 'x' || marker === 'done' || marker === 'completed') return '[x]';
  if (marker === '•' || marker === '-' || marker === '.' || marker === '~' || marker === 'in-progress') return '[•]';

  const status = typeof value.status === 'string' ? value.status.trim().toLowerCase() : '';
  if (['done', 'complete', 'completed'].includes(status)) return '[x]';
  if (['active', 'in-progress', 'in_progress', 'running', 'doing'].includes(status)) return '[•]';
  return '[ ]';
}

function normalizeStructuredTodo(value: StructuredTodo): string | null {
  const text = ['item', 'task', 'text', 'title', 'description']
    .map((key) => value[key])
    .find((candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0);
  if (!text) return null;
  return `${todoMarkerFrom(value)} ${stripTodoMarker(text)}`;
}

/**
 * Normalize the accepted todo tool payloads into the canonical marked strings.
 *
 * Tool schemas request a checklist string, but weaker/structured-output models
 * frequently send a real JSON array or a JSON-encoded array of task objects.
 * Treating that payload as ordinary text created one giant, misleading todo.
 * This shared seam keeps the executor and the persisted-message UI in lockstep.
 */
export function normalizeTodoItems(input: unknown): string[] {
  let value = input;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (/^\[\s*(?:\{|\")/.test(trimmed)) {
      try {
        value = JSON.parse(trimmed);
      } catch {
        // A malformed array-shaped payload is not a valid checklist. Reject it
        // rather than presenting opaque JSON as a single completed task.
        return [];
      }
    } else {
      return (TODO_NEWLINE_ITEM_RE.test(trimmed)
        ? trimmed.split('\n')
        : trimmed.split(TODO_COMMA_SPLIT_RE))
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }

  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === 'string') return item.trim() ? [item.trim()] : [];
    if (!isStructuredTodo(item)) return [];
    const normalized = normalizeStructuredTodo(item);
    return normalized ? [normalized] : [];
  });
}
