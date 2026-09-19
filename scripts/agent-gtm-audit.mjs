#!/usr/bin/env node
/**
 * Ground-truth GTM audit of the coding agent.
 * Parses live source (not tests, not markdown). Exits 1 if a no-output /
 * hang / tool-dispatch defect is present.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const failures = [];
const warnings = [];
const ok = [];
const fail = (id, msg) => failures.push({ id, msg });
const warn = (id, msg) => warnings.push({ id, msg });
const pass = (id, msg) => ok.push({ id, msg });

const toolsSrc = read('src/lib/coding/tools.ts');
const executorSrc = read('src/lib/coding/toolExecutor.ts');
const runnerSrc = read('src/lib/coding/agentRunner.ts');
const tiersSrc = read('src/lib/coding/modelTiers.ts');
const panelSrc = read('src/components/CodingWindow/AgentChatPanel.tsx');
const constantsSrc = read('src/lib/coding/agentConstants.ts');
const runtimeSrc = read('src-tauri/src/local_runtime.rs');
const codingCmdSrc = read('src-tauri/src/coding_commands.rs');
const agentStateSrc = read('src/lib/coding/agentState.ts');
const ninerouterSrc = read('src/lib/coding/ninerouterKey.ts');

function namesFromObjectBlocks(src, startMarker) {
  const start = src.indexOf(startMarker);
  if (start < 0) return [];
  // Capture until the next top-level `export ` after this object, or 80k chars.
  const slice = src.slice(start, start + 80_000);
  const names = [];
  const re = /name:\s*'([a-z0-9_]+)'/g;
  let m;
  while ((m = re.exec(slice))) names.push(m[1]);
  return names;
}

const processTools = namesFromObjectBlocks(toolsSrc, 'export const PROCESS_TOOLS');
const memoryTools = namesFromObjectBlocks(toolsSrc, 'export const MEMORY_TOOLS');
const codingToolsRaw = namesFromObjectBlocks(toolsSrc, 'export const CODING_TOOLS');
// CODING_TOOLS spreads PROCESS_TOOLS + MEMORY_TOOLS at the end; those names
// also appear earlier in their own arrays. Dedup, keep declaration order.
const seen = new Set();
const codingTools = [];
for (const n of [...codingToolsRaw, ...processTools, ...memoryTools]) {
  if (!seen.has(n)) {
    seen.add(n);
    codingTools.push(n);
  }
}

function extractSwitchCases(src, fnName) {
  const start = src.indexOf(`async ${fnName}(`);
  if (start < 0) return [];
  const body = src.slice(start, start + 90_000);
  const defaultIdx = body.search(/\n\s+default:/);
  const switchBody = defaultIdx > 0 ? body.slice(0, defaultIdx) : body;
  const cases = [];
  const re = /case\s+'([a-z0-9_]+)':/g;
  let m;
  while ((m = re.exec(switchBody))) cases.push(m[1]);
  return [...new Set(cases)];
}

const executorCases = extractSwitchCases(executorSrc, 'executeTool');

function extractSet(src, name) {
  const re = new RegExp(`(?:const|export const) ${name} = new Set\\(\\[[\\s\\S]*?\\]\\)`);
  const m = src.match(re);
  if (!m) return new Set();
  return new Set([...m[0].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]));
}

const EXPLORE = extractSet(runnerSrc, 'AGENT_EXPLORE_TOOLS');
const EDIT = extractSet(runnerSrc, 'AGENT_EDIT_TOOLS');
const VERIFY = extractSet(runnerSrc, 'AGENT_VERIFY_TOOLS');
const ALWAYS = extractSet(runnerSrc, 'AGENT_ALWAYS_TOOLS');
const unionPhase = new Set([...EXPLORE, ...EDIT, ...VERIFY, ...ALWAYS]);

function extractAllowlist(src, ident) {
  const re = new RegExp(`const ${ident} = \\[([\\s\\S]*?)\\];`);
  const m = src.match(re);
  if (!m) return [];
  return [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]);
}
const limited = extractAllowlist(tiersSrc, 'limited');
const standard = [...limited, ...extractAllowlist(tiersSrc, 'standard')];
const full = [...standard, ...extractAllowlist(tiersSrc, 'full')];
const cloudExtra = [...tiersSrc.match(/const cloud = Array\.from\([\s\S]*?switch/)?.[0].matchAll(/'([a-z0-9_]+)'/g) ?? []].map((x) => x[1]);
const cloud = [...new Set([...full, ...cloudExtra])];

const hidden = new Set(['create_directory']); // getToolsForModel hides this

// ── 1. Tool inventory ──────────────────────────────────────────────
console.log('\n=== TOOL INVENTORY (from tools.ts CODING_TOOLS) ===');
console.log(codingTools.map((n, i) => `${String(i + 1).padStart(2, ' ')}  ${n}`).join('\n'));
console.log(`count=${codingTools.length}`);

const missingInExecutor = codingTools.filter((n) => !executorCases.includes(n) && n !== 'create_directory' ? !executorCases.includes(n) : false);
// create_directory IS in executor, just hidden from model. Keep it.
const reallyMissingExec = codingTools.filter((n) => !executorCases.includes(n));
if (reallyMissingExec.length) {
  fail('exec-missing', `CODING_TOOLS not handled in executeTool: ${reallyMissingExec.join(', ')}`);
} else {
  pass('exec-missing', `All ${codingTools.length} CODING_TOOLS have an executeTool case`);
}

const extraExec = executorCases.filter((n) => !codingTools.includes(n));
if (extraExec.length) {
  warn('exec-extra', `executeTool cases with no CODING_TOOLS entry: ${extraExec.join(', ')}`);
}

const neverInPhase = codingTools.filter((n) => !hidden.has(n) && !unionPhase.has(n));
if (neverInPhase.length) {
  fail(
    'phase-orphan',
    `Tools exist and execute but getToolsForPhase NEVER sends them (any phase): ${neverInPhase.join(', ')}`,
  );
} else {
  pass('phase-orphan', 'Every non-hidden tool is in at least one phase set');
}

const firstThreeGate = /stepNum <= 3 && phase === AgentPhase\.explore/.test(runnerSrc);
if (firstThreeGate) {
  fail(
    'phase-lie',
    'AgentRunner still forces explore-only tools for the first 3 steps — every coding task burns 3 extra model turns before write_file.',
  );
} else {
  pass('writes-from-step-1', 'Writes are offered from step 1; only recovery mode is read-only');
}

// glob is in EXPLORE but only cloud allowlist
if (EXPLORE.has('glob') && !limited.includes('glob') && !standard.includes('glob') && !full.includes('glob')) {
  warn('glob-cloud-only', 'glob is in EXPLORE_TOOLS but only the cloud allowlist — local/standard/full models never see it');
}

console.log('\n=== PHASE FILTER vs ALLOWLIST ===');
for (const tier of [
  ['limited', limited],
  ['standard', standard],
  ['full', full],
  ['cloud', cloud],
]) {
  const [name, list] = tier;
  const offeredStep1 = list.filter((n) => EXPLORE.has(n) || ALWAYS.has(n));
  const definedNotAllowed = codingTools.filter((n) => !hidden.has(n) && !list.includes(n));
  console.log(
    `${name.padEnd(8)} allow=${list.length}  step1(explore)=${offeredStep1.length} [${offeredStep1.join(', ')}]`,
  );
  if (definedNotAllowed.length) {
    console.log(`         stripped-by-tier: ${definedNotAllowed.join(', ')}`);
  }
}

// ── 2. Per-message UI drop ─────────────────────────────────────────
const closesStreamBeforeTextOnly =
  /completionSignaled \|\| !groupedToolResultItems\.length/.test(runnerSrc)
  && /emitStreaming\(false, ''\);[\s\S]{0,80}sendMessage\(assistantMessage\)/.test(runnerSrc);
if (closesStreamBeforeTextOnly) {
  pass(
    'stream-close-order',
    'Runner closes streaming before text-only sendMessage, so the panel persist-gate cannot swallow the reply',
  );
} else {
  fail(
    'stream-close-order',
    'Runner sendMessage(assistantMessage) happens WHILE streaming is still true. Combined with the panel isLiveAssistantText drop this hides text-only replies.',
  );
}

const closesBeforeTerminal =
  (runnerSrc.match(/emitStreaming\(false, ''\);\s*\n\s*sendMessage\((cap|stuck|zeroContent|empty)Message\)/g) || []).length >= 1
  || (/emitStreaming\(false, ''\);[\s\S]{0,40}sendMessage\(emptyMessage\)/.test(runnerSrc)
    && /emitStreaming\(false, ''\);[\s\S]{0,40}sendMessage\(stuckMessage\)/.test(runnerSrc));
if (closesBeforeTerminal) {
  pass('terminal-persist', 'Empty/stuck/cap messages close the stream before send so they land in the transcript');
} else {
  fail('terminal-persist', 'Empty/stuck/cap sendMessage still fires while streaming=true — panel drops them');
}

// ── 3. Timeout / empty-retry budget ────────────────────────────────
const turnTimeout = Number((constantsSrc.match(/MODEL_TURN_TIMEOUT_MS\s*=\s*([\d_]+)/) || [])[1]?.replace(/_/g, ''));
const emptyRetries = Number((constantsSrc.match(/MAX_EMPTY_RESPONSE_RETRIES\s*=\s*(\d+)/) || [])[1]);
const stallTimeout = Number((runtimeSrc.match(/from_secs\((\d+)\)/) && runtimeSrc.match(/STALL_TIMEOUT[\s\S]{0,200}from_secs\((\d+)\)/)?.[1]));
const stall = Number((runtimeSrc.match(/const STALL_TIMEOUT:[^=]+= std::time::Duration::from_secs\((\d+)\)/) || [])[1]);

console.log('\n=== LATENCY BUDGET ===');
console.log(`MODEL_TURN_TIMEOUT_MS=${turnTimeout}  MAX_EMPTY_RESPONSE_RETRIES=${emptyRetries}  STALL_TIMEOUT=${stall}s`);

if (turnTimeout >= 180_000) {
  warn('turn-timeout', `Single model turn waits up to ${turnTimeout / 1000}s with no token before abort`);
}
// timeout retry once + empty retries
const worstEmptySec = ((1 + 1) /* timeout retry */ * (turnTimeout / 1000) + 2) * (1 + emptyRetries);
console.log(`worst-case empty-response wait ≈ ${worstEmptySec}s (${(worstEmptySec / 60).toFixed(1)} min) of Thinking… with no tokens`);
if (worstEmptySec >= 600) {
  warn(
    'empty-retry-budget',
    `Empty/hung model path can still wait ~${(worstEmptySec / 60).toFixed(1)} min (timeout retry + ${emptyRetries} empty retries × ${turnTimeout / 1000}s) if the provider never emits a chunk. Fast empty replies retry quickly; the hang case is STALL_TIMEOUT.`,
  );
}

