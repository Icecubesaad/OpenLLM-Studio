import { invoke } from './tauriInvoke';

export interface UpdateInfo {
  version: string;
  body?: string;
  date?: string;
}

export type UpdateCheckResult =
  | { status: 'update-available'; update: UpdateInfo }
  | { status: 'up-to-date' }
  | { status: 'unconfigured'; reason?: string }
  | { status: 'error'; message: string };

/**
 * Check for a new release through the tauri-plugin-updater backend.
 *
 * The updater is only functional once a real signing public key and update
 * endpoints are configured in src-tauri/tauri.conf.json (plugins.updater).
 * Until then the command rejects and we report "unconfigured" instead of
 * crashing the settings page.
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  try {
    const { APP_VERSION } = await import('./release');
    const result = (await invoke('plugin:updater|check', {
      currentVersion: APP_VERSION,
    })) as { version?: string; body?: string; date?: string } | null;

    if (!result?.version) {
      return { status: 'up-to-date' };
    }
    return {
      status: 'update-available',
      update: {
        version: result.version,
        body: result.body,
        date: result.date,
      },
    };
  } catch (err) {
    // Until a real signing key + endpoint are configured, every failure is
    // effectively "not configured" (the placeholder endpoint can't resolve
    // and the empty pubkey fails signature parsing). Report it as such so
    // users see the honest state instead of a scary error string.
    return { status: 'unconfigured', reason: String(err) };
  }
}

/** Ask the updater plugin to install the checked-for update. */
export async function installUpdate(): Promise<void> {
  await invoke('plugin:updater|install');
}

/** Read the crash/panic log tail for diagnostics. */
export async function getCrashLog(maxLines = 200): Promise<string> {
  try {
    return await invoke<string>('get_crash_log', { maxLines });
  } catch {
    return 'No crash log available.';
  }
}
