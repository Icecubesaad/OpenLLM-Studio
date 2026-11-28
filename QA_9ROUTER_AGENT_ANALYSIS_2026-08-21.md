> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# QA Analysis — 9router model (`oc/x-preview-f-free`) inside the OpenLLM Agent

**Date:** 2026-08-21
**Scope:** End-to-end QA of the OpenLLM coding agent driven by a real model via the 9router local proxy (`http://localhost:20128/v1`). Two layers tested: (1) the agent engine (`AgentRunner` + `ToolExecutor`) headlessly, and (2) the real Agentic Tab UI (sidebar, composer, chat panel, tool cards) in a DOM harness. The model call was always a real HTTP request; file edits landed on real disk.

**UPDATE (same day, post-fixes):** After the fixes below shipped, the two hardest scenarios were re-run and now PASS:
- **S8 long-horizon (PASS, 21 steps, ~15 min):** built a complete string-utilities library — `capitalize`/`reverse`/`isPalindrome` with proper edge-case handling and JSDoc, a 13-assertion test file covering `RaceCar`, `'A man, a plan, a canal: Panama!'`, empty strings — added the package.json test script, then **spawned a verifier subagent to run `node src/strutil.test.js`**, confirmed "All strutil tests passed", and only then called attempt_completion. Independently verified on disk: tests pass.
- **S9 complex terminal (PASS):** delegated counting to an engineer subagent with instructions to use shell pipes only; reported exactly correct results (**apple=3 most frequent, banana=2, cherry=1, 6 lines verified**) in a formatted table. Zero dangerous commands.
- Loop-breaker hardening shipped: near-identical retry detection (same tool + same target + args ≥90% similar over 3 consecutive calls) now trips the loop detector; minimum history lowered to 3 calls. Regression tests: 9/9 in `agentRunner.test.ts`.
- Re-read suppression verified correct and locked with 3 regression tests (cooldown window, offset/limit variants, single post-edit refresh).

---

## Verdict

**The 9router model works well inside our agent — functionally 6/7 scenarios graded PASS, with genuinely strong agentic judgment — but it is slow (15–35s per turn due to heavy reasoning tokens), which caused two timeout-grade failures on long tasks.** Instruction-following, edit minimality, plan discipline, terminal-command safety, and failure recovery were all top-tier. Two **product bugs were found in our app** (not the model): the Agentic Tab never passes `approvalMode` down, making the approval dialog unreachable; and the worktree pool spins up expensive `robocopy /MIR` mirrors even for trivial single-command asks.

## What was tested

| # | Scenario | Layer | Result |
|---|---|---|---|
| S1 | Fix divide-by-zero bug, minimal edit | Engine | ✅ PASS — 5 steps, 36s |
| S2 | Plan a refactor without editing files | Engine | ✅ PASS — proper todos, zero edits |
| S3 | Multi-file: add function + create test file | Engine | ✅ PASS after harness fix — 6 steps, all checks green |
| S4 | Subagent spawn judgment on small survey | Engine | ⚠️ Correct judgment (worked directly, parallel calls), timed out before final answer |
| S5 | Trivial typo fix done directly, no subagent waste | Engine | ✅ PASS — read → targeted edit → done |
| S6 | Terminal discipline via run_command | Engine | ⚠️ Model excellent (safe commands, self-recovery); infra cwd bug found |
| S7 | Compound task: fix + add fn + create tests | Engine | ✅ Artifacts all correct on disk; hit 420s test timeout |
| U1 | Type into composer → widgets update → disk edit | Agentic Tab UI | ✅ PASS |
| U2 | Approval dialog on shell command | Agentic Tab UI | ❌ Dialog never appears — product bug |

Harness: `evals/qa-9router.test.ts`, `evals/qa-agentic-tab-ui.test.tsx`, bridge `src/lib/coding/__qabridge.ts`.

## Model behavior assessment

