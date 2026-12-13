> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# OpenLLM Studio — Agent Production-Readiness Audit (2026-08-13)

> **Date:** 2026-08-13
> **Branch:** `subagents`
> **App:** OpenLLM Studio v0.1.7 (Tauri + React + Rust)
> **Scope:** Agentic panel + agent runtime — production readiness vs `PRODUCTION_HARDENING_ROADMAP.md` DoD, plus a three-lens hunt: **logical errors**, **prompt collisions**, **fake authorities**.
> **Method:** Code-verified (not code-read-only): every claim traced to a file; every confirmed issue fixed with a red→green regression test. Full suite: **104 files / 953 tests pass**, `tsc --noEmit` clean. `zcode/` excluded throughout.

---

## 1. Verdict

| Question | Answer |
|---|---|
| Is the agentic panel + agent **production-ready** per the roadmap DoD? | **NO — not yet.** All agent-tab P0/P1 *audit fixes* have landed, but the structural gates (signing/notarization, auto-update verification, crash-reporting sink, OS-level sandbox, server-enforced gating) are still open. |
| Is it safe for a **500-user beta**? | **YES** — the July "conditional go" is now fully unlocked: every audit P0/P1 for the agent tab + app resilience is fixed in current code (verified §3). |
| Logical errors in the agent? | **2 more found and fixed** this audit (plus the cross-chat leak fixed previously) — §4. |
| Prompt collisions? | **3 found and fixed** — §5. |
| Fake authorities? | **3 real-but-documented** (sandbox, license tier, gating) + **several claims verified genuine** — §6. |

---

## 2. Roadmap DoD re-score (current code)

| Item | Status | Evidence |
|---|---|---|
| APP-01 global ErrorBoundary | ✅ Fixed | `src/main.tsx:50` + per-page in `src/App.tsx:141-161` |
| APP-02/05 license activation + persistence | ⚠️ Stub (by design) | `appStore.ts:485-494` hardcodes `tier='pro'`; comment: "fully free… no-op stub" |
| APP-03 Rust panic hook | ✅ Fixed | `src-tauri/src/lib.rs:71` `std::panic::set_hook` |
| APP-04 unhandled-rejection/error listeners | ✅ Fixed | `src/main.tsx:22-46` |
| PM-01 delete confirms | ✅ Fixed | `AgentTab.tsx:821,914,1001` `window.confirm` |
| PM-02 orphan `agent_messages` on project delete | ✅ Fixed | `coding_commands.rs:1284-1287` explicit messages delete |
| PM-04 delete-while-running guard | ✅ Fixed | `AgentTab.tsx:813,893` `isRunning` guards |
| UX-01 Retry + error classification | ✅ Fixed | `AgentChatPanel.tsx:4477,4568`; `agentRunner.ts:2675` |
| UX-11 focus-visible / aria-label | ⚠️ Partial | 48 `focus:outline-none` hits remain (was 88) |
| P0-1 code signing / notarization | ❌ Open | `tauri.conf.json:48` `signingIdentity: "-"` (ad-hoc) |
| P0-2 auto-update | ⚠️ Partial | `tauri-plugin-updater = "2"` in `Cargo.toml:27`; endpoints/pubkey/verification unverified |
| P0-3 crash-reporting sink | ❌ Open | no sentry/GlitchTip; panic hook writes locally only |
| P0-4 run-log export | ❌ Open | no export action in `AgentInspector` |
| P1-1 OS-level sandbox (RT-01) | ❌ Open | `sandbox.ts` policy-classification only |
| P1-2 atomic multi-file rollback (RT-04) | ❌ Open | `changeTransaction.ts` unused in main loop |
| P1-3 server-enforced gating (BE-03) | ❌ Open (by design) | 3 commented `require_feature` sites, e.g. `coding_commands.rs:673` |
| P1-4 god-component extraction | ❌ Open | `AgentChatPanel.tsx` now ~5,300 lines |
| P2-1 load/concurrency test | ❌ Open | never load-tested |
| P2-2 DB backup/recovery | ❌ Open | none |
| P2-3 IPC surface review | ⚠️ Not audited | capability allowlist unverified |
| P3-1 e2e green | ⚠️ Not run | `wdio.conf.ts` + `e2e/` exist; not run to green here |
| P3-2 real-model evals | ⚠️ Gated | `evals/tasks/real/*` behind `HAS_KEY`/`RUN_REAL` |
| P3-3 release CI | ⚠️ Unverified | `.github/` exists; pipeline not run end-to-end |

---

## 3. Three-lens hunt

### A. Logical errors — 2 found & fixed (this audit) + 1 (previous)

1. **Working-memory block accumulated one per step.** `agentRunner.ts` updated the WM only when it was the *last* message; tool results follow it, so the in-place path never fired and each step pushed a new `[WORKING MEMORY]` block. Probe on a 2-step run: `wmCount=2` → up to 80 stale WM blocks on a long run (prompt bloat + stale-state collisions).
   **Fix:** scan for the existing `[WORKING MEMORY]` block and replace in place (safe: no other injected block uses that prefix). **Test:** "keeps a single working-memory block updated in place across steps".
