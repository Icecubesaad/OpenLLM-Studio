import { defineConfig } from 'vitest/config';
import os from 'node:os';
import react from '@vitejs/plugin-react';
import path from 'path';

// Heap cap for pool workers. This was hardcoded to 4096, which fails to even
// *spawn* a worker on a machine with a tight commit limit:
//   [low_level_alloc.cc] Check new_pages != nullptr failed: VirtualAlloc failed
//   Error: [vitest-pool]: Worker forks emitted error. Worker exited unexpectedly
// That reported 'Worker exited unexpectedly' with zero tests run, which is
// indistinguishable from a real suite failure. Derive a safe cap from free
// memory instead; CI can override with VITEST_WORKER_HEAP_MB.
const WORKER_HEAP_MB =
  Number(process.env.VITEST_WORKER_HEAP_MB) ||
  Math.min(4096, Math.max(1024, Math.floor((os.freemem() / 1024 ** 3) * 1024 * 0.6)));

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      // Foreign projects in the monorepo â€” they ship their own test configs
      // and must not run under this app's vitest root.
      'website',
      '.research',
      'grok-build-main',
      'openllm-studio-connect',
      'zcode',
      'e2e',
      'src-tauri',
      'to-be-reviewed',
      // QA gauntlet workspaces: they contain full repo copies (agent-created
      // worktrees) whose tests must never run under this vitest root.
      '**/.qa-*/**',
      '**/.openllm/worktrees/**',
      '.qa-swe/**',
      '.qa-s12/**',
      '.qa-s13/**',
      '**/.qa-ws*/**',
    ],
    // Monaco-loaded component tests can push a fork worker past Node's
    // default ~2GB heap; give workers headroom so the suite is not flaky.
    // (Vitest 4 moved pool options to top level â€” `poolOptions` is removed.)
    forks: {
      execArgv: [`--max-old-space-size=${WORKER_HEAP_MB}`],
    },
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'src/test/',
        '**/*.spec.ts',
        '**/*.test.ts',
        'e2e/',
        'dist/',
        'src-tauri/',
      ],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
