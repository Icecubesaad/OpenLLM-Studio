# Subagent System — Worktree, Sync, Dedup & Efficiency Audit

Date: 2026-08-19
Branch: `subagents` (uncommitted working tree — fixes in progress vs `HEAD`)
Scope: `src/lib/coding/subagents.ts`, `agentRunner.ts`, `toolExecutor.ts`, `fastWorktree.ts`, `resilience.ts`, `agentBrain.ts`, `verification.ts`, `agentConstants.ts`
Method: every claim below is code-verified against the **current working tree** (not the earlier audit docs). Each verdict cites `file:line` of the governing code.
Excluded: `zcode/`, `node_modules/`, tests in `to-be-reviewed/`.

> Note: `docs/SUBAGENT_SYSTEM_ROBUSTNESS_AUDIT.md` (same date) described these bugs *before* the present fixes. Several items below are now **fixed in the dirty working tree** — audit against the working tree, not `HEAD`.

---

## 1. Status summary

| ID | Claim (as reported) | Verdict (working tree) | One-line evidence |
|---|---|---|---|
| H1 | `releaseWorktree` matches by id, not path → worktree leaks | ✅ **FIXED** | `fastWorktree.ts:198-210` now resolves by id **or** path |
| H2 | engineer edits never merged back | ✅ **FIXED** | `fastWorktree.ts:295-336` `mergeWorktreeBack` + called at `subagents.ts:1417-1425` |
| H3 | verification runs in the wrong workspace | ✅ **FIXED** | `subagents.ts:1341-1344` passes `effectiveWorkspaceRoot` |
| F1 | main runner dedup only covers `read_file` | ⚠️ **PARTIAL** | `agentRunner.ts:1923-1938` covers grep/glob/search/web, but symbol/LSP/process reads still not deduped |
| F2 | breaker vs 429 backoff fight | ⚠️ **PARTIALLY FIXED + NEW BUG** | `agentBrain.ts:534` excludes transient from breaker; but `agentRunner.ts:1440` breaker-recovery branch is now **unreachable** |
| F3 | dedup misses webfetch/websearch/memory_recall + `file_pattern` | ✅ **FIXED** | `agentRunner.ts:1923-1938`, `subagents.ts:520-541` |
| F4 | `classifyGenerationError` missing classes | ✅ **MOSTLY FIXED** | `agentRunner.ts:86-91` adds 5xx + breaker classes |
| F5 | subagent loop missing 5xx/timeout retry | ✅ **FIXED** | `subagents.ts:1049-1067` `isTransientModelError` backoff |
| M1 | no 5xx retry (runner) | ✅ **FIXED** | `agentRunner.ts:1456-1461` |
| M2 | session subagent count never decrements | ⚠️ **PARTIAL** | decrement added `subagents.ts:1403-1405`, but sits **outside** the `try/finally` — exception paths still leak |
| M3 | `recentFileReads` unbounded | ✅ **FIXED** | `toolExecutor.ts:243-251,317-334`; `agentRunner.ts:597-608` |
| M4 | no global concurrency throttle | ❌ **BROKEN (attempted but ineffective)** | `subagents.ts:159-164,933` — cap never gates (see §NEW) |
| M5 | sync `task` has no try/catch | ❌ **STILL UNFIXED** | `toolExecutor.ts:1278` |
| F7 | webfetch has no retry | ⚠️ **PARTIAL** | webfetch now retries (`toolExecutor.ts:2641-2664`); `webSearchTool` still does not |

---

## 2. H — Correctness / leaked work (details)

### H1. Worktree release leak — FIXED in working tree
Old bug: `agentBrain.acquireWorktree` returns `wt.path`, callers store it as `worktreeId`, `releaseWorktree` matched only `w.id` → find returned `undefined` → worktree never marked `idle` → `gc()` (which only removes non-active) never reaped it.

Current evidence it is fixed:
- `fastWorktree.ts:198-200` — `resolveWorktree(idOrPath)` matches `w.id === idOrPath || w.path === idOrPath`.
- `fastWorktree.ts:203-210` — `releaseWorktree` uses `resolveWorktree`, sets `idle`, clears session.
- `subagents.ts:1425` — `brain.releaseWorktree(worktreeId)` invoked after merge-back.

**Residual (low):** `fastWorktree.ts:221` `this.pool = this.pool.filter((w) => w.id !== worktreeId)` filters by pool *id* while the public API accepts paths — `removeWorktree(path)` leaves the record behind. Only `gc()` passes `wt.id` (`fastWorktree.ts:233`), so `gc()` is safe today. Also `gc()` skips `active` worktrees (`fastWorktree.ts:232`), so a worktree whose subagent **throws** (never reaches release — see M2 residual) is never reclaimed even past `maxAgeSecs`.

