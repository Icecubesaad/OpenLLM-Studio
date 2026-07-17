# Grok-identified gaps: Agentic tab & coding agent

**Date:** 2026-07-09  
**Updated:** 2026-07-09 (P0 + high-impact P1 remediation landed)  
**Scope:** Root worktree only (`src/`, `src-tauri/`). The `zcode/` worktree is excluded.  
**Branch context:** `opencode-parity`

---

## Remediation status (2026-07-09)

| Priority | Gap | Status |
|----------|-----|--------|
| P0-1 | Session hydrate re-saves → duplicate DB rows | **Fixed** — client message ids + SQLite upsert (`ON CONFLICT`); `persistedMessageIdsRef` skip set |
| P0-2 | Multi-turn history strips tool structure | **Fixed** — `buildApiChatHistory()` rebuilds assistant + tool_calls + tool results |
| P0-3 | Inspector / Sources partially dead | **Fixed** — runner `onToolEvent` / `onPlanChange` wired; tool delta completed/failed; AgentTab handles plan/git/file |
| P0-4 | Approval mode wiring wrong | **Fixed** — auto/ask/readonly drive trust + `autoApproveCommands`; low trust denies writes; readonly overlay |
| P0-5 | Agentic tab no live editor context | **Fixed** — omit null props so store `activeFile` / `editorSelection` flow through |
| P1 | Context budget UI lies (200K vs 32K) | **Fixed** — UI uses `EFFECTIVE_CTX` |
| P1 | Missing `DEFAULT_PERMISSIONS` for graph/git tools | **Fixed** |
| P1 | Message order unstable | **Fixed** — `ORDER BY created_at ASC, id ASC` |
| P1 | `ensure_agent_tables` schema drift | **Fixed** — FK + CHECK + index + `PRAGMA foreign_keys` |
| P1 | New session in other project not seeded | **Fixed** — `handleNewSessionInProject` updates local lists |
| P2 | God components / durable pending edits / eval matrix | **Open** — not required for correctness ship |

### Key files changed

- `src-tauri/src/coding_commands.rs` — upsert `save_agent_message`, stable message order, schema safety net
- `src/lib/coding/tauri.ts` / `src/lib/tauriMock.ts` — client id + createdAt on save
- `src/lib/coding/chatHistory.ts` (+ tests) — multi-turn transcript rebuild
- `src/lib/coding/permissions.ts` — full tool defaults, true low/readonly deny
- `src/lib/coding/agentRunner.ts` — shared `EFFECTIVE_CTX`, tool event completion status
- `src/components/AgentTab/AgentTab.tsx` — idempotent persistence, tool event routing
- `src/components/CodingWindow/AgentChatPanel.tsx` — history, approval, runner callbacks, context UI

---

## Verdict (post-fix)

**P0 correctness blockers are addressed.** The agentic tab is much closer to a shippable beta for strong cloud models.

Remaining risk is mostly product polish (P2): long-term multi-hour sessions, local small-model quality, durable edit review across restart, eval breadth, and splitting the ~3k-line chat panel.

---

## Executive scorecard

| Area | Score (was → now) | Notes |
|------|------:|-------|
| Agent loop intelligence | **7.5/10** | Free loop, stuck detection, recovery prompts, parallel reads, plan mode — solid |
| Tools / workspace ops | **7/10** | Broad surface; immediate write is the right model |
| Safety / permissions | **6 → 7.5/10** | Approval modes wired; true readonly deny |
| Agentic tab UX | **6.5 → 7.5/10** | Inspector events + editor context from store |
| Session / DB persistence | **3 → 8/10** | Idempotent upsert + client ids |
| Multi-turn quality | **4 → 8/10** | Tool structure rebuilt for follow-ups |
| Production ops (eval/gating/obs) | **4/10** | Thin real evals; licensing gated off (unchanged) |
| **Overall ship readiness** | **4 → 7/10** | **Ready for closed beta; public production after P2 polish + multi-turn evals** |

---

## What is actually good

### Agent runtime

- Headless `AgentRunner` is the right architecture (testable, reusable outside React).
- Real loop features: max steps (40), stall detection, tool-loop detection, stuck recovery, text-only retry, truncation recovery, parallel read-only tools, sequential writes, `attempt_completion`.
- Immediate write + keep/revert pending edits matches Cursor/Windsurf (correct product decision).
- Tool surface is competitive: files, grep/glob, code graph, git, tests, processes, MCP, web, skills, memory, LSP diagnostics after edits.
- Sandbox patterns, secret redaction, trust levels, project rules (`AGENTS.md`), memory, skills — real product bones, not demos.

### Agentic tab shell

