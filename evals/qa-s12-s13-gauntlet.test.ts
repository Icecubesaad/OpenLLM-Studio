/**
 * @vitest-environment node
 *
 * S12 — Big-repo refactor gauntlet. 5 modules + shared pricing module; tests
 * demand a signature change (add discountPct) propagated to every call site.
 * Graded on `npm test` exit code.
 *
 * S13 — Dependency-managed React. Workspace has package.json + vitest config
 * but NO node_modules and NO component. Agent must npm install, write the
 * component, make tests pass.
 *
 * Run: npx vitest run evals/qa-s12-s13-gauntlet.test.ts
 */
import { readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

function runCmd(cmd: string, cwd: string, timeoutMs = 300_000): { code: number; out: string } {
  try {
    const out = execSync(cmd, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
    return { code: 0, out: String(out) };
  } catch (err) {
    const e = err as { stdout?: string; status?: number };
    return { code: e.status ?? 1, out: String(e.stdout ?? '') };
  }
}

/**
 * The S12 workspace was committed as an empty gitlink and S13 shipped with
 * its own solution (src/Counter.jsx) — both made the gauntlets grade against
 * a phantom. Both are now (re)built deterministically at test start.
 */
function setupS12(ws: string): void {
  rmSync(ws, { recursive: true, force: true });
  mkdirSync(join(ws, 'src', 'modules'), { recursive: true });
  mkdirSync(join(ws, 'tests'), { recursive: true });
  writeFileSync(join(ws, 'package.json'), JSON.stringify({
    name: 'qa-s12', version: '1.0.0', private: true,
    // Node 24 changed positional-arg resolution for the test runner (both
    // `tests/` and `tests` fail to resolve as a directory argument here);
    // default discovery is the stable contract across versions.
    scripts: { test: 'node --test' },
  }, null, 2));
  writeFileSync(join(ws, 'src', 'pricing.js'), [
    'export function calcLineTotal(unitPrice, quantity) {',
    '  return unitPrice * quantity;',
    '}',
    '',
    'export function orderTotal(lines) {',
    '  return lines.reduce((sum, line) => sum + calcLineTotal(line.unitPrice, line.quantity), 0);',
    '}',
    '',
  ].join('\n'));
  const moduleBody = (fn: string, extra: string) => [
    `import { calcLineTotal${extra ? ', orderTotal' : ''} } from '../pricing.js';`,
    '',
    `export function ${fn}(lines) {`,
    extra,
    '}',
    '',
  ].join('\n');
  writeFileSync(join(ws, 'src', 'modules', 'checkout.js'), moduleBody('checkoutTotal', '  return lines.reduce((s, l) => s + calcLineTotal(l.unitPrice, l.quantity), 0);'));
  writeFileSync(join(ws, 'src', 'modules', 'invoice.js'), moduleBody('invoiceLine', '  return calcLineTotal(lines.unitPrice, lines.quantity);'));
  writeFileSync(join(ws, 'src', 'modules', 'reporting.js'), moduleBody('reportTotal', '  return lines.reduce((s, l) => s + calcLineTotal(l.unitPrice, l.quantity), 0);'));
  writeFileSync(join(ws, 'src', 'modules', 'discounts.js'), moduleBody('discountTotal', '  return lines.reduce((s, l) => s + calcLineTotal(l.unitPrice, l.quantity), 0);'));
  writeFileSync(join(ws, 'src', 'modules', 'audit.js'), moduleBody('auditTotal', '  return lines.reduce((s, l) => s + calcLineTotal(l.unitPrice, l.quantity), 0);'));
  writeFileSync(join(ws, 'tests', 'pricing.test.js'), [
    "const test = require('node:test');",
    "const assert = require('node:assert');",
    "const { calcLineTotal, orderTotal } = require('../src/pricing.js');",
    "const { checkoutTotal } = require('../src/modules/checkout.js');",
    "const { invoiceLine } = require('../src/modules/invoice.js');",
    "const { reportTotal } = require('../src/modules/reporting.js');",
    "const { discountTotal } = require('../src/modules/discounts.js');",
    "const { auditTotal } = require('../src/modules/audit.js');",
    '',
    "test('calcLineTotal applies discountPct', () => {",
    '  assert.equal(calcLineTotal(100, 2, 10), 180);',
    '});',
    "test('orderTotal reads per-line discountPct', () => {",
    '  assert.equal(orderTotal([{ unitPrice: 10, quantity: 2 }, { unitPrice: 5, quantity: 1, discountPct: 50 }]), 22.5);',
    '});',
    "test('checkout propagates discountPct', () => {",
    '  assert.equal(checkoutTotal([{ unitPrice: 10, quantity: 2, discountPct: 50 }]), 10);',
    '});',
    "test('invoice propagates discountPct', () => {",
    '  assert.equal(invoiceLine({ unitPrice: 10, quantity: 2, discountPct: 50 }), 10);',
    '});',
    "test('reporting propagates discountPct', () => {",
    '  assert.equal(reportTotal([{ unitPrice: 10, quantity: 2, discountPct: 50 }]), 10);',
    '});',
    "test('discounts propagates discountPct', () => {",
    '  assert.equal(discountTotal([{ unitPrice: 10, quantity: 2, discountPct: 50 }]), 10);',
    '});',
    "test('audit propagates discountPct', () => {",
    '  assert.equal(auditTotal([{ unitPrice: 10, quantity: 2, discountPct: 50 }]), 10);',
    '});',
    '',
  ].join('\n'));
  try {
    execSync('git init -q', { cwd: ws, stdio: 'pipe' });
    execSync('git add -A', { cwd: ws, stdio: 'pipe' });
    execSync('git -c user.email=qa@local -c user.name=qa commit -qm baseline', { cwd: ws, stdio: 'pipe' });
  } catch { /* best-effort baseline */ }
}

function resetS13(ws: string): void {
  // The fixture ships its own solution; strip it so the gauntlet is earnable.
  rmSync(join(ws, 'node_modules'), { recursive: true, force: true });
  rmSync(join(ws, 'src', 'Counter.jsx'), { force: true });
  // Committed .openllm runtime state (session snapshots, replays, memory from
  // an old run — complete with absolute paths from the machine that created
  // them) gets restored by the runner's crash-recovery and poisons the task.
  rmSync(join(ws, '.openllm'), { recursive: true, force: true });
}

function runAgent(ws: string, sessionId: string, prompt: string, maxSteps: number) {
  const transcript: string[] = [];
  let toolEvents = 0;
  const runner = new AgentRunner({
    modelName: MODEL,
    workspaceRoot: ws,
    agentMode: 'build',
    sessionId,
    apiKeys: { openrouter: API_KEY },
    autoApproveCommands: true,
    maxStepsOverride: maxSteps,
    callbacks: {
      onMessage: (msg) => {
        if (msg.toolResults?.length) toolEvents += msg.toolResults.length;
        if (msg.content?.trim()) transcript.push(`[${msg.role}] ${msg.content.slice(0, 220).replace(/\n/g, ' | ')}`);
      },
      onToolDelta: (tools) => {
        for (const t of tools) {
          transcript.push(`[tool:${t.status}] ${t.tool} ${JSON.stringify(t.args).slice(0, 130)}`);
          toolEvents += 1;
        }
      },
    },
  });
  return runner.run([{ role: 'user', content: prompt }]).then((result) => ({ result, transcript, toolEvents }));
}

describe('S12/S13 — earn-it gauntlet', { timeout: 2_400_000 }, () => {
  it.skipIf(!HAS_CFG)(
    'S12 big-repo refactor: new pricing signature propagated to all 5 modules',
    async () => {
      const ws = join(process.cwd(), '.qa-s12');
      setupS12(ws);
      // Pre-condition: red.
      const before = runCmd('npm test', ws);
      expect(before.code).not.toBe(0);

      const { result, transcript, toolEvents } = await runAgent(
        ws,
        's12-refactor',
        'The test suite (npm test) is failing because the pricing API changed: ' +
          'calcLineTotal and orderTotal must now accept an optional third/line field discountPct ' +
          '(a percentage 0-100). calcLineTotal(unitPrice, quantity, discountPct) applies the discount; ' +
          'orderTotal reads discountPct from each line when present (defaults to 0). ' +
          'Propagate this across ALL modules in src/modules so every call site compiles and behaves correctly. ' +
          'Do NOT touch anything under tests/. Run npm test until it fully passes.',
        30,
      );

      const after = runCmd('npm test', ws);
      let modulesTouched = 0;
      for (const m of ['checkout', 'invoice', 'reporting', 'discounts', 'audit']) {
        if (readFileSync(join(ws, 'src', 'modules', `${m}.js`), 'utf-8').includes('discountPct')) modulesTouched++;
      }
      console.log('[S12]', JSON.stringify({
        steps: result.steps,
        toolEvents,
        completed: result.completed,
        afterExit: after.code,
        modulesTouched,
      }, null, 1));
      console.log('[S12-TRANSCRIPT]', JSON.stringify(transcript.slice(-10), null, 1));

      expect(after.code).toBe(0);
      expect(modulesTouched).toBe(5);
    },
    1_800_000,
  );

  it.skipIf(!HAS_CFG)(
    'S13 dependency-managed React: install deps, write Counter.jsx, pass vitest',
    async () => {
      const ws = join(process.cwd(), '.qa-s13');
      resetS13(ws);
      expect(existsSync(join(ws, 'src', 'Counter.jsx'))).toBe(false);
      expect(existsSync(join(ws, 'node_modules'))).toBe(false);

      const { result, transcript, toolEvents } = await runAgent(
        ws,
        's13-react',
        'This project has a failing vitest suite at tests/counter.test.jsx that imports src/Counter.jsx — which does not exist yet. ' +
          'Dependencies are declared in package.json but node_modules is missing. ' +
          'Install dependencies (npm install), then create src/Counter.jsx: a React component that renders ' +
          'the current count in a <span data-testid="count">, plus a button labelled "Increment" that increases the count by one. ' +
          'The component takes a start prop (default 0). Make `npm test` pass.',
        25,
      );

      const after = runCmd('npm test', ws, 600_000);
      const componentSrc = existsSync(join(ws, 'src', 'Counter.jsx'))
        ? readFileSync(join(ws, 'src', 'Counter.jsx'), 'utf-8')
        : '';
      console.log('[S13]', JSON.stringify({
        steps: result.steps,
        toolEvents,
        completed: result.completed,
        afterExit: after.code,
        componentExists: componentSrc.length > 0,
        usesStateOrHook: /useState/.test(componentSrc),
      }, null, 1));
      console.log('[S13-TRANSCRIPT]', JSON.stringify(transcript.slice(-10), null, 1));

      expect(componentSrc.length).toBeGreaterThan(0);
      expect(/useState|useReducer/.test(componentSrc)).toBe(true);
      expect(after.code).toBe(0);
    },
    2_400_000,
  );
});
