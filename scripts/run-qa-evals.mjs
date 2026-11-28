import { spawnSync } from 'node:child_process';

const qaSuites = [
  'evals/qa-9router.test.ts',
  'evals/qa-agentic-tab-ui.test.tsx',
  'evals/qa-e2e-agentic-full.test.tsx',
  'evals/qa-swe-gauntlet.test.ts',
  'evals/qa-s12-s13-gauntlet.test.ts',
];

const result = spawnSync(
  process.execPath,
  ['--env-file=.env.qa', 'node_modules/vitest/vitest.mjs', 'run', '--no-file-parallelism', ...qaSuites],
  {
    cwd: process.cwd(),
    env: { ...process.env, RUN_QA_LLM_EVALS: '1' },
    stdio: 'inherit',
  },
);

process.exit(result.status ?? 1);
