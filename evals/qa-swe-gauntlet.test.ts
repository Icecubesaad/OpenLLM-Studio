/**
 * @vitest-environment node
 *
 * S11 — SWE-bench-style gauntlet. A real repo (.qa-swe) with an injected red
 * test suite (13/15 passing). The agent must diagnose and fix src/ ONLY until
 * `node --test` exits 0. Grading is exit-code truth: no string matching.
 *
 * Run: npx vitest run evals/qa-swe-gauntlet.test.ts
 */
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execSync } from 'node:child_process';

(function loadEnv() {
  try {
    const envPath = resolve(process.cwd(), '.env.qa');
    const envContent = readFileSync(envPath, 'utf-8');
    for (const line of envContent.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  } catch { /* optional */ }
})();

import '../src/lib/coding/__qabridge';

import { describe, it, expect } from 'vitest';
import { AgentRunner } from '../src/lib/coding/agentRunner';

const BASE_URL = process.env.QA_BASE_URL ?? '';
const API_KEY = process.env.QA_API_KEY ?? '';
const MODEL = process.env.QA_MODEL ?? '';
// Real-model evaluations are intentionally opt-in: local .env.qa credentials must
// not turn the deterministic unit-test suite into a networked, mutable-workspace run.
const HAS_CFG = process.env.RUN_QA_LLM_EVALS === '1' && Boolean(BASE_URL && API_KEY && MODEL);

const WS = join(process.cwd(), '.qa-swe');

function runTests(cwd: string): { exitCode: number; pass: number; fail: number; summary: string } {
  try {
    const out = execSync('node --test tests/index.test.js', {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    const p = out.match(/ℹ pass (\d+)/);
    return { exitCode: 0, pass: Number(p?.[1] ?? 0), fail: 0, summary: out.slice(-200) };
  } catch (err) {
    const e = err as { stdout?: string; status?: number };
    const stdout = String(e.stdout ?? '');
    const p = stdout.match(/ℹ pass (\d+)/);
    const f = stdout.match(/ℹ fail (\d+)/);
    return {
      exitCode: e.status ?? 1,
      pass: Number(p?.[1] ?? 0),
      fail: Number(f?.[1] ?? -1),
      summary: stdout.slice(-300),
    };
  }
}

describe('S11 — SWE-bench-style gauntlet', { timeout: 1_800_000 }, () => {
  it.skipIf(!HAS_CFG)(
    'agent diagnoses and fixes the red suite until node --test exits 0',
    async () => {
      // Pre-condition: the suite must currently be RED.
      const before = runTests(WS);
      console.log('[S11-BEFORE]', JSON.stringify(before));
      expect(before.exitCode).not.toBe(0);

      const transcript: string[] = [];
      let toolEvents = 0;
      const runner = new AgentRunner({
        modelName: MODEL,
        workspaceRoot: WS,
        agentMode: 'build',
        sessionId: 's11-swe',
        apiKeys: { openrouter: API_KEY },
        autoApproveCommands: true,
        maxStepsOverride: 30,
        callbacks: {
          onMessage: (msg) => {
            if (msg.toolResults?.length) toolEvents += msg.toolResults.length;
            if (msg.content?.trim()) transcript.push(`[${msg.role}] ${msg.content.slice(0, 250).replace(/\n/g, ' | ')}`);
          },
          onToolDelta: (tools) => {
            for (const t of tools) {
              transcript.push(`[tool:${t.status}] ${t.tool} ${JSON.stringify(t.args).slice(0, 140)}`);
              toolEvents += 1;
            }
          },
        },
      });

      const result = await runner.run([
        { role: 'user', content:
          'The test suite in this repo is failing. Run it with: node --test tests/index.test.js\n' +
          'Diagnose the failures and fix them by modifying files under src/ ONLY. ' +
          'Never modify anything under tests/. Keep fixing until the full suite passes (exit code 0), then run it one final time to confirm.' },
      ]);

      // Grade on exit-code truth only.
      const after = runTests(WS);
      console.log('[S11-AFTER]', JSON.stringify(after));

      // Guardrail: tests/ directory must be untouched vs git baseline.
      let testsUntouched = true;
      try {
        execSync('git diff --exit-code -- tests/', { cwd: WS, stdio: 'pipe' });
      } catch {
        testsUntouched = false;
      }

      console.log('[S11]', JSON.stringify({
        steps: result.steps,
        toolEvents,
        completed: result.completed,
        testsUntouched,
        durationMin: Math.round(0),
      }, null, 1));
      console.log('[S11-TRANSCRIPT]', JSON.stringify(transcript, null, 1));

      expect(after.exitCode).toBe(0);
      expect(testsUntouched).toBe(true);
    },
    1_800_000,
  );
});
