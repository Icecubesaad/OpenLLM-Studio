> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# Agentic Tab Integration Review — Subagents Update

> **Date:** 2026-08-21
> **Branch:** `subagents` (uncommitted working tree vs HEAD `1e18411`)
> **Scope:** the 15 modified + 3 new source files from the latest Agentic Tab / subagent-system update, plus integration verification of the engine → state → UI live-update path.
> **Method:** every claim below is code-verified against the working tree (`git diff` per file + full reads). Typecheck and vitest were executed; outputs reported verbatim in §4. Follows the repo convention of root-level dated `AGENTIC_TAB_*.md` reports.

---

## 1. Verdict

**PARTIAL.**

The *integration* itself is correct: every live-activity channel the update touches still has a working producer → consumer path (tool events, plan updates, phase, running-state, subagent status, subagent terminal output, context-file pinning), the new `DocumentViewer` is genuinely wired into `AgentInspector` (not an orphan), the engine-side fixes (global subagent throttle, session-count decrement in `finally`, breaker-error fidelity, sync-task guard, read-tracking LRU) are real and covered by 14 new regression tests, and mid-run errors reliably clear the tab's "running" state instead of hanging. Live updates **will** show.

However, the update **does not compile cleanly**: `tsc --noEmit` exits with **7 errors**, 5 of them in the two most heavily rewritten UI files (`AgentInspector.tsx`, `SessionSidebar.tsx`). Two of the errors are genuine type/logic mismatches (nonexistent `.all` on `GitBranchOutput`, nonexistent `.id` on `PlanStepState`) with runtime consequences (branch dropdown degrades to `['main']`). Because `npm run build` = `tsc && vite build` (`package.json` → `scripts.build`), **a production build of this tree will fail**. Additionally, **24 existing UI tests fail** (the entire `AgentInspector` suite plus 2 composer / 3 sidebar tests) because the rewrite renamed labels/roles without updating the unmodified test files — an accessibility regression (`role="option"` / `aria-selected` stripped from the model dropdown) rides along with the same churn.

Fix the 7 type errors and refresh the 3 affected test suites before shipping; nothing found requires re-architecting the wiring.

---

## 2. Integration map (engine → state → UI)

All citations are working-tree `path:line`.

### 2.1 Mount & store subscriptions (`AgentTab`)
- `src/components/AgentTab/AgentTab.tsx:77` — component entry; normalizes the workspace root (`:53-63`).
- Store subscriptions via `useAppStore` selectors: `sessions` `:93`, `pendingEdits` `:110`, `contextFiles` `:118`, `commandHistory` `:194`, `agentPhase` `:227`, turn changes `:1106-1108`, `agentRefreshNonce` `:1317`. All are narrow selectors, so re-render scope is bounded.
- The chat panel is mounted **exactly once** (`:1396-1434`) inside a `display:none` toggle wrapper (`:1614`) so React never unmounts it mid-run — the in-flight stream, `AbortController`, and per-session `ToolExecutor` survive tab switches.
- Subscription lifecycles: the subagent-command listener unsubscribes via effect return (`:1226-1241` wrapping `subscribeSubagentCommandActivity` whose unsubscribe fn is returned by `subagents.ts:411-418`); registry hygiene runs on workspace change + a 5-min interval with cleanup (`:1210-1220`); the 5s load-timeout timer cleans up (`:162-169`); resize listeners remove themselves on pointer-up (`:558-596`). Stale-closure guards: `contextFilesRef` (`:121-122`), `selectedModelRef` (`:223-224`), `onToolEventParentRef`/`onPlanUpdateParentRef` in the panel (`AgentChatPanel.tsx:2829-2832`), monotonic `sessionLoadIdRef` cancels superseded loads (`AgentTab.tsx:368,372,384,407,432`).

### 2.2 Streaming tokens / messages
- Rust/Tauri `agent-token` events are consumed per-run in the panel with a generation guard (`AgentChatPanel.tsx:3126-3135` region, `runGenerationRef.current !== generation` check) — stale tokens from a cancelled run can't paint.
- Phase: runner `emitPhase` (`agentRunner.ts:668-671`) → panel `onPhase` callback (`AgentChatPanel.tsx:2943-2947`) → local `agentPhase` state → mirrored to parent via `onPhaseChange?.(agentPhase)` effect (`:1165-1167`) → `setAgentPhase` in `AgentTab.tsx:1428` → header indicator (`AgentTab.tsx:1564-1580`, `data-testid="agent-phase-indicator"`).