- Project sidebar, sessions, composer, inspector (git/plan/skills/rules/memory/database), terminal, MCP page — coherent product shape.
- Controlled session ownership from `AgentTab` (with load-id race guards) is intentional architecture.
- Streaming UI, sticky scroll, tool cards, phase indicator exist.

### Backend

- SQLite agent tables + projects; workspace path normalization; coding commands + terminal + MCP + LSP modules.
- License/usage gates currently disabled intentionally (`SUBSCRIPTION_GATING.md`) — OK for free MVP if you stay free.

### Tests

- Substantial unit coverage around runner, tools, AgentTab pieces.
- Real evals (3 tasks) passed on DeepSeek flash — positive signal, **not** a production gate.

---

## P0 — ship blockers

### 1. Session hydrate re-saves every message → duplicate DB rows

**Where:** `AgentTab.handleSessionsChange` + controlled-mode load path.

**Flow:**

1. AgentTab loads sessions with `messages: []`.
2. `AgentChatPanel` hydrates via `getAgentMessages` and pushes full history into `onSessionsChange`.
3. Parent does:

```ts
const newMessages = next.messages.slice(prev.messages.length);
// prev is [] → treats ALL hydrated messages as new → saveAgentMessage for each
```

4. `save_agent_message` always inserts a **new UUID** (client message id ignored).

**Effect:** Every reopen can **double** history. Chat grows with duplicates; token burn and confusion explode over days.

**Fix direction:** Never re-persist hydrated rows. Persist by **message id** (upsert / insert-or-ignore), or only save messages that the agent just produced (flag / client id / not-yet-persisted set). Backend should accept client-supplied ids.

**Key files:**

- `src/components/AgentTab/AgentTab.tsx` (`handleSessionsChange`)
- `src/components/CodingWindow/AgentChatPanel.tsx` (hydrate effect with `getAgentMessages`)
- `src-tauri/src/coding_commands.rs` (`save_agent_message`)

---

### 2. Multi-turn history strips tool structure

**Where:** `AgentChatPanel` send path builds:

```ts
...localMessages.map((m) => ({ role: m.role, content: m.content }))
```

UI stores tool outcomes on `toolResults` / `toolCalls`. The model on the **next user turn** mostly sees cleaned assistant text, not prior tool results / tool_calls.

**Effect:** Follow-ups like “fix that” / “continue” lose context. Quality collapses vs single-shot runs. Eval harness may look fine because tasks are one-shot.

**Fix:** Rebuild API history properly: assistant + tool_calls + tool role messages (or equivalent text results for non-native models), including from DB on hydrate.

**Key files:**

- `src/components/CodingWindow/AgentChatPanel.tsx` (chat message assembly before `runAgentLoop`)
- `src/lib/coding/agentRunner.ts` (in-run history is correct; cross-turn is not)

---

### 3. Inspector / Sources partially dead

`AgentRunner` emits `onToolEvent` / `onPlanChange` / stuck callbacks, but `runAgentLoop` **does not wire** `onToolEvent` (or plan/stuck) into the runner.

A secondary path watches `executingTools` for `completed`/`failed`, but `onToolDelta` mostly sets tools to `pending` then clears them — **completed rarely fires**.

**Effect:** Command history, Sources, auto-switch to Review/Git, badges — unreliable in the agentic tab even while tools work.

**Fix:** Pass `callbacks.onToolEvent = onToolEvent` (and plan/stuck) from `runAgentLoop`; mark tool status completed/failed after execution.

**Key files:**

- `src/components/CodingWindow/AgentChatPanel.tsx` (`runAgentLoop` callbacks)
- `src/lib/coding/agentRunner.ts` (`onToolEvent`, `emitToolEventForCall`)
- `src/components/AgentTab/AgentTab.tsx` (`handleToolEvent`)

---

### 4. Approval mode wiring is wrong in places

- `approvalMode: 'auto'` maps trust to high on **create**, but updates on existing executors recompute trust from **`agentMode` only**, ignoring `approvalMode`.
- `autoApproveCommands` is driven by `sessionAutoApproveCommands`, not by composer `approvalMode === 'auto'`.
- `readonly` is **not** truly read-only: `write_file` / `edit_file` are `ask`, not hard-deny.

**Effect:** Users believe “Read-only” / “Auto-approve” mean something they don’t. Trust/safety expectations break.

**Key files:**

- `src/components/CodingWindow/AgentChatPanel.tsx` (`getToolExecutor`, `approvalMode`, `sessionAutoApproveCommands`)
- `src/components/AgentTab/AgentComposer.tsx` (approval mode UI)
- `src/lib/coding/permissions.ts` (trust level maps)

---

### 5. Agentic tab has no live editor context

```tsx
activeFilePath={null}
activeSelection={null}
```

