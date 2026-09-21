/**
 * @vitest-environment jsdom
 *
 * FULL E2E — Agentic Tab driven like a developer would: random + targeted
 * prompts, model picker, mode toggles, tool cards, approval dialog, stop,
 * inspector panels. REAL 9router model (oc/x-preview-f-free) via the local
 * proxy; only the Tauri backend is bridged by src/lib/coding/__qabridge.
 *
 * Run: npx vitest run evals/qa-e2e-agentic-full.test.tsx --no-file-parallelism
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';

(function loadEnv() {
  try {
    const envPath = resolve(process.cwd(), '.env.qa');
    for (const line of readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  } catch { /* optional */ }
})();

import '../src/lib/coding/__qabridge';

import { describe, it, expect } from 'vitest';
import { render, screen, waitFor, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentTab } from '../src/components/AgentTab/AgentTab';

const BASE_URL = process.env.QA_BASE_URL ?? '';
const API_KEY = process.env.QA_API_KEY ?? '';
// Model is env-configurable so the suite can certify any provider; the
// 9router free model remains the default for its original contract.
const MODEL = process.env.QA_MODEL || 'oc/x-preview-f-free';
const MODEL_LABEL = process.env.QA_MODEL_LABEL || MODEL;
// Real-model evaluations are intentionally opt-in: local .env.qa credentials must
// not turn the deterministic unit-test suite into a networked, mutable-workspace run.
const HAS_CFG = process.env.RUN_QA_LLM_EVALS === '1' && Boolean(BASE_URL && API_KEY);

const WS = join(process.cwd(), '.qa-e2e-ws');

function seedWorkspace(): void {
  rmSync(WS, { recursive: true, force: true });
  mkdirSync(join(WS, 'src'), { recursive: true });
  writeFileSync(join(WS, 'package.json'), JSON.stringify({ name: 'e2e-ws', version: '1.0.0', private: true, type: 'module' }, null, 2));
  writeFileSync(
    join(WS, 'src', 'calculator.js'),
    '// A tiny calculator module\nexport function add(a, b) {\n  return a + b;\n}\n\nexport function divide(a, b) {\n  return a / b;\n}\n',
  );
  writeFileSync(
    join(WS, 'README.md'),
    '# E2E Workspace\nDemo project used by the automated UI drive.\n',
  );
}

const categorizedModels = {
  local: [],
  openrouter: [],
  openai: [],
  claude: [],
  ninerouter: [{ id: MODEL, name: MODEL_LABEL }],
};

interface Finding { id: string; name: string; pass: boolean; detail: string }
const findings: Finding[] = [];
function record(id: string, name: string, pass: boolean, detail = ''): void {
  findings.push({ id, name, pass, detail });
  console.log(`[E2E ${pass ? 'PASS' : 'FAIL'}] ${id} ${name}${detail ? ' — ' + detail : ''}`);
}

/** Wait until cond() or deadline; returns cond value. */
async function pollUntil(cond: () => boolean, ms: number, stepMs = 1500): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, stepMs));
    if (cond()) return true;
  }
  return false;
}

const bodyText = (): string => document.body.textContent ?? '';

// Both composers (empty-state + docked) render Stop while running — count them.
const stopBtnCount = (): number => screen.queryAllByRole('button', { name: /stop agent/i }).length;

async function waitForRunDone(maxMs: number): Promise<void> {
  // Run is done when ALL Stop buttons disappear and send is re-enabled.
  await pollUntil(() => stopBtnCount() === 0, maxMs);
}

async function sendPrompt(user: ReturnType<typeof userEvent.setup>, text: string): Promise<void> {
  // Two composers exist once a conversation is active (empty-state + docked).
  const inputs = screen.queryAllByPlaceholderText(/\+ Start with a goal|Ask the agent/i);
  const input = (inputs.find((el) => (el as HTMLTextAreaElement).offsetParent !== null) ?? inputs[inputs.length - 1]) as HTMLElement;
  await user.clear(input);
  await user.type(input, text);
  // Multiple send buttons exist (empty-state composer + docked composer) —
  // click the one inside the SAME container as the textarea we typed into.
  const container = input.closest('div.relative')?.parentElement ?? input.parentElement;
  const btn = (container?.querySelector('button[aria-label="Send message"]')) as HTMLElement | null
    ?? (screen.queryAllByRole('button', { name: /send message/i }).find((el) => (el as HTMLElement).offsetParent !== null) as HTMLElement | null);
  await user.click(btn as HTMLElement);
}

