import { invoke as realInvoke, isTauri as isTauriEnv } from '@tauri-apps/api/core';
import { listen as realListen } from '@tauri-apps/api/event';
import { mockHandlers } from './tauriMock';
import { waitForWorkspacePin } from './workspacePin';

export function isTauri(): boolean {
  return isTauriEnv();
}

/**
 * Admin commands that the headless host is willing to serve over REST. The
 * server keeps its own allowlists (read and write are separate); these sets
 * only decide which browser calls are eligible for the REST bridge instead of
 * the in-memory mock. A write command is NEVER sent to the read-only route.
 */
const ADMIN_REST_COMMANDS = new Set([
  'verify_audit_chain',
  'intake_list',
  'provider_list',
  'get_usage_stats',
  'list_team_members',
  'passport_metadata',
  'audit_readonly_enabled',
  'evidence_due_list',
  'evidence_retention_get',
]);

/** State-changing admin commands. They require a separate write token. */
const ADMIN_REST_WRITE_COMMANDS = new Set([
  'intake_triage',
  'intake_decide',
  'jit_approve',
  'evidence_schedule_export',
]);

function readStoredSetting(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** localStorage wins so a browser session can point at a different headless host. */
function adminRestEndpoint(): string | null {
  const fromStorage = readStoredSetting('openllm.admin.api');
  if (fromStorage?.trim()) return fromStorage.trim();
  const fromEnv = import.meta.env.VITE_OPENLLM_ADMIN_API;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  return null;
}

/**
 * Writes use a separate endpoint and token so a console that can only read
 * admin data cannot accidentally gain write access. When no explicit write
 * endpoint is configured, derive it from the read endpoint's `/invoke` suffix;
 * the server still enforces its own write-token gate (and fails closed).
 */
function adminRestWriteEndpoint(): string | null {
  const explicit = readStoredSetting('openllm.admin.writeApi');
  if (explicit?.trim()) return explicit.trim();
  const fromEnv = import.meta.env.VITE_OPENLLM_ADMIN_WRITE_API;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  const read = adminRestEndpoint();
  return read ? read.replace(/\/invoke\/?$/, '/write') : null;
}

function adminRestToken(write: boolean): string {
  if (write) {
    const writeToken = readStoredSetting('openllm.admin.writeToken');
    if (writeToken) return writeToken;
    const fromEnv = import.meta.env.VITE_OPENLLM_ADMIN_WRITE_TOKEN;
    if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  }
  return readStoredSetting('openllm.admin.token') ?? '';
}

async function invokeAdminRest<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  write: boolean,
): Promise<T> {
  const endpoint = (write ? adminRestWriteEndpoint() : adminRestEndpoint()) as string;
  const token = adminRestToken(write);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ cmd, args: args ?? {} }),
  });
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 500);
    } catch {
      // A non-JSON or unreadable error body must not hide the status code.
    }
    throw new Error(
      `[tauriInvoke] Admin REST command ${cmd} failed (${response.status})` +
        (detail ? `: ${detail}` : ''),
    );
  }
  return (await response.json()) as T;
}

/**
 * Drop-in replacement for `@tauri-apps/api/core` invoke.
 * In the Tauri app it calls the real Rust backend. In browser dev mode
 * (npm run dev) it routes to in-memory mocks so the UI can be exercised
 * without the backend running. When an admin REST endpoint is configured,
 * allowlisted admin commands go to that endpoint instead of the mock;
 * state-changing commands use the separate write endpoint and token.
 */
async function invokeUnpinnedImpl<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri()) {
    return realInvoke<T>(cmd, args);
  }
  if (ADMIN_REST_WRITE_COMMANDS.has(cmd) && adminRestWriteEndpoint()) {
    return invokeAdminRest<T>(cmd, args, true);
  }
  if (ADMIN_REST_COMMANDS.has(cmd) && adminRestEndpoint()) {
    return invokeAdminRest<T>(cmd, args, false);
  }
  // Browser/E2E observability: record every mocked invoke so tests can assert
  // the exact IPC contract (arg names, promotion artifacts, scopes) without
  // reaching into individual mock handlers.
  const recorder = (globalThis as unknown as Record<string, unknown>)['__OPENLLM_MOCK_CALLS__'];
  const handler = mockHandlers[cmd];
  if (!handler) {
    // eslint-disable-next-line no-console
    console.warn(`[tauriInvoke] No browser mock for command: ${cmd}`);
    throw new Error(`Command ${cmd} not found`);
  }
  try {
    const result = await handler(args ?? {});
    if (Array.isArray(recorder)) {
      recorder.push({ cmd, args: args ?? {}, result });
    }
    return result as T;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn(`[tauriInvoke] Mock command ${cmd} failed:`, error);
    throw error;
  }
}

/** Invoke a command without waiting for the pin queue. Only workspace pin
 * commands themselves should use this entry point. */
export async function invokeUnpinned<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return invokeUnpinnedImpl<T>(cmd, args);
}

export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (cmd !== 'set_workspace_root' && cmd !== 'clear_workspace_root' && cmd !== 'sandbox_apply') {
    // A failed pin transition settles the queue but must never reject guarded
    // IPC forever. `waitForWorkspacePin` already swallows that rejection; the
    // extra catch keeps this call site safe even if that guarantee changes.
    // The pin failure is surfaced separately via the store's workspaceError.
    await waitForWorkspacePin().catch(() => {});
  }
  return invokeUnpinnedImpl<T>(cmd, args);
}

export async function listen<T>(event: string, cb: (event: { payload: T }) => void): Promise<() => void> {
  if (isTauri()) {
    return realListen<T>(event, cb);
  }
  // eslint-disable-next-line no-console
  console.log(`[tauriInvoke] No-op mock listener for event: ${event}`);
  return () => {};
}