if (emptyRetries >= 3) {
  warn('empty-retries-raised', `MAX_EMPTY_RESPONSE_RETRIES is ${emptyRetries} (was 1 in HEAD^). Multiplies hang time on empty providers.`);
}

// ── 4. max_tokens omission ─────────────────────────────────────────
const omitsAllCloud = /let is_proxy_routed = !is_local;/.test(runtimeSrc);
const ninerouterOmits = /true,\s*\/\/ omit_max_tokens — muse-spark/.test(runtimeSrc)
  || /true,\s*\/\/ omit_max_tokens/.test(runtimeSrc.split('stream_ninerouter_chat_completion')[1]?.slice(0, 2500) ?? '');
const openrouterKeeps = /false, \/\/ omit_max_tokens — OpenRouter/.test(runtimeSrc);
const openaiKeeps = /false, \/\/ omit_max_tokens — OpenAI/.test(runtimeSrc);
if (omitsAllCloud) {
  fail(
    'max-tokens-all-cloud',
    'stream_openai_compatible still omits max_tokens for ALL non-local calls via is_proxy_routed = !is_local.',
  );
} else if (ninerouterOmits && openrouterKeeps && openaiKeeps) {
  pass('max-tokens-scoped', 'max_tokens omitted only on the 9router path; OpenAI/OpenRouter keep a bound');
} else {
  fail(
    'max-tokens-scoped',
    `omit_max_tokens flags: ninerouter=${ninerouterOmits} openrouterKeep=${openrouterKeeps} openaiKeep=${openaiKeeps}`,
  );
}

