import { invoke as coreInvoke } from '@tauri-apps/api/core';
import { invoke as bridgedInvoke } from '../../lib/tauriInvoke';

/**
 * Team audit IPC. Real builds (desktop, headless web, E2E) always go through
 * tauriInvoke, which owns the admin REST bridge and the browser mocks.
 *
 * Vitest stubs the raw core IPC in src/test/setup.ts for the audit-log view's
 * contract tests; keep that seam under `MODE === 'test'` so those tests do not
 * need to know about the bridge. Vite folds this branch away in real builds.
 */
export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (import.meta.env.MODE === 'test') {
    return coreInvoke<T>(cmd, args);
  }
  return bridgedInvoke<T>(cmd, args);
}