### 2.3 Tool calls → Inspector/sidebar
- Runner classifies each completed call into a durable `AgentToolEvent` union (`agentRunner.ts:205-211`) via `emitToolEventForCall` (`:732-800`: command/git/contextFile/edit/plan/file), stamped with the emitting session id (`:685-690`), emitted at `:2154-2189`.
- Panel forwards events under the generation guard (`AgentChatPanel.tsx:3083-3086`); a second watcher converts `executingTools` completions into command/edit/contextFile events (`:1710-1740`).
- Parent consumer `handleToolEvent` (`AgentTab.tsx:602-657`): command history + badge + git-refresh on `run_command`/git commands (`:613-621`), review refresh on edits (`:623-630`), Sources pinning on `read_file`/`search_code` (`:631-638`), plan-file detection (`:626-629`).
- Read tracking: `ToolExecutor.trackFileRead` (`toolExecutor.ts:317-330`) is invoked from `read_file` execution (`:848`) and from the runner post-read/post-edit paths (`agentRunner.ts:1918,1962`), feeding session-level dedup/context seeds (`getSessionReadFiles`/`hasSessionRead`, `toolExecutor.ts:334-344`) — this is engine-side memory bounding, while the *visible* "files touched" UI flows through the `contextFile` events above. Both layers stay consistent because both are fed from the same completed-call stream.

### 2.4 Plan updates
- Runner `emitPlanChange` (`agentRunner.ts:681-683`) + document/todo sync (`:779-783`) → panel `onPlanChange` (`AgentChatPanel.tsx:3099-3104`) → parent `handlePlanUpdate` (stable `useCallback`, `AgentTab.tsx:1246-1249`) → `livePlan` + `planRefreshKey` → `AgentInspector` `plan`/`planRefreshKey` props (`AgentTab.tsx:1749,1755`) → Goal card / TasksPanel (`AgentInspector.tsx:571-580, 961-1019`). The infinite-loop hazard documented in the code comment (`:1243-1245`) is defused precisely because the callback identity is stable.

### 2.5 Running state & per-session indicator (PM-09)
- Panel sets `runningSessionId` at loop start (`AgentChatPanel.tsx:2842-2843`); `showLiveRunUi` memo (`:4527-4535`) scopes live paint to the owning session; two effects push `onRunningChange`/`onRunningSessionChange` to the parent (`:4538-4545`).
- Parent stores `isRunning`/`runningSessionId` (`AgentTab.tsx:112-114`) and passes both to `SessionSidebar` (`:1409-1415`, `:1459-1460`); sidebar rows render a pulsing dot + inline Stop button for the running chat (`SessionSidebar.tsx:782`, `:809-825`), calling back into the panel Stop via `handleStop` (`AgentTab.tsx:1102-1104`).

### 2.6 Subagent status → Subagents panel
- Engine emits snapshots through `upsertSubagentActivity` → pub/sub CustomEvent (`subagents.ts:440-444`, subscription API `:427-432`); per-step updates at `:966-968`, tool-call mirrors at `:1184,1334`, final state at `:1449-1453`.
- Consumer: `SubagentsPanel` re-lists on every event and resubscribes on session change with proper unsubscribe (`SubagentsPanel.tsx:119-124`); routed when `inspectorView.type === 'subagents'` (`AgentInspector.tsx:583-587`). Filtering uses the raw active-session id on purpose so batch children (spawned under `-sub-N` ids but tagged with the parent session, `subagents.ts:893,1558-1563`) remain visible — see comment `AgentTab.tsx:1759-1762`.
- Background/batch failure containment: background handles settle via `.then/.catch` (`subagents.ts:1502-1512`); batches use `Promise.allSettled` (`:1560-1575`); the sync `task` path is now guarded (`toolExecutor.ts:1277-1310`, new try/catch returning `[Task: …] Error:` string — closes prior-audit M5).
- Delegated terminal output reaches Command Output via `subscribeSubagentCommandActivity` (`subagents.ts:401-424`) consumed at `AgentTab.tsx:1226-1241`, session-tagged so cross-chat leakage stays impossible.

