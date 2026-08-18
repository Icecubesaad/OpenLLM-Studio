# Agent Runtime Robustness Audit

Date: 2026-08-19
Target: the bug class where the agent does redundant/wasteful work, or dies/fails
hard where it should retry or degrade gracefully. Production app (~500 users).

Scope: `src/lib/coding/` agent runtime ( explicitly excluded `zcode/` ).

Context: a prior bug was fixed where **subagents** re-read files and repeated greps
(no dedup) and died instantly on 429s (no backoff). This audit re-checks that class
across the whole runtime and looks for MORE instances of it.

Summary: the subagent path (`subagents.ts`) is now well-protected, but the **main
agent runner** (`agentRunner.ts`) only dedups `read_file` — every other read/search
tool is still called redundantly. And the circuit breaker (`agentBrain.ts` +
`resilience.ts`) is mis-calibrated for 429s and actively fights the runner's own 429
backoff, which can hard-fail a run on a transient provider hiccup.

---

## Findings (ordered by impact)

### F1 — HIGH: Main agent runner dedups ONLY `read_file`; all other read/search tools are called redundantly

- File: `src/lib/coding/agentRunner.ts:1862-1925` (the cooldown block handles only
  `read_file`; `recentReads`/`recentEdits` maps track only file paths).
- The subagent path has full dedup (`subagents.ts` `subagentDedupCheck` +
  `DEDUP_SEARCH_TOOLS` at `subagents.ts:484`), but the **main runner** has no dedup
  for `grep`, `glob`, `list_directory`, `search_code`, `search_codebase`, `webfetch`,
  `websearch`, or `memory_recall`. The `REREAD_COOLDOWN_STEPS` cooldown
  (`agentConstants.ts:289`) only gates re-reads.
- Why it's a problem: the main agent can re-run the same grep, glob the the same
  pattern, list the same directory, fetch the same URL, or recall the same memory
  repeatedly — each repeat burns a step, context tokens, and a rate-limited API
  call. This is the exact same class of bug that was fixed for subagents but is
  still live in the main runner — the highest-traffic path.