**Effect:** In the agent tab, the agent never gets “current file / selection” auto-context. That is core Cursor UX. Users in agent-only mode work with one hand tied.

**Key files:**

- `src/components/AgentTab/AgentTab.tsx` (AgentChatPanel props)
- `src/components/CodingWindow/AgentChatPanel.tsx` (A4 auto-context injection)

---

## P1 — serious quality / reliability gaps

### Database schema & persistence model

| Issue | Detail |
|--------|--------|
| No client message id | Always new UUID; cannot idempotent-save or update |
| Ordering | `ORDER BY created_at ASC` — same-second collisions possible |
| FK | Migration has FK; `ensure_agent_tables` omits FK/CHECK — dual schema paths |
| Session fields | No pin, no cumulative tokens, no status, no model-per-message |
| Projects | Soft linkage only; delete project doesn’t cascade sessions |
| `tool_calls_json` overload | Bags toolCalls + toolResults + pendingEdits + editSummary — fragile, unversioned |
| Message drop optimization | `handleSessionsChange` can keep old session identity when “visible fields” match; easy to desync message arrays under edge cases |

**Key files:**

- `src-tauri/migrations/014_agent_sessions.sql`
- `src-tauri/src/coding_commands.rs` (`ensure_agent_tables`, `save_agent_message`, `get_agent_messages`)
- `src/components/AgentTab/AgentTab.tsx` (`handleSessionsChange`)
- `src/lib/coding/tauri.ts` (agent session/message APIs)

### Agent behavior

| Issue | Detail |
|--------|--------|
| Hardcoded 32K compact | `EFFECTIVE_CTX = 32768` in runner; UI context bar shows **200K** — lying UX |
| Sliding-window compaction | Aggressive; can drop critical mid-task context |
| No real model context window | Doesn’t use per-model window metadata well |
| `ChangeTransaction` unused in main loop | Multi-file atomic apply exists but agent path is per-tool immediate write |
| Checkpoints | `git add -A` style checkpoint is heavy / scary in dirty repos |
| Local models | Prompt/tool schema work exists; still the hard path — small models loop more |
| Max 40 steps | Fine for demos; long refactors hit wall with weak resume story |
| `projectContext: undefined` in runner pack | Runner context pack doesn’t get the rich project context the send path built |

**Key files:**

- `src/lib/coding/agentConstants.ts` (`EFFECTIVE_CTX`, `MAX_AGENT_STEPS`)
- `src/lib/coding/agentRunner.ts` (compaction, context pack)
- `src/lib/coding/changeTransaction.ts` (unused in main loop)
- `src/lib/coding/checkpoint.ts` / `src-tauri/src/coding_commands.rs` (`git_checkpoint`)
- `src/components/CodingWindow/AgentChatPanel.tsx` (`ContextToken` / 200K budget)

### Agentic tab product gaps

| Issue | Detail |
|--------|--------|
| Dual surfaces | Coding window agent chat **and** agentic tab share `AgentChatPanel` (~3k lines) with controlled vs uncontrolled modes — high bug surface |
| God component | `AgentChatPanel` ~3.1k lines, `toolExecutor` ~2.2k, runner ~1.4k — hard to ship safely without splitting |
| Plan → Build | Works via plan.md heuristics; fragile if agent names files differently |
| Session switch during run | Risk of cross-session tool executor / abort confusion |
| Temp session in controlled mode | Temp ids can remain un-persisted if DB create fails; silent degradation |
| `onFileExplorerRefresh={() => {}}` | Agentic tab no-ops file explorer refresh |
| Pending edits not durable | Restart loses keep/revert list even if files already written |

**Key files:**

- `src/components/CodingWindow/AgentChatPanel.tsx`
- `src/components/AgentTab/AgentTab.tsx`
- `src/lib/coding/toolExecutor.ts`

### Safety

- Sandbox is **policy**, not OS isolation (documented). Fine for desktop, but not “safe agent” marketing.
- MCP mutating tools detected by name substrings — imperfect.
- Default medium trust allows write/edit without ask; only shell/delete/etc ask — reasonable, but must be clear in UI.
- Secret redaction has aggressive generic patterns (risk of over-redact / false confidence).

**Key files:**

- `src/lib/coding/sandbox.ts`
- `src/lib/coding/safety.ts`
- `src/lib/coding/permissions.ts`
- `src/lib/coding/toolExecutor.ts` (`isMutatingMcpTool`, `executeToolWithLimits`)

---

## P2 — polish / scale

- No structured agent telemetry product-side (beyond `agentLog`).
- No crash recovery of mid-run state.
- Team share of sessions exists backend-side; agentic tab is single-user local.
- License tables exist but gates off — OK if free; dangerous if you re-enable without migration certainty on all installs.
- Evals: last real run is 3/3 on one cloud model — need matrix (Claude, GPT, local 7B/14B, Windows paths, dirty git, MCP, multi-turn).
- Context bar 200K vs loop 32K.
- Missing `DEFAULT_PERMISSIONS` entries for graph tools / some git tools (warns at load).