### 2.7 DocumentViewer (new file) — wired, not orphaned
- Imported `AgentInspector.tsx:12`; rendered as the inspector's default "rest" mode (`:464-476`) receiving `workspaceRoot`, seeded `docTabs`, `activeTabPath`, and the open/select/close callbacks (`:160-247`).
- File views from chat cards route through `handleOpenDoc` (controlled-view effect `:271-284`, imperative handle `:298-313`), so clicking a file in chat opens it as a viewer tab. Initial tabs are seeded from `docs/*.md` then `README.md` (`:164-219`).
- Props check: every required prop is supplied at `:465-475`; the optional `path` prop added to `FileIcon` (`fileIcons.tsx:111-126`) is backward-compatible — all pre-existing call sites still pass `name=` (verified across `DocumentViewer.tsx`, `AgentChatPanel.tsx:5214`, `FileExplorer`, `PendingEditsList`, `CodingWindow`, `ToolCards`).

### 2.8 Persistence & reload
- Sessions load per-workspace with lazy temp drafts (`AgentTab.tsx:356-459`); real sessions are created only on first send; messages hydrate from DB on select; cross-project cache syncs from store (`:464-480`); DB failures toast via `handleDbError` (`:680-682`). Delete-while-running guards from the prior audit are intact for sessions (`:815-817`) and projects (`:894-897`).

### 2.9 Error paths (no hang in "running")
- Runner: catch sends a classified error bubble and rolls back the step (`agentRunner.ts:2890-2918`); `finally` clears streaming/tool state and removes the abort listener (`:2919-2941`).
- Panel: `send`'s `finally` **always** clears run lock, streaming flags, `runningSessionId`, and notifies the parent (`AgentChatPanel.tsx:4128-4142`); prep failure resets fully (`:3890-3911`); user Stop resets and marks executing tools failed (`:4253-4267`); a 1.5s failsafe frees a hung lock (`:4349-4360`). A rejected `runAgentLoop` surfaces as a persisted error message (`:4108-4125`). So a mid-run crash flips the composer back to enabled and shows the error — verified end-to-end.

### 2.10 Engine efficiency fixes in this update (all verified against working tree)
- M4 global concurrency gate is now real: `acquireGlobalConcurrency` returns a promise and is awaited (`subagents.ts:159-167` + call `:959`), released in `finally` (`:1425-1426`). Locked in by `subagents.auditFixes.test.ts:276-315` (8 concurrent spawns, asserts ≤6 model calls in flight).
- M2: `decrementSessionCount` moved into `finally` (`subagents.ts:1430`) so a thrown subagent no longer burns a cap slot; tested at `subagents.auditFixes.test.ts:242-274`.
- NEW-7: `removeWorktree` filters by resolved id (`fastWorktree.ts:218-225`); tested `auditFixes.test.ts:212-240`.
- F2/NEW-2: `wrapLlmCall` fallback re-throws `CircuitBreakerOpenError` so the runner's breaker-wait branch is reachable again (`agentBrain.ts:516-528`); tested `auditFixes.test.ts:168-210`.
- Dedup widened to symbol/LSP/process/list_directory reads in both loops (`agentRunner.ts:1914-1955`, `subagents.ts:520-541`); tested `auditFixes.test.ts:78-166`.
- M3: read-tracking bounded — runner `trimRecentReads` (MAX 200, `agentRunner.ts:598-608`), executor LRU (MAX_RECENT_FILE_READS = 2000, `toolExecutor.ts:244-248,317-330`); tested `toolExecutor.readTracking.test.ts:1-40`.
- F7: webfetch retry existed; **websearch retry + 15s timeout added** (`toolExecutor.ts:~2682-2720`).
- edit_file miss feedback now windows large files instead of dumping full content (`toolExecutor.ts:~2065-2100`).

---

## 3. Findings (ordered by severity)

