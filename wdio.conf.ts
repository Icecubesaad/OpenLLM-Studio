import type { Options } from '@wdio/types';
import { spawn, execSync, type ChildProcessWithoutNullStreams } from 'child_process';
import net from 'node:net';
import path from 'node:path';

let viteProcess: ChildProcessWithoutNullStreams | undefined;

/** Port the e2e suite owns exclusively (never the user's dev server port). */
const VITE_PORT = 5199;

function killPid(pid: number): void {
  try {
    execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
  } catch {
    // Already gone.
  }
}

/** Kill whatever holds VITE_PORT (a stale Vite from an aborted run). */
function freePort(port: number): void {
  try {
    const out = execSync(`netstat -ano | findstr :${port} | findstr LISTENING`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pids = new Set<number>();
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().split(/\s+/).pop();
      if (m && /^\d+$/.test(m)) pids.add(Number(m));
    }
    for (const pid of pids) killPid(pid);
  } catch {
    // Nothing listening on the port.
  }
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.once('connect', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => resolve(true));
  });
}

export const config: Options.Testrunner = {
  runner: 'local',
  specs: ['./e2e/**/*.spec.ts'],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      browserName: 'chrome',
      'goog:chromeOptions': {
        args: ['--headless=new', '--disable-gpu', '--window-size=1440,1000'],
      },
    },
  ],
  logLevel: 'info',
  bail: 0,
  baseUrl: `http://127.0.0.1:${VITE_PORT}`,
  waitforTimeout: 10000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 3,
  framework: 'mocha',
  reporters: ['spec'],
  onPrepare: async () => {
    // A stale Vite from an aborted run keeps serving and makes new runs attach
    // to an old, half-dead server. Free the port before spawning ours.
    freePort(VITE_PORT);
    if (!(await isPortFree(VITE_PORT))) {
      throw new Error(`Port ${VITE_PORT} is still occupied after cleanup`);
    }
    // Spawn the Vite binary directly (not `npm run dev`): killing the npm
    // wrapper on Windows leaves the actual node/vite child alive on the port.
    // require.resolve is blocked by vite's package `exports` map, so use the
    // .bin shim (a real node script on both platforms).
    const viteCmd = path.join(process.cwd(), 'node_modules', '.bin',
      process.platform === 'win32' ? 'vite.cmd' : 'vite');
    viteProcess = spawn(viteCmd, ['--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort', 'true'], {
      cwd: process.cwd(),
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });

    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${VITE_PORT}`);
        if (response.ok) break;
      } catch {
        // Vite is still booting.
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for Vite dev server on http://127.0.0.1:${VITE_PORT}`);
    }

    // Warm the transform cache: the first browser load on a cold cache has to
    // transform the entire module graph, which on a slow disk can take longer
    // than the test timeout and looks like a boot flake. Fetching the entry
    // (and its heavy deps) up front makes the first page load fast.
    const warmModules = [
      '/src/main.tsx',
      '/src/App.tsx',
      '/src/pages/LandingPage.tsx',
      '/src/pages/ChatPage.tsx',
      '/src/pages/SettingsPage.tsx',
      '/src/pages/ModelLibraryPage.tsx',
      '/src/pages/CodingPage.tsx',
      '/src/lib/tauri.ts',
      '/src/lib/tauriInvoke.ts',
    ];
    for (const mod of warmModules) {
      try {
        await fetch(`http://127.0.0.1:${VITE_PORT}${mod}`);
      } catch {
        // Non-fatal: the browser will transform it on demand.
      }
    }
  },
  before: async () => {
    // Inject a minimal Tauri backend mock so the frontend can boot in a
    // plain browser (the wdio harness does not run the Rust backend).
    await browser.addInitScript(() => {
      const handlers: Record<string, (...args: unknown[]) => unknown> = {
        check_ollama_health: () => ({ version: '0.0.0' }),
        list_models: () => [
          {
            name: 'llama3.2:3b',
            model: 'llama3.2:3b',
            size: 1984938222,
            digest: 'mock-digest',
            details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
            modified_at: new Date().toISOString(),
          },
        ],
        detect_hardware: () => ({
          cpu_name: 'Mock CPU',
          cpu_cores: 8,
          ram_gb: 32,
          gpu_name: 'Mock GPU',
          gpu_count: 1,
          vram_gb: 16,
          is_shared_memory: false,
        }),
        get_recommended_binary: () => 'Cpu',
        get_binary_statuses: () => [{ installed: true, version: '0.0.0', path: '/dev/null' }],
        'plugin:event|listen': () => 'mock-event-id',
        'plugin:event|unlisten': () => undefined,
        list_projects: () => [],
        list_agent_sessions: () => [],
        get_conversations: () => [],
        get_messages: () => [],
        get_settings: () => ({}),
        get_app_settings: () => ({}),
        get_optimization_settings: () => ({}),
        get_user_profile: () => ({}),
        get_proxy_settings: () => ({ http_proxy: '', https_proxy: '', no_proxy: '' }),
        get_external_model_paths: () => [],
        get_models_root_path: () => '',
        get_db_path: () => './openllm_studio.db',
        // App.tsx only leaves the BootScreen when db_vitals reports ok, so
        // without this handler no navigation CTA ever mounts. Mirror every
        // field of App.tsx's DbVitals interface (nothing reads a real value).
        db_vitals: () => ({
          ok: true,
          open_ms: 0,
          schema_ms: 0,
          write_ms: 0,
          total_ms: 0,
          journal_mode: 'wal',
          user_version: 0,
          agent_sessions: 0,
          agent_messages: 0,
          error: null,
        }),
        create_conversation: (args: Record<string, unknown> | undefined) => ({
          id: `conv-${Date.now()}`,
          title: 'New Chat',
          model_name: args?.modelName ?? '',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
        update_conversation: (args: Record<string, unknown> | undefined) => ({
          id: args?.id ?? `conv-${Date.now()}`,
          title: args?.title ?? 'New Chat',
          model_name: args?.modelName ?? '',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
        send_chat_message: () => 'Mock assistant reply',
        save_message: () => ({}),
        save_message_with_id: () => ({}),
        update_message: () => ({}),
        delete_message: () => undefined,
        delete_conversation: () => undefined,
        create_agent_session: () => ({
          id: `session-${Date.now()}`,
          title: 'New Chat',
          model_name: '',
          workspace_root: '/workspace',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
        upsert_project: () => undefined,
        rename_agent_session: () => undefined,
        delete_agent_session: () => undefined,
        run_git_command: () => 'main',
        open_folder_dialog: () => null,
        get_recent_projects: () => [],
        read_workspace_file: () => '',
        search_code: () => [],
        glob_search: () => [],
        lsp_document_symbols: () => [],
        lsp_workspace_symbols: () => [],
      };

      const internals = {
        invoke: async (cmd: string, args?: Record<string, unknown>) => {
          const handler = handlers[cmd];
          if (handler) {
            return handler(args);
          }
          // Safe defaults for unknown commands
          if (cmd.includes('list') || cmd.includes('search') || cmd.includes('glob')) return [];
          if (cmd.includes('get') || cmd.includes('read')) return {};
          return undefined;
        },
        transformCallback: (cb: unknown) => {
          if (typeof cb === 'function') {
            return 'mock-cb-id';
          }
          return String(cb);
        },
        unregisterCallback: () => undefined,
        convertFileSrc: (src: string) => src,
        metadata: {},
      };

      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = internals;
      (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: () => undefined,
      };

      if (!('randomUUID' in crypto)) {
        (crypto as unknown as Record<string, unknown>).randomUUID = () =>
          'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            const v = c === 'x' ? r : (r & 0x3) | 0x8;
            return v.toString(16);
          });
      }

      // Simulate a returning user. App.tsx shows the first-run onboarding
      // overlay whenever the DB path resolves and this flag is unset. A fresh
      // Chrome profile has empty localStorage, so without this seed the
      // overlay mounts over the landing page and intercepts every click on
      // the "Chat without a project" CTA — which is what navigateTo() does to
      // enter the app shell. The specs target post-onboarding state, so seed
      // the flag the app itself writes in markOnboardingDone(). Specs that
      // deliberately start from first-run set the sessionStorage marker below
      // and manage the flag themselves.
      try {
        if (sessionStorage.getItem('e2e-skip-onboarding-seed') !== '1') {
          localStorage.setItem('openllm-onboarding-v1', 'done');
        }
      } catch {
        // localStorage unavailable (e.g. opaque origin) — nothing to seed.
      }
    });

    // Navigate without waiting for the load event: the SPA boot is slow on a
    // cold Vite cache and BiDi navigation with wait:'complete' times out under
    // load. Specs poll with waitForExist/waitForDisplayed instead.
    await browser.url('/', { wait: 'none' });
  },
  onComplete: () => {
    if (viteProcess?.pid) {
      killPid(viteProcess.pid); // Kill the whole tree so no child holds the port.
    }
  },
  mochaOpts: {
    ui: 'bdd',
    // Cold Vite transforms plus a reload inside one case can exceed two
    // minutes on a loaded worker; keep the per-test budget above the waits.
    timeout: 180000,
  },
};