const hasConnectTimeout = /connect_timeout/.test(runtimeSrc);
if (hasConnectTimeout) {
  pass('reqwest-connect-timeout', 'reqwest client has a connect timeout so a dead proxy fails fast');
} else {
  warn('reqwest-no-timeout', 'reqwest::Client has no connect timeout; a hung TCP connect waits until the JS 180s wrapper.');
}

// ── 5. Provider routing ────────────────────────────────────────────
const ninerouterBeforeSlash = /isNinerouterModel\(modelId\)[\s\S]{0,80}includes\('\/'\)/.test(runnerSrc)
  || /if \(isNinerouterModel\(modelId\)\) return 'ninerouter'/.test(runnerSrc);
if (ninerouterBeforeSlash) {
  pass('ninerouter-route', 'oc/cl/b-prod model ids route to ninerouter before the slash→openrouter heuristic');
} else {
  fail(
    'ninerouter-route',
    'detectAgentProvider still sends any id containing "/" to openrouter, including 9router oc/cl/b-prod ids.',
  );
}
const ninerouterKeyUndefined = /NINEROUTER_API_KEY:\s*string\s*\|\s*undefined\s*=\s*undefined/.test(ninerouterSrc)
  || /export const NINEROUTER_API_KEY[\s\S]{0,80}=\s*undefined/.test(ninerouterSrc);