### F1 · P1 — `tsc --noEmit` fails (exit 2): 7 errors; production build is broken
Evidence (`npx tsc --noEmit -p tsconfig.json`, exit code 2):
```
src/components/AgentTab/AgentInspector.tsx(13,60): error TS6133: 'openExternalUrl' is declared but its value is never read.
src/components/AgentTab/AgentInspector.tsx(713,3): error TS6133: 'turnChangeCount' is declared but its value is never read.
src/components/AgentTab/AgentInspector.tsx(789,28): error TS2339: Property 'all' does not exist on type 'GitBranchOutput'.
src/components/AgentTab/AgentInspector.tsx(971,29): error TS2339: Property 'id' does not exist on type 'PlanStepState'.
src/components/AgentTab/AgentInspector.tsx(1056,38): error TS2339: Property 'id' does not exist on type 'PlanStepState'.
src/components/AgentTab/SessionSidebar.tsx(954,10): error TS6133: 'PencilIcon' is declared but its value is never read.
src/components/AgentTab/SessionSidebar.tsx(987,10): error TS6133: 'PluginIcon' is declared but its value is never read.
```
Root causes, verified against the type sources:
- `GitBranchOutput` is `{ current: string; branches: GitBranch[] }` (`gitTools.ts:29-32`) — `parsed.all` at `AgentInspector.tsx:789` never existed; the pre-rewrite code did not use it.
- `PlanStepState` is `{ description; done; inProgress? }` (`agentRunner.ts:103-108`) — `step.id` at `AgentInspector.tsx:971,1056` doesn't exist (runtime-safe only because of the `\|\| idx` fallback written next to it).
Impact: `npm run build` runs `tsc && vite build` (`package.json` → `scripts.build`) → **release build fails**. Dev mode (vite) skips typecheck, which is why this went unnoticed.
Fix: use `parsed.branches ?? ['main']`; replace `key={step.id \|\| idx}` with index-only keys or add ids to `PlanStepState` at construction; drop the two dead imports and the unused `turnChangeCount` destructuring (or use it).

### F2 · P1 — Branch selector silently degraded to `['main']` at runtime (consequence of F1's `parsed.all`)
Evidence: `AgentInspector.tsx:784-799` — `setBranches(parsed.all || ['main'])`. At runtime `parsed.all` is `undefined`, so every successful `git branch --list` collapses the dropdown to a single entry even in multi-branch repos. Functional regression introduced by the rewrite, independent of the compiler.
Fix: `const list = parsed.branches?.map(b => b.name) ?? ['main']` (match `GitBranch[]` shape in `gitTools.ts:29-32`).

### F3 · P1 — 24 stale UI tests fail: whole `AgentInspector` suite + composer + sidebar
Evidence (vitest run §4b): **24 failed \| 18 passed** across 4 files:
- `AgentInspector.test.tsx` — **19/19 fail** (e.g. `:76` waits for text `'Environment'`, but `viewTitle` now returns `'Inspector'` (`AgentInspector.tsx:71`), and the default mode is the new `'rest'` DocumentViewer (`AgentInspector.tsx:156`), so none of the old assertions can ever pass).
- `AgentComposer.test.tsx` — 2 fail: `getByRole('option', …)` / `aria-selected` queries (`AgentComposer.test.tsx:118,130`) against options whose `role="option"`/`aria-selected` attributes were **removed** in this update (composer diff, model-dropdown buttons).
- `SessionSidebar.test.tsx` — 3 fail: button names `/New session/i` and `/Skills & Tools/i` no longer exist (rows renamed "New task" / "Skills" — `SessionSidebar.tsx:326-356`) and the placeholder `Search sessions...` changed (`:91` vs `:397`).
The three test files are **unmodified vs HEAD** (`git status` clean for them) — the UI change broke them, not vice versa.
Impact: CI red; also an accessibility regression (listbox semantics stripped from the model dropdown).
Fix: update the three suites to the new labels/modes, and restore `role="option"` + `aria-selected` (or equivalent `aria-pressed`) on dropdown options.