**Key files:**

- `src/lib/coding/permissions.ts` (`DEFAULT_PERMISSIONS` vs `CODING_TOOLS`)
- `evals/` real-results JSON
- `SUBSCRIPTION_GATING.md`
- `src-tauri/src/license_manager.rs`

---

## “Would I work in this agentic tab and produce great outcomes?”

### Honest answer

**On a strong cloud model (Claude / GPT-class), for a single-shot task in a clean repo: often yes.**  
The loop, tools, immediate writes, and recovery are good enough that “add a component / fix a bug / refactor a function” can succeed (real evals agree).

**As a daily coding environment for multi-turn, multi-hour work: no.**

Likely pain points:

1. **Broken or duplicated history** after switching sessions / restarting.
2. **Weak follow-up quality** because tool history isn’t fed back cleanly.
3. **No “I have this file open / this selection”** in the agent tab.
4. **Inspector/Sources** not reliably reflecting what the agent just did.
5. **Approval modes** not matching labels.
6. **Unclear keep/revert** after restarts (files already on disk, review state gone).
7. **Context surprise** — compaction and 32K effective budget while UI says 200K.

**Summary:** Capable prototype / power-user alpha, not “best outcome for typical users” product.

---

## Minimum bar to call it production

### Must-fix (P0-driven)

1. **Idempotent message persistence** (client ids + no hydrate re-save).
2. **Correct multi-turn transcript rebuild** including tools.
3. Wire **runner → tab** tool/plan/stuck events.
4. Fix **approvalMode** end-to-end (auto / ask / true readonly).
5. Pass **active file + selection** (or split view with editor) into agent tab.
6. Align **context budget UI** with real model window + compaction.
7. Regression suite: reopen session, multi-turn, duplicate-message check, approval modes, Windows paths.

### Should-fix before broad marketing as “Cursor alternative”

8. Durable edit review / checkpoints that survive restart.
9. Split `AgentChatPanel` into session store + runner host + renderer.
10. Eval matrix (models × multi-turn × dirty tree × plan→build).
11. True readonly deny of writes; safer git checkpoint policy.
12. Observability: per-run step log export for support.

---

## Bottom line

| Question | Answer |
|----------|--------|
| Is the agent *idea* production-grade? | **Yes directionally** — free loop + tools + immediate write is the right architecture |
| Is the agent *implementation* production-grade? | **Core loop ~70%; product integration ~40%** |
| Is the agentic tab shippable now? | **No for general production** |
| Can power users dogfood it? | **Yes**, if they know limitations and use strong models |
| Will average users get “best outcomes”? | **No** — persistence + multi-turn + context wiring will burn trust |

### Release recommendation

- **Internal / closed beta:** OK after fixing **P0 #1 and #2** at minimum (otherwise history corruption will dominate feedback).
- **Public production “agentic IDE” claim:** wait until P0 + multi-turn + approval + inspector wiring are green, with multi-turn evals.

---

## Architecture notes (for implementers)

### Main surfaces

| Surface | Role |
|---------|------|
| `src/components/AgentTab/*` | Agentic tab shell (sidebar, composer, inspector) |
| `src/components/CodingWindow/AgentChatPanel.tsx` | Shared agent host (controlled from AgentTab) |
| `src/lib/coding/agentRunner.ts` | Headless free agentic loop |
| `src/lib/coding/toolExecutor.ts` | Tool execution, permissions, immediate writes |
| `src/lib/coding/tools.ts` | Tool definitions |
| `src-tauri/src/coding_commands.rs` | Sessions, messages, workspace, git checkpoint |

### Controlled session ownership (AgentTab)

- `AgentTab` owns `sessions` / `activeSessionId` and passes them into `AgentChatPanel` with `disableInternalSessionLoad`.
- Live message saves go through `handleSessionsChange` (because `dbSaveMessage` is a no-op when `isControlled`).
- This is why hydrate → length-delta save is especially dangerous in the agentic tab path.

### Immediate write mode

- Files are written immediately; pending edits are review/revert, not gate-before-write.
- Documented in `docs/IMMEDIATE_WRITE_MODE.md`.

### Related prior docs

- `docs/AGENTIC_TAB_INTEGRATION_AUDIT.md` — earlier integration issues (some mitigated; migration list has been cleaned up since that write-up).
- `docs/superpowers/plans/2026-07-01-cursor-opencode-parity.md` — parity roadmap.
- `SUBSCRIPTION_GATING.md` — license gates currently disabled.
