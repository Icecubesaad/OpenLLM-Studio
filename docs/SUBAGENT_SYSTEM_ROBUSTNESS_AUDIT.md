# Subagent / Delegation System — Robustness Audit

Date: 2026-08-19
Scope: `src/lib/coding/subagents.ts`, `toolExecutor.ts` (task / batch_task / wait_tasks), `agentBrain.ts`, `agents.ts`, `fastWorktree.ts`, `verification.ts`, `resilience.ts`, `src-tauri/src/optimization.rs`.
Excluded: `zcode/` per instructions.

This audit hunts for the same bug class that was just fixed (subagents re-reading files / repeating greps with no dedup, and dying instantly on 429s): redundant/wasteful work, hard-fail paths, missing retry/backoff, and robustness gaps. Findings are ordered by impact. Line numbers are current as of the audit date.

---

## HIGH IMPACT

### H1. Worktree release is a no-op — worktrees leak and are never GC'd
- **Bug:** `agentBrain.acquireWorktree` returns `wt.path` (a string), which `runSubagent` stores as `worktreeId`. On completion it calls `brain.releaseWorktree(worktreeId)`, which forwards to `FastWorktreeManager.releaseWorktree`, which does `this.pool.find((w) => w.id === worktreeId)`. The record `id` is `wt-<timestamp>`; the passed value is the filesystem **path**. The find never matches, so the worktree is never returned to `idle`.
- **File:line:** `subagents.ts:720-723` (stores `wtPath` as `worktreeId`), `subagents.ts:1353` (release call), `agentBrain.ts:552-566` (path passthrough), `fastWorktree.ts:194-201` (release matches by `id`), `fastWorktree.ts:223` (`gc()` only removes `status !== 'active'`).
- **Why it's a problem:** Because release never sets `idle`, `acquireWorktree` (fastWorktree.ts:178-191) never finds an idle pool entry and creates a **brand-new worktree for every engineer subagent**. Each stays `active` forever, so `gc()` never removes it. Over a session with many engineer spawns this grows unboundedly on disk (full repo copies + git worktree refs), leaking disk and processes with no cleanup.
- **Fix:** Have `acquireWorktree` return the `WorktreeRecord` (or its `id`), and pass that id to `releaseWorktree`. Alternatively, match by `path` in `releaseWorktree`. Add a defensive GC that also reclaims `active` worktrees whose owning subagent has terminated.

### H2. Worktree-isolated engineer edits are never merged back — work is silently lost
- **Bug:** The `engineer` agent declares `isolation: 'worktree'` (`agents.ts:172`). `runSubagent` sets `effectiveWorkspaceRoot` to the worktree (`subagents.ts:714-728`) and all its edits land there. Nothing ever applies those changes back to the parent's main workspace: `getWorktreeDiff` and `syncWorktree` are defined (`fastWorktree.ts:251-274`) but **never called anywhere** in the codebase. The parent continues reading/editing the main workspace and never sees the engineer's work.
- **File:line:** `agents.ts:172`, `subagents.ts:714-728`, `fastWorktree.ts:251-274` (unused), `subagents.ts:1348-1357` (release path does no merge).
- **Why it's a problem:** A delegated engineer's implementation is effectively discarded. This is a correctness bug, not just an efficiency one — it can silently "complete" a task whose changes never reach the user's working tree.
- **Fix:** After `runSubagent` completes for a worktree-isolated agent, apply the worktree diff back to the main workspace (or `git diff` from the worktree and patch the main tree), then release. Until that merge path exists, worktree isolation for `engineer` should be disabled.

### H3. Subagent verification gate runs in the wrong workspace (and silently passes on infra error)
- **Bug:** In the `attempt_completion` verification gate, `runVerificationGate` is called with `workspaceRoot` (the original/main workspace) and the raw edited paths, but the subagent runs in `effectiveWorkspaceRoot` (the worktree for `engineer`). Verification therefore checks files that were **not** edited in that workspace. On a worktree run this yields false PASS (checking unmodified files) or false FAIL (file absent from main tree). Separately, the whole gate is wrapped in a `try/catch` that swallows errors and lets the subagent complete **unverified**.
- **File:line:** `subagents.ts:1284-1287` (`workspaceRoot` + `editedFilesThisSubagent`), `subagents.ts:1302-1304` (swallow on throw), `subagents.ts:714-728` (effective workspace is the worktree).
- **Why it's a problem:** The verification gate is the main guard against shipping broken code. Running it against the wrong tree makes it meaningless for the exact agent (engineer) that most needs it, and the swallow-on-error path turns a transient infra failure into an unverified "PASS".
- **Fix:** Pass `effectiveWorkspaceRoot` to `runVerificationGate`. On infra error, either retry with backoff or surface the failure to the subagent rather than silently completing.