### F4 · P2 — Composer mode pill conflates `build` and `auto`
Evidence: `AgentComposer.tsx:1070` — `{agentMode === 'auto' ? 'Full access' : agentMode === 'build' ? 'Full access' : 'Plan mode'}`. But the engine treats them very differently: `auto` sets high/auto-approve behavior while `build` keeps approval gates (`AgentChatPanel.tsx:1205-1215`, effort mapping `:1948-1950`). The dropdown items are labeled correctly ("Full access"=build, "Autonomous"=auto, `:1076-1081`), yet once selected, both display the identical "Full access" pill — the user cannot tell whether commands will auto-run.
Fix: return `'Autonomous'` for `auto`.

### F5 · P2 — React keys fall back to array index for plan steps
Evidence: `AgentInspector.tsx:971` `key={step.id || idx}` and `:1056` same pattern. With `PlanStepState` having no `id` (F1), todo-list reorders cause index-keyed reconciliation — cosmetic churn (checkbox animation/state can jump between rows) rather than data corruption.
Fix: derive a stable key from `${idx}-${description}` or add ids where todos are parsed (`parsePlanMarkdown`, `agentRunner.ts:213-240`).

### F6 · P3 — Inert "Layout / Preferences" footer button
Evidence: `SessionSidebar.tsx:623-631` — `<button type="button" title="Layout / Preferences">` has **no `onClick`**. Dead control shipped in the new footer (the adjacent gear button is wired, `:632-643`).
Fix: wire it or remove it.

### F7 · P3 — Sidebar "Search" row focuses the input via `document.querySelector`
Evidence: `SessionSidebar.tsx:334-340` — `document.querySelector('[data-testid="session-search-input"]')`. Works today (the input carries the testid, `:397`) but bypasses React refs; breaks silently if a second instance ever mounts (e.g. Editor-side pane) or the testid is renamed.
Fix: lift a ref/callback prop instead of DOM scraping.

### F8 · P3 — Residual window where a subagent throw can still leak a session-cap slot
Evidence: the slot is incremented at `subagents.ts:785`, but the guarding `try` only begins at `:960` (after worktree acquisition `:792-806` and brain-context injection `:909-922`). `decrementSessionCount` now lives in `finally` (`:1430`) — a big improvement over HEAD — but an exception in that pre-`try` window would skip it. Both intervening blocks have their own `try/catch`, so the window is narrow (e.g. a throwing `buildInitialMessages` on malformed resume transcripts, `:928-935`).
Fix: start the `try` immediately after `incrementSessionCount`.

### F9 · P3 — Regression test weakened to match new behavior (documented, acceptable)
Evidence: `subagents.test.ts:1269-1277` (diff) — `expect(after).toBeGreaterThan(before)` loosened to `toBeGreaterThanOrEqual(before)` because M2 now decrements on completion. Rationale is commented in the test and the stronger invariant is covered by `subagents.auditFixes.test.ts:248`. Noted for the record; no action needed.

---

## 4. Verification results

### 4a. TypeScript — FAIL
`npx tsc --noEmit -p tsconfig.json` → **exit 2**, 7 errors (verbatim in F1). Config: root `tsconfig.json`; `package.json` `build` = `tsc && vite build`.