### H2. Worktree edits never merged back — FIXED
- `fastWorktree.ts:295-336` — `mergeWorktreeBack`: `git status --porcelain`, copies changed files into the main tree.
- `subagents.ts:1417-1425` — called after the run loop: `const merge = await brain.mergeWorktreeBack(worktreeId);` then `brain.releaseWorktree(worktreeId)`.
- `subagents.ts:766-780` — engineer isolation routes `effectiveWorkspaceRoot` into the worktree.

**Residual:** `getWorktreeDiff` (`fastWorktree.ts:273`) and `syncWorktree` (`fastWorktree.ts:260-269`) are defined but **never called** anywhere in `src/` — dead code that can drift from the merge path. `gc()` (`fastWorktree.ts:226-238`) only removes non-active worktrees; `warmPool` (`fastWorktree.ts:241-257`) called at brain init (`agentBrain.ts:152`).

### H3. Verification in wrong workspace — FIXED
- `subagents.ts:1341-1344` — `runVerificationGate({ workspaceRoot: effectiveWorkspaceRoot, paths })` on subagent completion; verified against the worktree for isolated engineers.

---

## 3. Efficiency / rate-limit cluster

### F1. Main runner dedup only covers `read_file` — PARTIAL (improved, not complete)
- Fixed: `agentRunner.ts:1923-1938` `MAIN_DEDUP_TOOLS = grep, glob, search_code, search_codebase, webfetch, websearch, memory_recall` (+ `file_pattern` in the key per `agentRunner.ts:1929-1930`) and `read_file` cooldown (`agentRunner.ts:1892-1918`).
- **Missing read tools in the MAIN loop:** `find_symbol`, `get_callers`, `get_callees`, `get_implementations`, `blast_radius`, `lsp`, `read_process_output`, `list_processes`, `list_directory` are NOT in `MAIN_DEDUP_TOOLS` (`agentRunner.ts:1923-1926`) — the model can repeat identical symbol/LSP/process reads with no short-circuit.
- Subagent dedup set (`subagents.ts:520-528`) has the same hole: `find_symbol`, `get_callers`, `lsp`, `read_process_output` etc. are absent from `DEDUP_SEARCH_TOOLS`. So `F1` is only half-closed.

### F2. Circuit breaker vs 429 backoff — conflict resolved, but a NEW dead branch
- `agentBrain.ts:527-535` — `shouldCountFailure: (err) => !isTransientModelError(err)` — 429/5xx/timeout never trip the breaker. The reported conflict is gone.
- **NEW BUG (§NEW issues):** `agentRunner.ts:1440-1445` expects `err instanceof CircuitBreakerOpenError` to wait out the breaker — but `brain.wrapLlmCall` → `executeWithFallback` (`resilience.ts:451-469`) **rewraps the class**: the fallback re-throws a new `Error` (`agentBrain.ts:521-525`), so the `instanceof CircuitBreakerOpenError` branch at `agentRunner.ts:1440` is unreachable. Breaker-open surfaces as a plain `Error("[CIRCUIT BREAKER]...")` and hard-fails after the ordinary attempt loop.

### F3. web/memory/file_pattern dedup — FIXED
- `agentRunner.ts:1923-1938`; `subagents.ts:524-540` — both include webfetch/websearch/memory_recall and `file_pattern` in the key. Verified call at `subagents.ts:1182`.

### F4. classifyGenerationError missing classes — MOSTLY FIXED
- `agentRunner.ts:72-93` — now covers 401, model-not-found, network/timeouts, 429, 5xx (500/502/503/504/505), circuit breaker.
- **Residual:** no hint class for 402/insufficient-quota or context-length-exceeded; those fall through to the raw string (low priority).

### F5. Subagent loop 5xx/timeout retries — FIXED (retry present)
- `subagents.ts:1049-1067` — `isTransientModelError` retry loop, exponential backoff (`2^rateLimitRetries`, cap 30s, jitter), `step--` so the wait doesn't consume the step budget. Transient classification at `resilience.ts:234-246`.
- Caveat: retries pause inside the per-session mutex (`callWithMutex` at `subagents.ts:1043-1048`), so a long backoff holds the session's model slot — intended, but worth noting for latency.

