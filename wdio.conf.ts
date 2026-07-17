import type { Options } from '@wdio/types';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';

let viteProcess: ChildProcessWithoutNullStreams | undefined;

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
  baseUrl: 'http://127.0.0.1:5173',
  waitforTimeout: 10000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 3,
  framework: 'mocha',
  reporters: ['spec'],
  onPrepare: async () => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    viteProcess = spawn(npm, ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort', 'false'], {
      cwd: process.cwd(),
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch('http://127.0.0.1:5173');
        if (response.ok) return;
      } catch {
        // Vite is still booting.
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('Timed out waiting for Vite dev server on http://127.0.0.1:5173');
  },
  before: async () => {
    // Inject a minimal Tauri backend mock so the frontend can boot in a
    // plain browser (the wdio harness does not run the Rust backend).
    await browser.addInitScript(() => {
      const handlers: Record<string, (...args: unknown[]) => unknown> = {
        check_ollama_health: () => ({ version: '0.0.0' }),
        list_models: () => [],
        detect_hardware: () => ({}),
        get_recommended_binary: () => 'Cpu',
        get_binary_statuses: () => [{ installed: true, version: '0.0.0', path: '/dev/null' }],
        'plugin:event|listen': () => 'mock-event-id',
        'plugin:event|unlisten': () => undefined,
        list_projects: () => [],
        list_agent_sessions: () => [],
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
    });

    await browser.url('/');
  },
  onComplete: () => {
    viteProcess?.kill();
  },
  mochaOpts: {
    ui: 'bdd',
    timeout: 60000,
  },
};
