import { invoke } from '../tauriInvoke';
import { listen } from '@tauri-apps/api/event';

export type ShellType = 'PowerShell' | 'Cmd' | 'GitBash' | 'Bash' | 'Zsh' | 'Sh';

export interface TerminalOutput {
  id: string;
  data: string;
}

export interface TerminalExit {
  id: string;
}

/** Create a new terminal session */
export async function terminalCreate(
  id: string,
  cwd: string,
  workspaceRoot: string,
  shellType?: ShellType,
): Promise<void> {
  return await invoke<void>('terminal_create', {
    id,
    cwd,
    workspaceRoot,
    shellType: shellType || null,
  });
}

/** Write data (keystrokes) to a terminal session */
export async function terminalWrite(id: string, data: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('terminal_write', { id, data, workspaceRoot });
}

/** Resize a terminal session */
export async function terminalResize(
  id: string,
  cols: number,
  rows: number,
  workspaceRoot: string,
): Promise<void> {
  return await invoke<void>('terminal_resize', { id, cols, rows, workspaceRoot });
}

/** List available shell types */
export function getAvailableShells(): { id: ShellType; label: string }[] {
  const platform = navigator.platform.toLowerCase();
  const userAgent = navigator.userAgent.toLowerCase();
  const isWindows = platform.includes('win') || userAgent.includes('windows');
  const isMac = platform.includes('mac') || userAgent.includes('mac os');

  if (isWindows) {
    return [
      { id: 'PowerShell', label: 'PowerShell' },
      { id: 'Cmd', label: 'Command Prompt' },
      { id: 'GitBash', label: 'Git Bash' },
    ];
  }

  if (isMac) {
    return [
      { id: 'Zsh', label: 'Zsh' },
      { id: 'Bash', label: 'Bash' },
      { id: 'Sh', label: 'sh' },
    ];
  }

  return [
    { id: 'Bash', label: 'Bash' },
    { id: 'Zsh', label: 'Zsh' },
    { id: 'Sh', label: 'sh' },
  ];
}

export function getDefaultShell(): ShellType {
  return getAvailableShells()[0]?.id || 'Sh';
}

/** Kill a terminal session */
export async function terminalKill(id: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('terminal_kill', { id, workspaceRoot });
}

/** Write data to the active terminal (used by agent to show commands) */
export async function terminalWriteToActive(data: string, workspaceRoot: string): Promise<void> {
  // Find the most recently created terminal's ID from the bus handlers
  const ids = Array.from(outputHandlers.keys());
  if (ids.length === 0) return;
  const activeId = ids[ids.length - 1];
  return await invoke<void>('terminal_write', { id: activeId, data, workspaceRoot });
}

/** Run a command and return the output (used by the agent) */
export interface CommandOutput {
  run_id: string;
  stdout: string;
  stderr: string;
  exit_code: number;
  timed_out: boolean;
  elapsed_secs: number;
  truncated: boolean;
}

export interface CommandOutputEvent {
  run_id: string;
  stdout_chunk: string | null;
  stderr_chunk: string | null;
}

export interface CommandStatusEvent {
  run_id: string;
  elapsed_secs: number;
  still_running: boolean;
}

export interface CommandExitEvent {
  run_id: string;
  exit_code: number;
  timed_out: boolean;
  elapsed_secs: number;
}

export async function terminalRunCommand(command: string, cwd: string, maxTimeSecs?: number): Promise<CommandOutput> {
  const output = await invoke<CommandOutput>('terminal_run_command', { command, cwd, maxTimeSecs: maxTimeSecs ?? null });
  // A shell command may mutate files without going through the typed file
  // wrappers. Invalidate retrieval after every completed command; reads are
  // cheap and this prevents stale search results after arbitrary tooling.
  try {
    const { invalidateHybridIndex } = await import('./hybridIndex');
    invalidateHybridIndex();
  } catch {
    // Cache maintenance must not turn a successful command into a failure.
  }
  return output;
}

/** Subscribe to stdout/stderr chunks emitted while a command runs. */
export function listenToCommandOutput(callback: (event: CommandOutputEvent) => void): Promise<() => void> {
  return listen<CommandOutputEvent>('command-output', (event) => callback(event.payload));
}

/** Subscribe to status heartbeats emitted while a command runs. */
export function listenToCommandStatus(callback: (event: CommandStatusEvent) => void): Promise<() => void> {
  return listen<CommandStatusEvent>('command-status', (event) => callback(event.payload));
}

/** Subscribe to the final event emitted when a command finishes or times out. */
export function listenToCommandExit(callback: (event: CommandExitEvent) => void): Promise<() => void> {
  return listen<CommandExitEvent>('command-exit', (event) => callback(event.payload));
}

// ── Background process management ─────────────────────────────────────────

/** Start a background process and return immediately. */
export async function terminalStartProcess(
  id: string,
  command: string,
  cwd: string,
  workspaceRoot: string,
  capability?: string,
): Promise<string> {
  return await invoke<string>('terminal_start_process', {
    id,
    command,
    workspaceRoot,
    cwd,
    capability: capability ?? null,
  });
}

/** Kill all background processes owned by a backend-issued capability. */
export async function terminalKillOwnedProcesses(capability: string, workspaceRoot: string): Promise<number> {
  return await invoke<number>('terminal_kill_owned_processes', { capability, workspaceRoot });
}

/** Read buffered output from a background process since the last call. */
export async function terminalReadProcessOutput(id: string, workspaceRoot: string, capability: string): Promise<string> {
  return await invoke<string>('terminal_read_process_output', {
    id,
    workspaceRoot,
    capability,
  });
}

/** Kill a background process. */
export async function terminalKillProcess(id: string, workspaceRoot: string, capability: string): Promise<void> {
  return await invoke<void>('terminal_kill_process', {
    id,
    workspaceRoot,
    capability,
  });
}

/** List IDs of all running background processes. */
export async function terminalListProcesses(workspaceRoot: string, capability: string): Promise<string[]> {
  return await invoke<string[]>('terminal_list_processes', {
    workspaceRoot,
    capability,
  });
}

/**
 * Module-level terminal event bus.
 *
 * Sets up Tauri event listeners exactly ONCE (immune to React StrictMode
 * double-mount).  Terminal components register/unregister handlers by ID.
 */
const outputHandlers = new Map<string, (data: string) => void>();
const exitHandlers = new Map<string, () => void>();
let busInitialized = false;

function initTerminalBus() {
  if (busInitialized) return;
  busInitialized = true;

  listen<TerminalOutput>('terminal-output', (event) => {
    const handler = outputHandlers.get(event.payload.id);
    if (handler) handler(event.payload.data);
  }).catch(console.error);

  listen<TerminalExit>('terminal-exit', (event) => {
    const handler = exitHandlers.get(event.payload.id);
    if (handler) handler();
  }).catch(console.error);
}

/** Register a handler for a terminal's output. Call once per terminal. */
export function registerTerminalOutput(id: string, handler: (data: string) => void) {
  initTerminalBus();
  outputHandlers.set(id, handler);
}

/** Unregister a terminal's output handler (on close/dispose). */
export function unregisterTerminalOutput(id: string) {
  outputHandlers.delete(id);
}

/** Register a handler for a terminal's exit. */
export function registerTerminalExit(id: string, handler: () => void) {
  initTerminalBus();
  exitHandlers.set(id, handler);
}

/** Unregister a terminal's exit handler. */
export function unregisterTerminalExit(id: string) {
  exitHandlers.delete(id);
}