### F7. webfetch — FIXED; websearch NOT
- `toolExecutor.ts:2641-2664` — webfetch retry (2 attempts, exponential + jitter, overall 15s timeout via `Promise.race`).
- **Residual:** `webSearchTool` (`toolExecutor.ts:2667-2683`) still has **no retry and no timeout** — same bug class as F7 for websearch.

---

## 4. M — Medium items

### M1. No retry on 5xx (main runner) — FIXED
- `agentRunner.ts:1456-1461` — `isTransientModelError` catches 5xx + timeout, exponential backoff to `MAX_RATE_LIMIT_RETRIES` (5, `agentConstants.ts:27`) with jitter.
- `agentRunner.ts:1438-1445` — breaker-open gets its own 10s wait retry (see F2 caveat: unreachable due to error rewrapping).

### M2. Session subagent count never decrements — PARTIAL
- `subagents.ts:186-193` defines `decrementSessionCount`; called at `subagents.ts:1405` after the loop; `runBatchSubagents` also respects the cap at `subagents.ts:1516-1527`.
- **Residual:** decrement is *outside* the `try/finally` whose `finally` releases the global slot (`subagents.ts:1398-1401`). If `runSubagent` throws inside the loop (e.g. from `stagedCompact`, `executor.*`, verification) the session permanently burns one cap slot.

### M3. Unbounded read tracking — FIXED
- `toolExecutor.ts:247-251` (MAX_RECENT_FILE_READS=2000, LRU eviction at `317-334`) and `agentRunner.ts:597-608` (MAX_RECENT_READS=200). Bounded now.

### M4. Global concurrency throttle — BROKEN (attempted)
- `subagents.ts:155-176` — MAX_GLOBAL_SUBAGENT_CONCURRENCY=6 + queue.
- **Bug:** `acquireGlobalConcurrency()` (`subagents.ts:159-167`) is *not* async; at cap it returns a `Promise` cast `as unknown as void`, and the call site `subagents.ts:933` invokes it **without `await`** — the wait promise is discarded, so nothing actually gates. Batch children (`runBatchSubagents`, `subagents.ts:1537-1542`) never call it at all.
- **Fix direction:** make it return `Promise<void>` and `await` at `subagents.ts:933` (and acquire a slot per batch member).

### M5. Sync task still has no try/catch — CONFIRMED
- `toolExecutor.ts:1278-1293` — sync `task` awaits `runSubagent` directly. Background path catches via `.catch` (`subagents.ts:1483-1489`); batch uses `Promise.allSettled` (`subagents.ts:1537-1552`); but a rejection in the sync path propagates straight into the parent tool loop. **Still present.**

---

## 5. NEW similar issues found (same clusters)

1. **M4 is actually broken (throttle never blocks)** — `subagents.ts:159-167,933`. Promises discarded, no await; queue never gates.
2. **Circuit-breaker-open branch is dead code** — `agentBrain.ts:521-525` + `resilience.ts:451-469` rewrap `CircuitBreakerOpenError` → `agentRunner.ts:1440` `instanceof` never fires.
3. **M2 decrement + worktree release are outside the guarded section** — any non-model exception in the loop leaks the session count AND the worktree (release only runs at `subagents.ts:1417-1425`; the `finally` at 1398-1401 only releases the global slot). A thrown subagent leaves an `active` worktree that `gc()` will never reap (`fastWorktree.ts:240`).
4. **Dedup gaps remain for symbol/LSP/process reads** in both the main loop (`agentRunner.ts:1923-1926`) and subagent `DEDUP_SEARCH_TOOLS` (`subagents.ts:520-528`).
5. **websearch has no retry/timeout** (`toolExecutor.ts:2667-2683`) — mirrors old F7.
6. **`list_directory` missing from `MAIN_DEDUP_TOOLS`** (`agentRunner.ts:1923-1926`) even though grep/glob are present — repeated full-directory listings burn tokens.
7. **`removeWorktree` pool-filter keyed on `id` while the public API accepts paths** (`fastWorktree.ts:221`) — safe today only because `gc()` passes `wt.id`.

---

## 6. Verification notes
- All line numbers are for the **current working tree** on branch `subagents` (audited 2026-08-19). Git status at audit time: `subagents.ts`, `agentRunner.ts`, `toolExecutor.ts`, `AgentInspector.tsx`, etc. modified but uncommitted vs `HEAD` (`1e18411`).
- Test suite / `tsc --noEmit` were **not** run for this document (audit-only). Recommend red→green regression tests for: M4 (await gate), M2 (decrement in `finally`), breaker-error class fidelity, websearch retry, dedup for symbol/LSP reads.