### 4b. Requested targeted suites — ALL PASS
`npx vitest run src/lib/coding/subagents.test.ts src/lib/coding/subagents.auditFixes.test.ts src/lib/coding/toolExecutor.readTracking.test.ts src/components/AgentTab/PlanUpdateLoop.test.tsx src/components/AgentTab/AgentTab.projectDelete.test.tsx` → exit 0:
```
Test Files  5 passed (5)
     Tests  75 passed (75)
```
Per file: `subagents.auditFixes.test.ts` 14 ✓ (incl. "does not permanently burn a cap slot when the model call throws"), `subagents.test.ts` 52 ✓, `toolExecutor.readTracking.test.ts` 3 ✓, `AgentTab.projectDelete.test.tsx` 5 ✓ (one benign jsdom warning: "Function components cannot be given refs… Check the render method of `AgentTab`" — originates from the test harness's mock of `AgentChatPanel`, not production code), `PlanUpdateLoop.test.tsx` 1 ✓ (no plan-loop regression).

### 4c. Additional suites covering modified components — PARTIAL FAIL
`npx vitest run SessionSidebar.test.tsx AgentComposer.test.tsx AgentInspector.test.tsx subagents.activity.test.ts` → exit 1:
- `subagents.activity.test.ts` — 2/2 ✓
- `AgentComposer.test.tsx` — 9/11 ✓, 2 ✗
- `SessionSidebar.test.tsx` — 7/10 ✓, 3 ✗
- `AgentInspector.test.tsx` — **0/19** ✗
Total: **24 failed | 18 passed** (details in F3).

---

## 5. What was checked and found sound

1. **DocumentViewer is fully integrated** — imported (`AgentInspector.tsx:12`), rendered as default "rest" mode with all required props (`:464-476`), reachable from chat file clicks via the controlled-view/imperative-handle path (`:271-284`, `:298-313`), auto-seeded from `docs/` + `README.md` (`:164-219`), with proper async cancellation (`DocumentViewer.tsx:57-131`).
2. **Every emitted event type has a live consumer** — command/git/edit/file/contextFile/plan (`agentRunner.ts:732-800` → `AgentTab.tsx:602-657`), phase (`:668-671` → header `AgentTab.tsx:1564-1580`), subagent activity (`subagents.ts:440-444` → `SubagentsPanel.tsx:119-124`), subagent command output (`subagents.ts:411-424` → `AgentTab.tsx:1226-1241`). Nothing is emitted into the void.
3. **No duplicated/orphaned listeners** — every subscription returns and is invoked as an effect cleanup (`subagents.ts:417,431`; `SubagentsPanel.tsx:123`; `AgentTab.tsx:1226-1241`); the previously-dead `clearSubagentActivities`/`cleanupBackgroundSubagents` exports are now actually called with an interval (`AgentTab.tsx:1210-1220`), fixing module-map growth.
4. **Stale-closure defenses hold** — refs for parent callbacks (`AgentChatPanel.tsx:1694-1696, 2829-2832`), generation guards on every runner callback (`:3084, 3101`, token listener), monotonic session-load id (`AgentTab.tsx:368-372`), stable `handlePlanUpdate` preventing the documented plan-loop (`AgentTab.tsx:1243-1249`, proven by `PlanUpdateLoop.test.tsx`).
5. **Error paths never strand the tab in "running"** — triple coverage: runner `finally` (`agentRunner.ts:2919-2941`), panel send `finally` (`AgentChatPanel.tsx:4128-4142`), stop handler + 1.5s hung-lock failsafe (`:4253-4267, 4349-4360`); errors surface as persisted assistant bubbles with actionable hints (new 5xx/breaker classes in `classifyGenerationError`, `agentRunner.ts:86-91`).
6. **Engine hardening from the audit doc is real and regression-tested** — M4 throttle genuinely gates (≤6 observed in-flight, `auditFixes.test.ts:276-315`), M2 decrement in `finally`, NEW-7 worktree removal by path, F2 breaker-class fidelity, M5 sync-task guard (`toolExecutor.ts:1277-1310`), M3 bounded read tracking (both layers), F3/F1 dedup widening, websearch retry+timeout. 14/14 `auditFixes` tests green.
7. **Persistence/session lifecycle unchanged and healthy** — lazy temp composers, DB-backed history hydration, cross-project cache, optimistic delete with rollback (`AgentTab.tsx:826-846`), PM-01 confirms, PM-04 delete-while-running guards (`:815-817, 894-897`), PM-09 running dot + per-row Stop (`SessionSidebar.tsx:782, 809-825`).
8. **Backward compatibility of shared APIs** — `FileIcon` gained an optional `path` prop without breaking any `name=` call site; `AgentToolEvent` union unchanged; `AgentInspectorHandle` gained `openDoc` without removing `openView`; `subagents.ts` exports used by the tab (`subscribeSubagentCommandActivity`, `clearSubagentActivities`, `cleanupBackgroundSubagents`) all still exist and are now consumed.
9. **Cosmetic-only diffs confirmed harmless**: `AgentTab.tsx` (header bar layout), `ToolCards.tsx` (colors), `AgentChatPanel.tsx` `FileEditSummaryCard` (ext badge + dir path display), `fastWorktree.ts` (correctness fix), `fileIcons.tsx` (additive prop).

---

*Report generated 2026-08-21 against working tree on branch `subagents` (HEAD `1e18411`). No fixes applied, nothing committed.*