- Fix: mirror `subagentDedupCheck` in the runner. Add a `searchSeen` map keyed by
  `${toolName}:${normalizedPath}|${pattern}` for grep/glob/list_directory/
  search_code/search_codebase, a URL key for webfetch, and a query key for
  websearch/memory_recall. Apply the same cooldown-window + edit-invalidation
  semantics as the existing read_file logic (skip with a "you already ran this
  exact search" message).

### F2 — HIGH: Circuit breaker is mis-calibrated for 429s and fights the runner's own 429 backoff (can hard-fail a run)

- File: `src/lib/coding/agentBrain.ts:514-532` (`wrapLlmCall`), backed by
  `resilience.ts` `executeWithFallback` + `CircuitBreaker`.
- `wrapLlmCall` wraps every LLM call in a breaker with `failureThreshold: 3,
  windowMs: 60_000, openDurationMs: 15_000`. The runner's own 429 backoff
  (`agentRunner.ts:1424-1429`) calls `wrapLlmCall` on every retry, so a transient
  burst of 429s (the exact free-tier scenario ECON-3 targets) counts 3 failures in
  seconds → the breaker opens → for 15s every call is rejected with
  `Circuit breaker "llm-api" is open`, which does NOT match the runner's
  `isRateLimit` regex (`agentRunner.ts:1415-1416`). The runner's 429 backoff never
  gets a successful call, and after 3 attempts the step throws and the whole run
  hard-fails on a transient provider hiccup.
- Secondary issue: the fallback **throws** a new `[CIRCUIT BREAKER] LLM API
  unavailable` error instead of returning a graceful result, contradicting its own
  doc comment ("returns a graceful error instead of throwing"). It also rewraps
  every error (not just breaker-open), so a single 429 is mislabeled "the model
  endpoint has failed repeatedly".
- Fix: (a) do not count 429/rate-limit/timeout errors toward the breaker's failure
  threshold — treat them as transient, not circuit faults; and/or (b) have the
  fallback return a graceful result rather than throwing; and/or (c) make the
  breaker-open message still match the runner's rate-limit classification so the
  runner's backoff can absorb the open window.

### F3 — MEDIUM: Subagent dedup misses `webfetch`/`websearch`/`memory_recall`, and the grep dedup key ignores `file_pattern`

- File: `src/lib/coding/subagents.ts:484` (`DEDUP_SEARCH_TOOLS` = grep, glob,
  list_directory, search_code, search_codebase — no webfetch/websearch/
  memory_recall) and `searchKeyFor` at `subagents.ts:486-492`.
- `searchKeyFor` builds the key from `args.path||args.dir` and
  `args.pattern||args.query||args.search` only. For `grep`, `file_pattern` is not
  part of the key, so two greps with the same pattern but different `file_pattern`
  are treated as identical → a false-positive skip of a legitimate distinct search.
- Why it's a problem: subagents can still re-fetch the same URL or re-run the same
  websearch/memory_recall (the exact waste class), and grep dedup can wrongly skip
  a real search.
- Fix: add webfetch (key on URL), websearch (key on query), memory_recall (key on
  query) to the dedup set; include `file_pattern` in the grep key.

### F4 — MEDIUM: `classifyGenerationError` misses common actionable error classes

- File: `src/lib/coding/agentRunner.ts:72-88`.
- Handled: 401/API key, model-not-found, network/timeout, rate-limit. Missing:
  - context-length-exceeded / max context (very common; actionable → "reduce
    scope or let compaction run") — falls through to the raw message.
  - 5xx server errors (500/502/503/504) — transient, no guidance.
  - content-policy / moderation blocks — no guidance.
  - invalid-API-response / JSON parse — no guidance.
- Why it's a problem: users get a raw opaque error string instead of an actionable
  hint for the most common failure classes.
- Fix: add regex branches for context-length-exceeded, 5xx, and content-policy.

### F5 — MEDIUM: 5xx/transient errors get only 2 fast retries with no backoff; timeouts hard-fail the step with zero retries

- File: `src/lib/coding/agentRunner.ts:1415-1448`.
- `isRateLimit` → exponential backoff (good). `isTimeout` → `break` immediately
  (no retry). Everything else (5xx, network) → generic retry with only
  `500ms*(attempt+1)`, no exponential backoff. A 503 from an overloaded provider is
  transient and would benefit from backoff.
- Also: `MAX_RATE_LIMIT_RETRIES = 5` (`agentConstants.ts:27`) but the outer loop is
  `for (attempt = 0; attempt < 3; ...)`, so the 429 backoff is effectively capped at
  ~3 retries — the constant is misleading.
- Fix: treat 5xx like rate-limit (backoff); give timeouts at least one retry with a
  short backoff instead of an instant break; align the constant with the loop bound.

### F6 — LOW/MEDIUM: failed `edit_file` returns the FULL file content (token bloat on repeated failed edits)

- File: `src/lib/coding/toolExecutor.ts:2047-2069` (the "search string not found"
  error embeds `numberedContent` = the whole file) and `postProcessToolOutput`
  `toolExecutor.ts:1786-1790` (exempts edit_file errors from truncation).
- The runner re-truncates at `agentRunner.ts:1924` (`applyOutputLimit`), so it is
  capped at 15k/30k chars — but this full-file dump is repeated on EVERY failed
  edit attempt and can be large. The `postProcessToolOutput` exemption is moot
  because the runner re-limits anyway (double-processing).
- Fix: cap the dump (e.g. only the region around the closest match plus a bounded
  excerpt) or drop the redundant exemption.

### F7 — LOW: `webfetch` has no retry on a transient timeout

- File: `src/lib/coding/toolExecutor.ts:2615-2631`. 15s timeout → returns
  "Proceed without this data" with no retry. Graceful but a single slow response
  wastes the fetch; a retry with short backoff would help flaky endpoints.

---

## Verified-OK areas (no action needed)

- **Loop/runaway protection is robust and wired**: `stuckDetection.ts`
  (`computeStuckScore`, oscillation + exact-repeat + consecutive-error signals),
  `isToolLoop` (`agentRunner.ts:268`), the `maxSteps` ceiling (80; plan 20),
  no-progress stall detection (`agentRunner.ts:1232-1252`), recovery mode forcing
  read-only tools, and the saturation override that clears `recentReads`
  (`agentRunner.ts:2488`). All terminate.
- **Reminders** (`reminders.ts`): TodoGate capped at `maxFiresPerPrompt=2`,
  TodoNudge thresholded — no runaway.
- **Monitors** (`monitors.ts`): event/drain caps (`MAX_MONITOR_EVENTS_PER_DRAIN=8`,
  `MAX_MONITOR_EVENT_CHARS=3000`) and timeout enforcement — no flood.
- **Compaction** (`compaction.ts`, `agentRunner.ts:1079-1200`): full-replace has
  retry + heuristic fallback; `runFullReplace` returns false on failure and the
  runner falls back to `shrinkToolTails`/`stagedCompact`. No hard-fail path.
- **Context packer** (`contextPacker.ts`): delta packer sends only changed
  sections; full pack every 10 steps; memory injected once, not per-step
  (`agentRunner.ts:920-930`). No per-step token waste.
- **Tool result truncation** (`agentConstants.ts:296 applyOutputLimit`) is applied
  consistently in the runner (`agentRunner.ts:1924`) and subagents
  (`subagents.ts:1148`); `getOutputCapForModel` is model-aware.
- **Subagent spawns** are bounded: `isSessionAtCapacity`, `MAX_SUBAGENT_DEPTH`,
  per-subagent `maxSteps` (25), batch_task capped at 3 concurrent.
