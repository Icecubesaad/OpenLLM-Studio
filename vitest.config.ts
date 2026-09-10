import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      // Foreign projects in the monorepo — they ship their own test configs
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
    // (Vitest 4 moved pool options to top level — `poolOptions` is removed.)
    forks: {
      execArgv: ['--max-old-space-size=4096'],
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