### H4. Structured parent context is dead code — planState / recentSearches / pendingEdits never reach subagents
- **Bug:** `buildRichContextSeed(parentContext, contextSeed)` (`subagents.ts:432-448`) is only invoked when `parentContext` is truthy (`subagents.ts:751-753`), but **no caller ever passes `parentContext`**. The `task` and `batch_task` paths in `toolExecutor` build only a plain `contextSeed` string from `recentFileReads` and pass `contextSeed:` (never `parentContext:`).
- **File:line:** `subagents.ts:432-448`, `subagents.ts:751-753`; `toolExecutor.ts:1216-1227` (task), `toolExecutor.ts:1333-1365` (batch). `grep` confirms zero `parentContext` callers outside `subagents.ts`.
- **Why it's a problem:** The advertised rich inheritance (recent searches, current plan state, pending edits) is never delivered. Subagents re-run searches the parent already performed and start without knowledge of the plan or uncommitted edits — exactly the redundant-work class this system was meant to fix.
- **Fix:** In the executor, build a structured `ParentContext` from the parent's `recentFileReads`, recent searches, plan state, and pending edits, and pass it through `runSubagent`/`runSubagentBackground`/`runBatchSubagents`.

### H5. Cross-subagent dedup is not enforced — batch members re-read the same files and re-grep independently
- **Bug:** Each `runSubagent` creates a **fresh** `dedupState` (`subagents.ts:867`). The parent's file reads are passed only as an advisory `contextSeed` string ("Files already read: … Do NOT re-read"), which is a prompt hint, not an enforced short-circuit. `subagentDedupCheck` only consults the local per-run `dedupState`. So 2-3 batch subagents independently re-read the same files and re-run the same greps that the parent (and each sibling) already did.
- **File:line:** `subagents.ts:867` (per-run state), `subagents.ts:498-541` (dedup only local), `toolExecutor.ts:1216-1219` / `1333-1336` (advisory-only seed).
- **Why it's a problem:** The just-fixed dedup only helps within a single subagent's own run. The highest-waste case — a batch of explorers all touching the same files — is still fully redundant, burning steps, tokens, and rate-limited calls.
- **Fix:** Seed each subagent's `dedupState.readFiles` from the parent's `recentFileReads`, and share each batch member's `filesRead` with its siblings (or pass them in the parent context so `subagentDedupCheck` can enforce them).

---

## MEDIUM

### M1. Subagent model-call loop retries only 429 — other transient errors hard-fail the whole subagent
- **Bug:** The model-call `catch` retries only when the error matches `/rate.?limit|429|too many requests/i` (`subagents.ts:998-1006`). Any other transient error (5xx, network reset, timeout) falls through to `rollbackStep()` + `break`, terminating the subagent with an error.
- **File:line:** `subagents.ts:993-1011`.
- **Why it's a problem:** A single 502/ECONNRESET kills an entire delegated run even though retrying the identical step would succeed. The shared `retryWithBackoff` helper (`resilience.ts:277`) exists but is not used here.
- **Fix:** Extend the retry predicate to 5xx/network errors (with the same exponential backoff + step-budget preservation), or wrap the call in `retryWithBackoff`.

