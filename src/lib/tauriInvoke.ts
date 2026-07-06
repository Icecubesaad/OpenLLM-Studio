import { invoke as realInvoke, isTauri as isTauriEnv } from '@tauri-apps/api/core';
import { listen as realListen } from '@tauri-apps/api/event';
import { mockHandlers } from './tauriMock';

export function isTauri(): boolean {
  return isTauriEnv();
}

/**
 * Drop-in replacement for `@tauri-apps/api/core` invoke.
 * In the Tauri app it calls the real Rust backend. In browser dev mode
 * (npm run dev) it routes to in-memory mocks so the UI can be exercised
 * without the backend running.
 */
export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri()) {
    return realInvoke<T>(cmd, args);
  }
  const handler = mockHandlers[cmd];
  if (!handler) {
    // eslint-disable-next-line no-console
    console.warn(`[tauriInvoke] No browser mock for command: ${cmd}`);
    throw new Error(`Command ${cmd} not found`);
  }
  try {
    return (await handler(args ?? {})) as T;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn(`[tauriInvoke] Mock command ${cmd} failed:`, error);
    throw error;
  }
}

export async function listen<T>(event: string, cb: (event: { payload: T }) => void): Promise<() => void> {
  if (isTauri()) {
    return realListen<T>(event, cb);
  }
  // eslint-disable-next-line no-console
  console.log(`[tauriInvoke] No-op mock listener for event: ${event}`);
  return () => {};
}
