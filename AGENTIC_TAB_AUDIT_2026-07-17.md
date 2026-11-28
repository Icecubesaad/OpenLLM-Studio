> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# Agentic Tab Audit — 2026-07-17

> **Scope:** root worktree (`src/`, `src-tauri/`). `zcode/` excluded.
> **Branch:** `opencode-parity` (commit `07d3210`)
> **Method:** fresh code-verified audit vs prior audits dated 2026-07-09.
> Prose compressed (caveman-speak) per user request; code refs kept exact.

---

## 1. Status verdict

| Area | Was (07-09) | Now (07-17) | Notes |
|------|------|------|-------|
| DB / session persistence | 3/10 | **8/10** | Migrations renumbered 001–023, no collisions; `usage_counts` (017) + `licenses_v2` (016) registered in `lib.rs`; gating disabled → free tier not broken |
| Agent loop intelligence | 7.5/10 | **7.5/10** | Free loop, stuck detection, recovery nudges, parallel reads, plan mode — solid; `MAX_AGENT_STEPS=40` ceiling |
| Tools / workspace ops | 7/10 | **7/10** | Broad surface, immediate-write; `git stash create` checkpoints safe (not blind `git add -A`) |
| Safety / permissions | 6→7.5/10 | **7.5/10** | `READONLY_DENIED_TOOLS` + 3 trust tiers; sandbox policy-only, no OS isolation (`sandbox.ts:4-6`) |
| Agentic tab UX | 6.5→7.5/10 | **6.5/10** | Inspector wired, editor context flows — but silent error drops, no retry on gen-fail, dead token badge, diff jank |
| Multi-turn quality | 4→8/10 | **8/10** | `buildApiChatHistory` rebuilds assistant+tool_calls+results (`chatHistory.ts:169-196`) |
| Context budget | lying | **Fixed** | `getContextBudget` uses real cloud windows + local `num_ctx` (`contextBudget.ts:72-81`) |
| Production ops (eval/gating/obs) | 4/10 | **4/10** | Thin real evals; gating disabled; no run-log export |
| **Overall ship readiness** | 4→7/10 | **6.5/10** | Core loop + persistence solid; UX regressions + god component block broad use |

**Bottom line:** agent **idea + core loop production-grade**. **Product integration ~50–60%**. 500-user complaints = UX-layer silent failures + missing affordances, NOT agent intelligence.

---

## 2. FIXED (verified in current code) since prior audits

| Prior P0 | Verification |
|---|---|
| `usage_counts` never created → chats silently lost | `src-tauri/migrations/017_usage_counts.sql` registered `lib.rs:188-189` ✅ |
| `licenses_v2` missing | `016_licenses_v2.sql` registered `lib.rs:182-183` ✅ |
| Subscription gating breaks free tier | Gating **disabled**: `coding_commands.rs:565-566`, `commands.rs:838-842`, `mcp/commands.rs:28-29` ✅ |
| Multi-turn strips tool structure | `chatHistory.ts:169-196` rebuilds `tool_calls` + tool-role results ✅ |
| Approval modes wrong | `permissions.ts:60-82` `READONLY_DENIED_TOOLS`; 3 trust tiers; true readonly deny (`permissions.ts:192-221`) ✅ |
| Context budget UI lies | `contextBudget.ts:72-81` real per-model windows ✅ |
| Message order unstable | `ORDER BY created_at ASC, id ASC` ✅ |
| Editor context not flowing | `AgentTab` omits null props → store `activeFile`/`editorSelection` flow ✅ |
| Blind git checkpoint risk | `checkpoint.ts` uses `git stash create` (snapshot, non-mutating) + `EXCLUDED_NAMES` ✅ |

---

## 3. Remaining bugs & feature gaps

### A. UI/UX layer