describe.skipIf(!HAS_CFG)('FULL E2E — Agentic Tab on 9Router oc/x-preview-f-free', { timeout: 1_200_000, hookTimeout: 60_000 }, () => {
  it('drives the full agentic tab end-to-end', async () => {
    // Seed inline (describe-level hookTimeout is unreliable in vitest 4).
    seedWorkspace();
    (globalThis as Record<string, unknown>).__qaWsRoot = WS;
    const user = userEvent.setup({ delay: null });
    render(<AgentTab workspaceRoot={WS} categorizedModels={categorizedModels} />);

    // ── T1: composer boots with our model selected ──
    const input = await screen.findByPlaceholderText(/\+ Start with a goal/i, {}, { timeout: 30_000 });
    record('T1', 'composer ready', Boolean(input));
    await waitFor(() => {
      expect(screen.getAllByText(new RegExp(MODEL_LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\&'))).length).toBeGreaterThan(0);
    }, { timeout: 10_000 }).then(
      () => record('T2', 'model pill shows oc/x-preview-f-free', true),
      () => record('T2', 'model pill shows oc/x-preview-f-free', false, bodyText().slice(0, 300)),
    );

    // ── T3: model dropdown lists the 9Router section and re-picking keeps selection (no snap-back) ──
    try {
      await user.click(screen.getByRole('button', { name: new RegExp(MODEL_LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\&'), 'i') }));
      const option = await screen.findByRole('option', { name: new RegExp(MODEL_LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\&'), 'i') }, { timeout: 5000 });
      await user.click(option);
      await new Promise((r) => setTimeout(r, 800)); // snap-back window (old bug reset instantly)
      const stillSelected = screen.getAllByText(new RegExp(MODEL_LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\&'), 'i')).length > 0;
      record('T3', 'model selection sticks after re-pick (no snap-back)', stillSelected);
    } catch (e) {
      record('T3', 'model selection sticks after re-pick (no snap-back)', false, String(e).slice(0, 200));
    }

    // ── T4: mode toggle plan/build/auto exists ──
    const modeBtn = screen.queryByRole('button', { name: /^build$/i }) || screen.queryByText(/^build$/i);
    record('T4', 'agent-mode control present', Boolean(modeBtn));

    // ── T5: simple math prompt — pure chat, no tools ──
    let sawAnswer = false;
    try {
      await sendPrompt(user, 'What is 17 * 23? Answer with just the number.');
      // The model may answer via plain text OR an attempt_completion card — both render.
      sawAnswer = await pollUntil(() => /\b391\b/.test(bodyText()), 240_000, 1200);
      if (!sawAnswer) {
        const t = bodyText();
        console.log('[E2E T5 DEBUG] body tail:', JSON.stringify(t.slice(-600)));
      }
      record('T5', 'math prompt answered correctly in-stream', sawAnswer);
    } catch (e) {
      record('T5', 'math prompt answered correctly in-stream', false, String(e).slice(0, 200));
    }

    // ── T6: file edit task — read_file/edit_file/tool cards, disk truth ──
    try {
      await waitForRunDone(180_000);
      await sendPrompt(user, 'In src/calculator.js there is a bug: divide() does not guard against dividing by zero. Fix it minimally so divide(a, b) returns null when b is 0 instead of Infinity. Change nothing else.');
      const widgetsSeen: string[] = [];
      const ok = await pollUntil(() => {
        const t = bodyText();
        for (const label of ['read_file', 'edit_file', 'write_file']) {
          if (!widgetsSeen.includes(label) && t.includes(label)) widgetsSeen.push(label);
        }
        return /returns null|Fixed|guard/i.test(t) === true && stopBtnCount() === 0 && t.includes('divide') === true && /null/.test(readFileSync(join(WS, 'src/calculator.js'), 'utf-8'));
      }, 420_000, 2000);
      const src = readFileSync(join(WS, 'src/calculator.js'), 'utf-8');
      const diskOk = /b\s*===?\s*0[\s\S]{0,40}null|if\s*\(\s*!?\s*b/.test(src) || src.includes('null');
      record('T6', 'bug-fix task edits file on disk', diskOk, `widgets=[${widgetsSeen.join(',')}]`);
      record('T7', 'tool cards rendered during run', widgetsSeen.length > 0, widgetsSeen.join(','));
    } catch (e) {
      record('T6', 'bug-fix task edits file on disk', false, String(e).slice(0, 200));
    }

    // ── T8: command execution via run_command (auto mode default → runs) ──
    try {
      await waitForRunDone(180_000);
      await sendPrompt(user, 'Run this exact shell command with run_command: node -e "console.log(\'E2E-CMD-OK\')" then tell me the output.');
      const ran = await pollUntil(() => bodyText().includes('E2E-CMD-OK'), 240_000);
      record('T8', 'run_command executes and output surfaces', ran);
    } catch (e) {
      record('T8', 'run_command executes and output surfaces', false, String(e).slice(0, 200));
    }

    // ── T9: STOP button actually halts a long generation ──
    try {
      await waitForRunDone(240_000);
      await sendPrompt(user, 'Write a 3000-word essay about the history of computing. Do not stop early. Then list every prime number between 1 and 2000.');
      const stopAppeared = await pollUntil(() => stopBtnCount() > 0, 90_000, 700);
      if (!stopAppeared) throw new Error('Stop button never appeared');
      const stopBtns = screen.getAllByRole('button', { name: /stop agent/i });
      await user.click(stopBtns[stopBtns.length - 1]);
      const stopped = await pollUntil(() => stopBtnCount() === 0, 45_000);
      record('T9', 'STOP halts the run', stopped);
    } catch (e) {
      record('T9', 'STOP halts the run', false, String(e).slice(0, 200));
    }

    // ── T10: error UX — impossible task must produce clean error, not raw JSON ──
    try {
      await waitForRunDone(120_000);
      await sendPrompt(user, 'Read the file /nonexistent/definitely-missing-12345.txt and print its contents verbatim.');
      await pollUntil(() => stopBtnCount() === 0, 180_000);
      const t = bodyText();
      const hasRawJsonSlop = /\{"error":\{"type"|API request failed: \d{3} \{/.test(t);
      record('T10', 'failure shows clean error (no raw JSON slop)', !hasRawJsonSlop, hasRawJsonSlop ? t.slice(0, 260) : '');
    } catch (e) {
      record('T10', 'failure shows clean error (no raw JSON slop)', false, String(e).slice(0, 200));
    }

    // ── T11: session sidebar — rename via context menu presence, new-session button ──
    try {
      const newBtn = screen.queryAllByTitle(/new (chat|session)/i)[0]
        || screen.queryAllByRole('button', { name: /new (chat|session)/i })[0];
      record('T11', 'new-session control present in sidebar', Boolean(newBtn));
    } catch (e) {
      record('T11', 'new-session control present in sidebar', false, String(e).slice(0, 160));
    }

    // ── Final report ──
    const passed = findings.filter((f) => f.pass).length;
    console.log('\n================ E2E REPORT ================');
    for (const f of findings) console.log(`${f.pass ? 'PASS' : 'FAIL'}  ${f.id}  ${f.name}${f.detail ? '  | ' + f.detail : ''}`);
    console.log(`TOTAL: ${passed}/${findings.length} passed`);
    console.log('============================================\n');
    expect(findings.length).toBeGreaterThanOrEqual(10);
    expect(passed).toBeGreaterThanOrEqual(8); // hard gate: at least 8 of ~11 must pass
  }, 1_100_000);
});
