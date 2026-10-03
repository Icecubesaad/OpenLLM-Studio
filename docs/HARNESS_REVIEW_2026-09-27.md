# Agent Harness Review — 2026-09-27 (post subagents-merge, b2b-merge)

Verdict: **not yet safe for a 10-user pilot on a shared host**; acceptable
per-employee desktop client (the Team-SKU model). No P0 data corruption in the
default single-user local path. 316/316 unit tests pass; findings are from code
reading of the current tree.

## P1 — fix before team pilot

1. **Worktree double-assignment race** — `fastWorktree.ts:375-382`:
   `acquireWorktree` suspends inside `isWorktreeClean` before setting
   `status='active'`; two concurrent isolated subagents can acquire the same
   worktree and interleave edits (one's rollback reverts the other's writes).
   Fix: reserve the record synchronously before the await; revert on failure.
2. **Subagent transcript breaks strict cloud providers** — `subagents.ts:1756`:
   assistant turn pushed without `tool_calls` while following `role:'tool'`
   messages carry `tool_call_id` → OpenRouter/OpenAI/Anthropic 400 on the first
   tool round-trip (main loop does it right at `agentRunner.ts:3459`).
   Fix: include `tool_calls` on the assistant message.
3. **Tier-2 compaction drops tool_call_ids** — `subagents.ts:2268`: collapses
   consecutive tool results into one synthetic `tool_call_id` while the
   retained assistant message keeps the originals → 400 after compaction.
   Fix: one placeholder tool message per original id.
4. **Verification gate silently passes on infra error** — `subagents.ts:1801`
   (same pattern `agentRunner.ts:2342,2906`): bare `catch {}` lets
   `attempt_completion` pass unverified when the gate itself throws.
   Fix: on catch, surface "verification could not run" and do not mark complete.
5. **One throwing tool call kills the whole run** — `agentRunner.ts:2741-2798`:
   `Promise.all` around `executeOneToolCall` with no per-call catch (unlike
   `runOne` in subagents). Fix: convert rejections to error tool-results.

## P2 — should fix

- `subagents.ts:69-133`: per-session model mutex is a no-op (reentrant branch
  admits everyone; waiter queue is dead code) — serialize or delete.
- `agentBrain.ts:1085-1096`: one module-level brain keyed by exact
  `workspaceRoot` string; second workspace silently orphans the first's
  worktree pool. Fix: Map keyed by normalized root.
- `semanticMemory.ts:291,370`: `recallAll(500)` inside the result loop — N
  results, N full-store reads. Fix: hoist one recall.
- `semanticMemory.ts:443-451`: `dream()` permanently deletes facts on weak
  heuristics (cosine>0.95 or age>90d). Fix: prune index chunks only.
- `verification.ts:126-133`: non-Tauri exec ignores `timeoutSecs` and maps
  signal-killed (null code) to exit 0 → false pass. Fix: timeout + fail on null.
- `changeTransaction.ts:100-115`: dead conflict check; rollback of new files
  leaves 0-byte artifacts (snapshot `original:''`). Fix before wiring in.
- Team-host globals: `MAX_GLOBAL_SUBAGENT_CONCURRENCY=6` and
  `MAX_RETAINED_ACTIVITIES=200` are per-process (`subagents.ts:240,508`) —
  shared host = one user's cards evict another's. Scope per sessionId.

## P3

`hunkTracker.ts:179` zero-count hunks invert the range; `resilience.ts:204`
halfOpenCalls never decrements; `retryWithBackoff` has no AbortSignal;
`agentRunner.ts:2513` edit-verification reads only lines 1-500 with line-number
prefixes so multi-line searches never match.

## Old audit claims still NOT fixed

H4 structured `parentContext` (dead code); H5 cross-subagent dedup per-run only;
H3 residual infra-error swallow; no cancellation of background subagents on
workspace switch (UI blocking only, `AgentTab.tsx:617`).

## Confirmed fixed (docs stale)

H1 worktree release by id-or-path; H2 user-gated merge-back; H3 workspaceRoot
via `effectiveWorkspaceRoot`; M2/M4 concurrency fixes; F2 circuit-breaker
re-throw fidelity; F7 websearch retry+timeout.

## Unverified

No live cloud-provider run to confirm the tool-message 400s empirically;
Rust policy spot-checked only; MCP surface and session secrets beyond
`redactSecrets` skipped; no e2e run.
