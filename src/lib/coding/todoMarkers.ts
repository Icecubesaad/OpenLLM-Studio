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