### M2. Session subagent count never decrements — the cap becomes a permanent lockout
- **Bug:** `incrementSessionCount` only ever increments (`subagents.ts:152-157`); there is no decrement anywhere. `runSubagent` rejects a spawn once the count reaches `getMaxSubagentsPerSession()` (`subagents.ts:707-709`). `cleanupBackgroundSubagents` only deletes sessions whose count is `<= 0` (`subagents.ts:273-277`), which never happens, so the map also grows with every session id.
- **File:line:** `subagents.ts:152-157`, `subagents.ts:707-709`, `subagents.ts:273-277`; `agents.ts:308-314` (cap = 20).
- **Why it's a problem:** The 20-subagent cap is effectively a **lifetime** cap per session. A long session that legitimately spawns >20 subagents is permanently blocked from all further `task`/`batch_task` calls, even after every subagent has completed. There is no way to reset it within the session.
- **Fix:** Decrement the count when a subagent run finishes (in `runSubagent`'s `finally`), making it a concurrent cap, or provide an explicit reset on session end. Also remove the dead `count <= 0` cleanup branch.

### M3. Unbounded context-seed bloat — the parent's full session read-list is injected into every subagent
- **Bug:** `recentFileReads` is an uncapped session-scoped `Set` (`toolExecutor.ts:313-318`, `trackFileRead` never trims). The `task`/`batch_task` paths serialize the entire list into `contextSeed` and inject it into **every** subagent as "Files already read: …" (`toolExecutor.ts:1216-1219`, `1333-1336`; `subagents.ts:760-762`).
- **File:line:** `toolExecutor.ts:313-318`, `toolExecutor.ts:1216-1219`, `toolExecutor.ts:1333-1336`, `subagents.ts:760-762`.
- **Why it's a problem:** In a long session with many parent reads, every spawned subagent carries a large, mostly-irrelevant file list, wasting tokens and KV-cache space per subagent. It also partially defeats the dedup intent by flooding context.
- **Fix:** Cap the seed to the most recent N (e.g., 25) reads, and route it through a budgeted structured `ParentContext` instead of an unbounded string.

### M4. No global concurrency throttle vs. the server's `parallel_slots` — resource-exhaustion risk
- **Bug:** Batch members run on **derived child session IDs** so they bypass the per-session model mutex (`subagents.ts:1466-1467`, `toolExecutor.ts:1352`), and background subagents likewise (`toolExecutor.ts:1242`). There is no global cap on concurrent model calls. The Rust server derives `parallel_slots` from VRAM (max 3; `optimization.rs:38-43`, `108-114`), and `MAX_PARALLEL_SUBAGENTS = 3` (`agents.ts:319`) is per-batch, not global.
- **File:line:** `subagents.ts:1462-1469`, `toolExecutor.ts:1242`, `toolExecutor.ts:1352`, `optimization.rs:38-43`, `optimization.rs:108-114`, `agents.ts:319`.
- **Why it's a problem:** Multiple sessions/tabs each spawning up to 3 concurrent subagents can push many concurrent model requests onto a 1-3 slot server. The server queues them (cont-batching), but every queued request's context is held in memory; on a small VRAM/CPU machine this can OOM the inference server or cause long timeouts.
- **Fix:** Expose `parallel_slots` to the JS side and enforce a global concurrent-subagent budget (a semaphore across sessions) that respects it.

### M5. Sync `task` awaits `runSubagent` without a guard — a rejection can propagate into the parent loop
- **Bug:** In synchronous mode, `task` does `await runSubagent(...)` directly (`toolExecutor.ts:1266-1281`) with no `try/catch`. `runSubagent` normally returns a result rather than throwing, but any unexpected rejection (e.g., an unguarded error outside the model-call `try`) would propagate up through `executeToolWithLimits` and break the parent's tool execution.
- **File:line:** `toolExecutor.ts:1266`.
- **Why it's a problem:** The batch and background paths are protected (`Promise.allSettled` / `.catch`), but the synchronous `task` path is the one place a subagent crash can take down the parent.
- **Fix:** Wrap the sync `runSubagent` call in `try/catch` and convert a rejection into a failed `SubagentResult`, matching the batch path.

---

## LOW

### L1. Running background subagents are orphaned across sessions / project switches
- **Bug:** `runSubagentBackground` is fire-and-forget (`subagents.ts:1405-1416`). Cleanup only removes **finished** handles (`subagents.ts:263-279`); a subagent still `running` survives a project switch and keeps calling the model. `clearSubagentActivities` clears UI cards only, not the running work (`subagents.ts:418-429`; wired in `AgentTab.tsx:1210-1220`).
- **File:line:** `subagents.ts:1405-1416`, `subagents.ts:263-279`, `AgentTab.tsx:1210-1220`.
- **Why it's a problem:** A background subagent dispatched just before a project switch keeps consuming model/API resources and its handle lingers in the registry until it happens to finish and the next 5-minute cleanup runs.
- **Fix:** Abort background subagents on session end / project switch (they already carry the parent's `abortSignal`, `toolExecutor.ts:1250`), and remove `running` handles for abandoned sessions.

---

## What was checked and found OK (no action)
- Batch/background result collection is robust: `runBatchSubagents` uses `Promise.allSettled` (`subagents.ts:1464-1479`), parallel tool execution uses `Promise.allSettled` (`subagents.ts:1187-1206`), and `runSubagentBackground` has a `.catch` (`subagents.ts:1410-1416`). One failing member does not hide siblings.
- 429 retry with exponential backoff + jitter and step-budget preservation is present (`subagents.ts:998-1006`).
- Activity registry has a retention cap and is pruned (`subagents.ts:332-345`); background handles are reaped on an interval and on project change (`AgentTab.tsx:1210-1220`).
- Subagent activity is tagged with the parent session and uses a unique `stream_id` so streaming tokens don't leak into the parent chat (`subagents.ts:815-828`, `986`).