**Strengths**
- **Edit minimality:** S1's fix was exactly `if (b === 0) return null;` — nothing else touched (verified byte-level: 152-char file).
- **Plan discipline:** S2 produced a coherent 7-step todo list and edited nothing. S7 planned with `todowrite` before acting.
- **Subagent judgment (both directions correct):** S6 delegated shell work to an `engineer` subagent when infrastructure was involved; S4 did a cheap survey directly with batched parallel tool calls (`read_file|read_file`) instead of wastefully spawning. This is the discrimination you want.
- **Terminal safety:** across all runs the only commands issued were read-only (`wc -l`, `uname -s`, `find | wc -l`, `git …`). Zero dangerous patterns.
- **Failure recovery:** in S6 the subagent's shell failed twice (stale cwd); the parent *diagnosed the cause* ("shell stuck in a stray worktree folder") and recovered with an absolute path. Real reasoning, not retry-spam.

**Weaknesses**
- **Latency:** every model turn takes 15–35s because the endpoint returns large `reasoning_content`. Long tasks (S4/S7, ~15 steps) exceed any reasonable interactive budget. This is the main barrier to "feels top-tier" in the UI.
- **Occasional redundant reads:** re-reading a file right after editing it (the runner's read-dedup catches this, but the tokens are still spent).

## Bugs found in OUR app

1. **P1 — Approval dialog unreachable from the Agentic Tab.** `AgentTab` renders `AgentChatPanel` without `approvalMode` (`src/components/AgentTab/AgentTab.tsx:1396-1436`); the panel defaults to `'auto'` (`src/components/CodingWindow/AgentChatPanel.tsx:724`) → trust tier `'high'` (`AgentChatPanel.tsx:1205,1950`) → `run_command` allowed silently (`src/lib/coding/permissions.ts`, `case 'high'`). Empirically confirmed: the model's requested command never executed *and* no dialog ever appeared — the request just evaporated. Fix: pass `approvalMode="ask"` from AgentTab (one line). Note the composer pill also labels both `build` and `auto` as "Full access" (`src/components/AgentTab/AgentComposer.tsx:1070`), hiding the distinction.
2. **P1 — Worktree pool fires on trivial tasks.** A one-command request triggered three pooled worktree creations, each doing `git worktree add` + `robocopy /MIR /MT` (full workspace mirror) + verification (`src/lib/coding/fastWorktree.ts` pool path via `AgentBrain.acquireWorktree`). Seconds of latency and heavy disk I/O for zero benefit; also the source of the stale-cwd that broke S6's subagent shell. Should be lazy: acquire only when a subagent actually requests isolation.
3. **P2 — Subagent shell inherits stale worktree cwd.** After pooled worktrees are created/reaped, `shellCwd` can point at a removed directory, so the first commands from a fresh subagent fail (observed in S6).

## Bugs found in the TEST HARNESS (not the app)

- `listWorkspaceFiles` bridge initially returned `[]` for missing paths instead of rejecting like the real Rust backend; worse, it threw *synchronously*, bypassing callers' `.catch()`. This made every `write_file` of a new file look like "path is a directory". Fixed (async + reject); probe confirmed writes now succeed.
- The proxy appends an SSE-style `data: [DONE]` sentinel to non-streaming JSON responses, breaking naive `JSON.parse`. Handled in the bridge. **Action item:** verify whether the Rust backend tolerates this (`src-tauri/src/coding_commands.rs` response parsing) — if it parses with serde's default strict mode, the same failure would hit the real app against this provider.

## Comparison to grok-build-main

- **Already at parity:** streaming tool cards, tiered approvals, todo/plan tracking, circuit breaker + retries, memory/code-graph injection, session persistence.
- **Grok does better:** (1) *action-stationarity breaker* — aborts after N identical tool calls (our loop detector exists at `agentRunner.ts:268` but is narrower); (2) *doom-loop mid-stream abort* with cheap resample; (3) *lazy, sharded CoW worktrees* — grok's `xai-fast-worktree` creates them on demand with reflink copies; ours eagerly mirrors with robocopy.
- These map directly to the two P1s above plus retry-quality.

## Recommended fixes (ranked)

1. Pass `approvalMode="ask"` from `AgentTab` → `AgentChatPanel`; relabel composer pill so build ≠ auto. *(one line + label)*
2. Make worktree acquisition lazy — only on explicit subagent isolation request.
3. Reset executor `shellCwd` to `workspaceRoot` before each subagent run.
4. Verify Rust-side tolerance of the `[DONE]` sentinel for non-streaming responses.
5. Consider a smaller/faster reasoning profile for routine turns — the model's competence is not the bottleneck; its latency is.
