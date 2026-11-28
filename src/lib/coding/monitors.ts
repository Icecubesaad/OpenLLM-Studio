/**
 * Lightweight background monitor helpers (Grok Build `monitor` tool approx).
 *
 * Grok streams each stdout line as a chat notification. We approximate with:
 *  1. `monitor` tool → start_process under a `monitor-…` id
 *  2. Metadata registry on the ToolExecutor
 *  3. Between-turn drain via read_process_output → `<system-reminder>` events
 *
 * No dedicated PTY pipeline / rate limiter — keep volume low by instructing
 * the model to filter in the monitor command itself.
 */

export const MONITOR_ID_PREFIX = 'monitor-';

export const DEFAULT_MONITOR_TIMEOUT_MS = 36_000_000; // 10h
export const MAX_MONITOR_TIMEOUT_MS = 36_000_000;
export const MAX_MONITOR_EVENT_CHARS = 3_000;
export const MAX_MONITOR_EVENTS_PER_DRAIN = 8;

export interface MonitorRecord {
  id: string;
  command: string;
  description: string;
  persistent: boolean;
  /** 0 when persistent (no deadline). */
  timeoutMs: number;
  startedAt: number;
  /** Cumulative output already surfaced to the model. */
  surfacedChars: number;
  /** True after exit was reported to the model. */
  completedNotified: boolean;
}

export interface MonitorStartInput {
  command: string;
  description: string;
  timeoutMs?: number | null;
  persistent?: boolean;
}

export interface MonitorStartResult {
  ok: true;
  id: string;
  timeoutMs: number;
  persistent: boolean;
  message: string;
}

export interface MonitorStartError {
  ok: false;
  error: string;
}

/** Validate and normalize monitor args (pure). */
export function validateMonitorInput(
  input: MonitorStartInput,
): { ok: true; timeoutMs: number; persistent: boolean } | { ok: false; error: string } {
  const command = (input.command || '').trim();
  const description = (input.description || '').trim();
  if (!command) {
    return { ok: false, error: 'monitor requires a non-empty "command".' };
  }
  if (!description) {
    return { ok: false, error: 'monitor requires a non-empty "description".' };
  }

  const persistent = Boolean(input.persistent);
  let timeoutMs =
    input.timeoutMs == null || Number.isNaN(Number(input.timeoutMs))
      ? DEFAULT_MONITOR_TIMEOUT_MS
      : Math.floor(Number(input.timeoutMs));

  if (persistent) {
    timeoutMs = 0;
  } else if (timeoutMs > MAX_MONITOR_TIMEOUT_MS) {
    return {
      ok: false,
      error: `timeout_ms exceeds max ${MAX_MONITOR_TIMEOUT_MS}ms; set persistent:true for session-length watches.`,
    };
  } else if (timeoutMs < 0) {
    timeoutMs = DEFAULT_MONITOR_TIMEOUT_MS;
  }

  return { ok: true, timeoutMs, persistent };
}

/** Build a stable process id from description + counter. */
export function makeMonitorId(description: string, seq: number): string {
  const slug = description
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'watch';
  return `${MONITOR_ID_PREFIX}${slug}-${seq}`;
}

export function isMonitorId(id: string): boolean {
  return id.startsWith(MONITOR_ID_PREFIX);
}

export function formatMonitorStartMessage(rec: MonitorRecord): string {
  const timeoutLabel =
    rec.persistent || rec.timeoutMs === 0
      ? 'persistent (until kill_process or session end)'
      : `${rec.timeoutMs}ms`;
  return (
    `Started background monitor: ${rec.id}\n` +
    `Description: ${rec.description}\n` +
    `Command: ${rec.command}\n` +
    `Timeout: ${timeoutLabel}\n` +
    `Keep working — new stdout lines arrive as system reminders between turns.\n` +
    `Use read_process_output("${rec.id}") for a full buffer, kill_process("${rec.id}") to stop.`
  );
}

/**
 * Extract new event text from process output relative to already-surfaced length.
 * Returns truncated event bodies suitable for reminders.
 */
export function extractMonitorEvents(
  fullOutput: string,
  alreadySurfaced: number,
): { events: string[]; newSurfaced: number; exited: boolean; exitHint?: string } {
  const running = fullOutput.includes('[running]');
  // Strip status tags for event body.
  let body = fullOutput
    .replace(/\[running\][^\n]*/g, '')
    .replace(/\[exit[^\]]*\]/g, '')
    .trimEnd();

  // Process tools often prepend status; take only the new suffix.
  const sliceFrom = Math.min(alreadySurfaced, body.length);
  const fresh = body.slice(sliceFrom);
  const newSurfaced = body.length;

  const lines = fresh
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  const events: string[] = [];
  if (lines.length > 0) {
    // Batch lines into a few events to avoid flooding the transcript.
    const batchSize = Math.max(1, Math.ceil(lines.length / MAX_MONITOR_EVENTS_PER_DRAIN));
    for (let i = 0; i < lines.length && events.length < MAX_MONITOR_EVENTS_PER_DRAIN; i += batchSize) {
      const chunk = lines.slice(i, i + batchSize).join('\n');
      events.push(
        chunk.length > MAX_MONITOR_EVENT_CHARS
          ? `${chunk.slice(0, MAX_MONITOR_EVENT_CHARS)}…`
          : chunk,
      );
    }
  }

  let exited = !running && /\[exit/i.test(fullOutput);
  // Also treat empty non-running output after prior surface as exit.
  if (!running && !fullOutput.includes('[running]') && /exit/i.test(fullOutput)) {
    exited = true;
  }
  const exitMatch = fullOutput.match(/\[exit[^\]]*\]/i);
  return {
    events,
    newSurfaced,
    exited,
    exitHint: exitMatch?.[0],
  };
}

export function formatMonitorEventReminder(
  rec: MonitorRecord,
  eventBody: string,
): string {
  return (
    `Monitor "${rec.description}" (${rec.id}) event:\n${eventBody}`
  );
}

export function formatMonitorExitReminder(
  rec: MonitorRecord,
  exitHint?: string,
): string {
  return (
    `Monitor "${rec.description}" (${rec.id}) ended` +
    (exitHint ? ` ${exitHint}` : '') +
    `. Use read_process_output("${rec.id}") for full output if needed.`
  );
}

export function formatMonitorTimeoutReminder(rec: MonitorRecord): string {
  return (
    `Monitor "${rec.description}" (${rec.id}) hit its timeout (${rec.timeoutMs}ms). ` +
    `Consider kill_process("${rec.id}") or start a new monitor with persistent:true.`
  );
}

/** True when a non-persistent monitor has exceeded its deadline. */
export function isMonitorTimedOut(rec: MonitorRecord, now = Date.now()): boolean {
  if (rec.persistent || rec.timeoutMs <= 0) return false;
  return now - rec.startedAt >= rec.timeoutMs;
}