if (ninerouterKeyUndefined) {
  warn(
    'ninerouter-key-unset',
    'NINEROUTER_API_KEY is undefined. 9router Bearer is Settings→OpenRouter key, else Rust "ninerouter-local". If the proxy requires a real key, every 9router model fails auth.',
  );
}

const claudeConcat = /system_chunks\.join\("\\n\\n"\)/.test(runtimeSrc);
if (claudeConcat) {
  pass('claude-system-concat', 'Claude concatenates every role:system message instead of keeping only the last');
} else {
  fail(
    'claude-system-overwrite',
    'stream_claude_chat_completion still overwrites system_prompt per message — Claude would drop the real instructions.',
  );
}

// ── 6. Reasoning fallback (good) ───────────────────────────────────
if (/reasoning_content/.test(runtimeSrc) && /promote the reasoning text/.test(runtimeSrc)) {
  pass('reasoning-fallback', 'Empty-content reasoning models promote reasoning_content into content');
}

if (/license_manager\.require_feature/.test(codingCmdSrc)) {
  pass('gating-present', 'coding_agent_chat has license gating (pass-through unless OPENLLM_ENFORCE_GATING=1)');
}

// ── 7. Text-only persist given the runner now closes the stream first ──
function simulatePanelOnMessage({ streaming, content, toolResults }) {
  const isLiveAssistantText =
    true &&
    !toolResults?.length &&
    streaming;
  if (isLiveAssistantText) {
    if (content.trim()) {
      return { persisted: false, streamed: content };
    }
    return { persisted: false, streamed: '' };
  }
  return { persisted: true, streamed: '' };
}

const textOnlyAfterClose = simulatePanelOnMessage({
  streaming: !closesStreamBeforeTextOnly,
  content: 'Hello from the model',
  toolResults: [],
});
if (textOnlyAfterClose.persisted) {
  pass('text-only-persisted', 'Text-only replies persist once the runner closes the stream before send');
} else {
  fail(
    'text-only-not-persisted',
    'A text-only model reply is still dropped (stream still open at sendMessage).',
  );
}

// ── Report ─────────────────────────────────────────────────────────
console.log('\n=== PASS ===');
for (const p of ok) console.log(`  ✓ [${p.id}] ${p.msg}`);
console.log('\n=== WARN ===');
for (const w of warnings) console.log(`  ! [${w.id}] ${w.msg}`);
console.log('\n=== FAIL (red) ===');
for (const f of failures) console.log(`  ✗ [${f.id}] ${f.msg}`);

console.log(`\nsummary: ${ok.length} pass, ${warnings.length} warn, ${failures.length} fail`);
if (failures.length) {
  console.log('\nRED: agent GTM audit found defects that explain no-output / long wait.');
  process.exit(1);
}
console.log('\nGREEN: structural audit clean');
process.exit(0);
