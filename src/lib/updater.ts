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

export interface CrashReportResult {
  reportId: string;
  written: boolean;
  path: string | null;
  uploaded: boolean;
  error: string | null;
}

/**
 * Send a crash report to the P0-3 sink (report_crash Rust command).
 *
 * The Rust side persists a sanitized copy locally and, when a sink URL is
 * configured (OPENLLM_CRASH_REPORT_URL or enterprise_config), uploads it.
 * This wrapper must NEVER throw — the ErrorBoundary / global listeners that
 * call it are already in a failure state; a rejected promise would just be
 * noise. Failures are returned as { ok: false } for the UI to show.
 */
export async function sendCrashReport(context: string): Promise<
  ({ ok: true } & CrashReportResult) | { ok: false; message: string }
> {
  try {
    const result = await invoke<CrashReportResult>('report_crash', {
      // Cap the context so a pathological error string cannot bloat the
      // report or the upload payload.
      context: context.slice(0, 2000),
    });
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