2. **Compaction orphaned the WM delta.** `stagedCompact`/`intraCompact`/`fullReplaceCompact` rewrite `chatMessages` and can drop the WM block, but `prevWmSnapshot` was never reset — the next step sent a *delta* (`Todos: 2/5 done` with no list) referencing state the model no longer has in context.
   **Fix:** `prevWmSnapshot = null` at all six compaction sites → next pack is full. **Test:** "sends a full working-memory pack after compaction, never a bare delta" (compaction forced deterministically via `metrics.prompt_tokens`).
3. **(Previously)** Cross-chat command leak: tool events carried no session id; AgentTab tagged with `activeSessionId`. **Fixed:** runner stamps `sessionId` at the emit chokepoint; AgentTab prefers `event.sessionId`.

**Verified-correct logic:** subagent command attribution is session-tagged (`AgentTab.tsx:1216` via `parentSessionId`), tier tool filtering is real (`filterToolsByModel` → `getToolAllowlist`), rollback stops revert only the in-flight step, mutex serializes same-session subagents.

### B. Prompt collisions — 3 found & fixed

1. **ORCHESTRATOR nudge fired on any single "and".** `complexityScore >= 1` with "single conjunction" as one signal meant "fix the bug and run tests" → *"[SYSTEM: You are the ORCHESTRATOR — do NOT do exploration or research yourself… batch_task is the DEFAULT. Do NOT list_directory yourself.]"* — forcing subagent delegation on trivial work.
   **Fix:** nudge only for `isExplorationQuery || complexityScore >= 2`. **Tests:** negative ("does not assert ORCHESTRATOR…") + positive control ("still asserts… for explicit exploration queries").
2. **Nudge demanded tools the tier doesn't expose.** `limited` tier gets neither `task` nor `batch_task` (`modelTiers.ts:204-212`), yet the nudge fired for exploration queries on any model — a contradiction: "use batch_task" (hidden) + "do NOT explore yourself" (its only option).
   **Fix:** gate on `getToolAllowlist(inferModelTier(modelName)).includes('batch_task')`. **Test:** "never asserts ORCHESTRATOR authority for tiers without batch_task".
3. **WM accumulation (see A1)** is itself a prompt collision — stale `[WORKING MEMORY]` copies contradict the current one.

**Verified-collision-free:** memory injected once at run start; provider system prompts are single source (`prompts.ts`); compaction preserves system + first user + last tool turns.

### C. Fake authorities — 3 documented (real), several claims verified genuine

**Real (not fixed — structural, tracked in roadmap):**
1. **"Sandbox" is policy/classification only** (`sandbox.ts:4-6`) — a bad `run_command` hits the real OS; dangerous patterns are flagged, not contained. Do not ship "sandboxed agent" marketing as-is. (P1-1)
2. **License tier is hardcoded `'pro'`** (`appStore.ts:487`) — any key (or none) yields a Pro badge. Intentional while free, but the badge is fake until paid tiers launch.
3. **Gating disabled, client-only if re-enabled** (`coding_commands.rs:673,745,1362`) — rate/step limits are TS-side and bypassable via DevTools unless enforced in Rust. (P1-3)

**Claims verified GENUINE (anti-fake):**
- Verification gates completion: `attempt_completion` rejected when verification fails (`agentRunner.ts:1697`).
- Trust tiers (`low/medium/high`) enforce via `checkToolPermission` before every mutation.
- Secrets redacted from tool results and memory before they reach the model (`toolExecutor.ts:1646`, `memoryStore.ts:202`).
- Auto-review deterministic pre-filter wired (`toolExecutor.ts:1718`).
- Step ceiling is real but **client-side** (bypassable — see C3).

---

## 4. Changes landed this session

| File | Change |
|---|---|
| `src/lib/coding/agentRunner.ts` | WM scan-and-replace (1 block); `prevWmSnapshot=null` at 6 compaction sites; orchestrator threshold `isExplorationQuery \|\| score>=2`; tier gate on nudge |
| `src/lib/coding/agentRunner.test.ts` | +5 regression tests (WM single block, compaction full-pack, orchestrator neg/pos/limited-tier) |
| `src/components/AgentTab/AgentTab.tsx` | (previous) `event.sessionId || activeSessionId` tagging |
| `src/components/AgentTab/AgentTab.test.tsx` | (previous) emitting-session attribution test |
| `src/components/AgentTab/SubagentsPanel.test.tsx`, `TasksPanel.test.tsx` | (previous) first coverage for the two panels |

---

## 5. Remaining gaps — recommended order

**Beta (can ship 500 users today):** nothing blocking — audit P0/P1 all landed, 953 tests green.

**Production (this repo's own DoD):**
1. P0-1 signing/notarization (trust, blocks real distribution)
2. P0-2 auto-update end-to-end (signed manifest + staged rollout)
3. P0-3 crash-reporting sink (you're blind to user crashes today)
4. P1-1 OS sandbox or drop the "sandboxed" claim (marketing risk)
5. P1-3 gating re-enabled server-side (monetization)
6. P1-2 atomic multi-file rollback; P2-1 load test; P1-4 god-component split (parallel, off critical path)

*Complementary to `AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md` (fix list) and `PRODUCTION_HARDENING_ROADMAP.md` (DoD). `zcode/` excluded.*