| ID | Sev | File:line | Bug / Gap |
|----|-----|-----------|-----------|
| **UX-01** | P1 | `agentRunner.ts:1651-1666` | Gen failures render as plain "Error: …" text bubble. No Retry, no error-type hint (no-model vs 401 vs network). |
| **UX-02** | P1 | `AgentChatPanel.tsx:3257-3263` | First-send DB-session create failure **silent**: `console.error` → `return`; user message lost, no toast, no retry. |
| **UX-08** | P1 | `PendingEditsPanel.tsx` | Per-hunk Accept/Reject are stubs applying **whole file**, not hunk. Misleads users. |
| **UX-11** | P1 | GitStatusCard, ToolCards, SessionSidebar | `focus:outline-none` everywhere strips keyboard focus; icon-only buttons lack `aria-label`. |
| **UX-03** | P2 | `SessionTokenBadge.tsx` (entire) | Built but **never imported/rendered** → no cumulative cost/token visibility. |
| **UX-04** | P2 | `AgentComposer.tsx` dial | "tokens" are `chars/4` estimate, mislabeled as tokens. |
| **UX-05** | P2 | `SessionSidebar.tsx` | Rename/delete DB failures swallowed silently. |
| **UX-06** | P2 | `AgentChatPanel.tsx` | Opaque full-screen loading flash on every session switch. |
| **UX-07** | P2 | empty state | No example/starter prompt chips. |
| **UX-09** | P2 | composer | Approval-mode toggle removed; behavior implicit. |
| **UX-10** | P2 | `ApprovalDialog.tsx` | Dual redundant approval UI for pending commands. |
| **UX-13** | P2 | `PendingEditsPanel.tsx` | Unaccepted pending edits lose actionable state on restart (not durable). |
| **UX-14** | P2 | `DiffViewer.tsx` | No word-level/inline diff. |
| **UX-15** | P2 | `DiffViewer.tsx` | O(m×n) LCS in render path → jank on large files. |
| **UX-16** | P2 | `GitStatusCard.tsx:67-68,73-74` | `console.log` debug shipped to users. |

### B. Agent runtime / harness

| ID | Sev | File:line | Bug / Gap |
|----|-----|-----------|-----------|
| **RT-01** | P2 | `sandbox.ts:4-6` | Sandbox **policy/classification only**, no OS isolation (no seccomp/Docker/sandbox-exec). Marketing risk if claiming "sandboxed agent". |
| **RT-02** | P1 | `verification.ts:122` | `DEFAULT_VERIFICATION_COMMANDS = ['npx tsc --noEmit']` **always** runs, even for Python/Rust/Go → noisy failures pollute tool results. |
| **RT-03** | P1 | `coding_commands.rs:595` vs `agentConstants.ts:16` | Local `num_ctx` default 20480 (Rust) vs `DEFAULT_EFFECTIVE_CTX=20480` (TS) aligned; BUT Rust cloud path hardcodes `num_ctx: Some(200000)` (`coding_commands.rs:582`) for **all** cloud models — gpt-5 is 400k. TS has real map; Rust doesn't. |
| **RT-04** | P2 | `changeTransaction.ts` (per grok:219) | `ChangeTransaction` (multi-file atomic apply) **unused** in main loop — agent path per-tool immediate write. No atomic multi-file rollback. |
| **RT-05** | P2 | `agentConstants.ts:7` | `MAX_AGENT_STEPS=40`. Fine for demos; long refactors hit wall, weak resume story. |
| **RT-06** | P2 | `chatHistory.ts:85-95`, `contextPacker.ts:39-42` | Token estimate `chars/4` everywhere → compaction triggers fire early/late. |
| **RT-07** | P2 | `AgentChatPanel.tsx` (4587 lines) | **God component** — session store + runner host + renderer + streaming in one. Maintainability risk high. |

### C. Backend / integration

| ID | Sev | File:line | Bug / Gap |
|----|-----|-----------|-----------|
| **BE-01** | P0→✅ | `lib.rs:182-189` | `usage_counts` + `licenses_v2` now created. RESOLVED. |
| **BE-02** | P2 | `coding_commands.rs:575-577` | `db_settings` loaded via `.ok().and_then(...)` chain — DB errors **swallowed**, silently uses defaults. No error surface to UI. |
| **BE-03** | P2 | `coding_commands.rs:565-566` | Gating disabled → no monetization guard when re-enabling paid tiers. |
| **BE-04** | P2 | `coding_commands.rs:582` | Cloud `num_ctx=200000` hardcoded for all cloud models. |
| **BE-05** | P2 | `coding_commands.rs:563` | `stream_id` passed for streaming — good. Verify Rust abort cancels generation promptly (TS `abortSignal` exists). |
| **BE-06** | P1 | `AgentTab.tsx` (per grok) | Session lifecycle mid-run isolation: switch/delete while running → orphan-chat race. Recent commits mitigate (`cd51733`, `e1d8d09`) but no hard lock. |
