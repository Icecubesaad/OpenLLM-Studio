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
    await browser.url('/');
    const cpuOnly = await $('button*=Use CPU Only').catch(() => null);
    if (cpuOnly && await cpuOnly.isExisting()) {
      await cpuOnly.click();
    }
  },
  onComplete: () => {
    viteProcess?.kill();
  },
  mochaOpts: {
    ui: 'bdd',
    timeout: 60000,
  },
};
