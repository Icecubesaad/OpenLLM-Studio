import { mockHandlers } from './tauriMock';

type Callback = (payload: unknown) => void;

/**
 * Browser-only (`npm run dev`) stand-in for the Tauri IPC bridge. Modules that
 * import `@tauri-apps/api/core` or `/event` directly would otherwise throw on
 * `window.__TAURI_INTERNALS__`; this routes them to the same mocks the
 * `tauriInvoke` wrapper uses. Never installed inside the real app.
 */
export function installTauriBrowserShim(): void {
  const w = window as unknown as Record<string, unknown>;
  if (w.__TAURI_INTERNALS__ || w.isTauri) return;

  const callbacks = new Map<number, Callback>();
  let nextId = 1;

  w.__TAURI_INTERNALS__ = {
    transformCallback(cb: Callback | undefined, once?: boolean) {
      const id = nextId++;
      callbacks.set(id, (payload) => {
        if (once) callbacks.delete(id);
        cb?.(payload);
      });
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    convertFileSrc: (path: string) => path,
    async invoke(cmd: string, args?: Record<string, unknown>) {
      if (cmd.startsWith('plugin:event|')) return cmd.endsWith('|listen') ? nextId++ : null;
      const handler = mockHandlers[cmd];
      if (!handler) throw new Error(`Command ${cmd} not found`);
      return handler(args ?? {});
    },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}
