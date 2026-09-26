import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// Single-file, low-memory vitest config.
// The repo config asks for a 4GB old-space reservation via forks.execArgv.
// On machines with a tight commit limit that reservation fails at worker spawn
// (esbuild/low_level_alloc: "VirtualAlloc failed") and zero tests run.
// This uses the threads pool with one worker and no heap override.
export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    testTimeout: 30000,
    pool: 'threads',
    maxWorkers: 1,
    minWorkers: 1,
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'website',
      '.research',
      'grok-build-main',
      'openllm-studio-connect',
      'zcode',
      'e2e',
      'src-tauri',
      'to-be-reviewed',
      '**/.qa-*/**',
      '**/.openllm/worktrees/**',
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
