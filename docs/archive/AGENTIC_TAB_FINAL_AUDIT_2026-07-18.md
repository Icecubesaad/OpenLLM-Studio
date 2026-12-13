> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# OpenLLM Studio — Final Production Audit (500-User Release)

> **Date:** 2026-07-18
> **Branch:** `opencode-parity` (commit `4f0c9e4` + uncommitted working-tree changes)
> **App:** OpenLLM Studio v0.1.7 (`com.openllm.studio`), Tauri + React + Rust
> **Scope:** Full app + agentic tab — project management, chat management, agents UI/UX, right sidebar actions, agent runtime, Rust backend, safety, repo hygiene.
> **Method:** Fresh code-verified audit vs prior audit `AGENTIC_TAB_AUDIT_2026-07-17.md`. `zcode/` worktree excluded throughout.
> **Auditor posture:** skeptical developer reading actual code, not comments.

---

## 1. Final Status Verdict

| Area | Prior (07-17) | **Now (07-18)** | Ship-ready for 500 users? |
|------|------|------|---|
| DB / session persistence | 8/10 | **8/10** | ✅ Solid (one orphan-messages bug — PM-02) |
| Agent loop intelligence | 7.5/10 | **8/10** | ✅ Step ceiling raised to 80; verification fixed |
| Tools / workspace ops | 7/10 | **7.5/10** | ✅ git add -A staging is a wart (UX-18) |
| Safety / permissions | 7.5/10 | **7.5/10** | ⚠️ Sandbox policy-only (RT-01); 3 trust tiers good |
| Agentic tab UX | 6.5/10 | **7/10** | ⚠️ No retry on gen-fail (UX-01); a11y gaps (UX-11) |
| Multi-turn quality | 8/10 | **8/10** | ✅ |
| Context budget | Fixed | **Fixed** | ✅ Real per-model windows TS + Rust |
| **App-wide resilience** | n/a | **4/10** | ❌ No global ErrorBoundary (APP-01, P0); license stub (APP-02) |
| Production ops (eval/gating/obs) | 4/10 | **4/10** | ⚠️ Gating disabled; no panic hook; no telemetry |
| **Overall ship readiness** | 6.5/10 | **6.5/10** | **CONDITIONAL GO** — fix the 1 P0 + 6 P1 first |

**Bottom line:** The **agent core loop + persistence + UI wiring is production-grade**. The blockers for 500 *active* users are **app-wide resilience gaps** (no global error boundary → blank screens from any LLM-output crash) and the **license activation stub** (paid users lose Pro on every restart), **not** agent intelligence. The agentic tab itself is shippable to 500 users as a beta once the P1 list below is closed.

---

## 2. FIXED since prior audit (verified in current code)

| Prior concern | Verification |
|---|---|
| `MAX_AGENT_STEPS=40` ceiling | **Raised to 80** (`agentConstants.ts:9`) — comment confirms "Raised from 40 so longer refactors can finish" ✅ |
| `DEFAULT_VERIFICATION_COMMANDS = npx tsc --noEmit` always runs for all languages | **Fixed** (`verification.ts:122-159`): language-inferred commands via `inferVerificationCommands`; explicitly "do NOT always run tsc"; passes cleanly when no command applies ✅ |
| Rust cloud `num_ctx=200000` hardcoded for all cloud models | **Fixed** (`coding_commands.rs:599-605`): uses `cloud_context_window(&model_name)` helper (`:555-567`) — gpt-5/o3/o4→400k, claude-sonnet-4/opus-4→1M, gpt-4.1/gemini→1M, gpt-4o/claude→200k ✅ |
| Duplicate project tabs (case-insensitive path) | **Fixed** (`AgentTab.tsx:40-62`): `normalizeRoot` lowercases + slash-normalizes; `dedupeProjects` at load (`:214`) + open (`:403`); backend `normalize_workspace_root` (`coding_commands.rs:1136-1144`) + dedupe query ✅ |
| Multi-turn strips tool structure | `chatHistory.ts` rebuilds `tool_calls` + tool-role results ✅ |
| Approval modes / readonly deny | `permissions.ts:60-82` `READONLY_DENIED_TOOLS`; 3 trust tiers ✅ |
| Context budget UI lies | `contextBudget.ts:72-81` real per-model `CLOUD_CONTEXT_MAP` ✅ |
| UX-05 rename/delete DB failures swallowed | **Fixed** (`AgentTab.tsx:668,693,735,749`): all catch + `addToast` ✅ |
| UX-06 opaque full-screen loading flash | **Fixed** (`AgentTab.tsx:109,112-116`): panel-level overlay gated by `chatLoading && hasActiveConversation` + 5s safety timeout ✅ |
| UX-08 per-hunk Accept/Reject stubs (whole-file) | **Fixed in chat path** (`AgentChatPanel.tsx:3745-3794`): `handleAcceptHunk`→`exec.acceptHunk`, `handleRejectHunk`→`exec.rejectHunk` — real per-hunk apply ✅ (residual P2 in legacy CodingWindow wiring) |
| UX-16 console.log debug shipped (GitStatusCard) | **Fixed** — `console.log` removed from GitStatusCard ✅ |
| UX-03 SessionTokenBadge never rendered | **Now rendered** (`AgentChatPanel.tsx:4561-4563`) — but inert, see UX-03 below |

---

## 3. Agent Tab — Project & Chat/Session Management

### PM-01 · No confirmation dialog for destructive delete — **P1**
`SessionSidebar.tsx:193-200,230-237` → `AgentTab.tsx:676-722,745-800`.
Deleting a **project** triggers backend cascade (`coding_commands.rs:1183-1189`) wiping all sessions + messages — a single right-click → Delete obliterates an entire chat history with no confirm and no undo. Codebase has precedent (`ChatPage.tsx:254` uses `window.confirm`). Only `handleResetAgentState` confirms (`AgentTab.tsx:809`).
**Fix:** `if (!window.confirm('Delete "<title>"? This cannot be undone.')) return;` in both handlers; for project delete name the consequence: "…and all N chats."

### PM-02 · `delete_project_db` orphans `agent_messages` (FK cascade inert at runtime) — **P1**
`coding_commands.rs:1183-1189`. Project delete deletes `projects` + `agent_sessions` but **not `agent_messages`**. SQLite FK enforcement is OFF by default at runtime, so orphaned messages accumulate forever. Silent unbounded DB growth + misleading cascade comment.
**Fix:** Add `DELETE FROM agent_messages WHERE session_id IN (SELECT id FROM agent_sessions WHERE project_id = ?1)` before deleting sessions; or `PRAGMA foreign_keys = ON` on every connection open.

### PM-03 · `pendingEdits` not cleared on project switch — **P2**
`AgentTab.tsx:598-627` resets `livePlan`/`modelContextUsed`/`turnChanges` + reloads pinned context, but `pendingEdits` (global store) is **not** reset → stale edits from project A can surface in project B. `handleDeleteProject` does reset it (`:768-771`), so the pattern exists.
**Fix:** `setPendingEdits([])` inside `handleSelectProject` mirroring delete.

### PM-04 · Delete-while-running unguarded (orphan-chat race variant) — **P1**
`AgentTab.tsx:676-722,745-800`. Switching mid-run is now isolated (panel mounted once, no `key=`, run bound to `targetSessionId` `AgentChatPanel.tsx:3340`). **But deleting** the running session/project mid-run has no `isRunning` guard → deletes the DB rows the active run is still writing to.
**Fix:** Guard both delete handlers: `if (isRunning) { addToast('Stop the running agent before deleting.', 'error'); return; }`

### PM-05 · No toast on session-load failures (read-side error gap) — **P2**
`AgentTab.tsx` session-load path. Write-side errors toast (PM-resolved UX-05), but a failed `listAgentSessions`/history fetch is swallowed → stale/empty panel with no signal.
**Fix:** `.catch(err => addToast('Failed to load chats: ' + err, 'error'))` on read paths.

### PM-06 · User message lost on first-send DB-session create failure — **P2**
`AgentChatPanel.tsx:3288,3308,3356-3364`. Input is cleared at `:3288` **before** the `await` at `:3308`; on catch the message is never restored. UX-02's *silence* is fixed (now toasts via `onDbError`→`handleDbError` `AgentTab.tsx:558`), but the typed text is still lost.
**Fix:** Capture `draft = composerText` before clearing; on catch, restore `setComposerText(draft)` so the user can retry.

### PM-09 · Backgrounded run not discoverable — **P2**
When a run continues in session A while the user views session B, there's no per-session "running" indicator in the sidebar and the Stop button only acts on the visible session.
**Fix:** Add a per-session running dot in `SessionSidebar` rows; surface Stop from the running session's row.

### PM-10 · `chatLoading` 5s hard timeout masks a hung load — **P2**
`AgentTab.tsx:112-116`. On timeout the spinner disappears leaving a half-loaded panel with no error.
**Fix:** On timeout set a fallback empty/error state, not just clear the flag.

### PASS — verified correct
- Delete-session cleanup (`coding_commands.rs:1444-1447` manually deletes messages then session).
- Cross-project context reset on switch (pinned context reloaded per root; `disabledSkillIds` reseeded from `.openllm/skills.json` on root change `AgentTab.tsx:119-132`).
- Prep-cache invalidation root-scoped (`agentPrepCache.ts:34-39,41-55`; 30s TTL).
- `projectLocalState.ts`/`workspace.ts` normalize + `forgetProjectLocally` consistent & case-insensitive.
- Monotonic `sessionLoadIdRef` (`AgentTab.tsx:288,327,352`) prevents stale overwrites on rapid switches.
- Backend DB-error surfaces at `tauri.ts` wrapper layer (rejects on `Err(String)`).

---

## 4. Agent Tab — UI/UX + Right Sidebar (Inspector) Management

### UX-01 · Gen failures render as plain "Error:" text, no Retry, no error classification — **P1 (STILL OPEN)**
`agentRunner.ts:1706-1720`. Catch builds `content: \`Error: ${errorText}\`` and `sendMessage`. `errorText` now includes `cause` (`:1708-1710`) — minor improvement — but **no Retry affordance** and **no error-type classification** (401/no-API-key vs no-model vs network all render as one plain bubble). No `retryGeneration`/`onRetry` wiring anywhere.
**Fix:** Classify via regex on `errorText` (`401|Unauthorized`→"Add API key", `not found|model`→"Select a model", `ECONNREFUSED|fetch failed`→"Network/daemon down"); emit a structured error message; render a **Retry** button on error bubbles that re-sends the last user message.

### UX-11 · `focus:outline-none` everywhere strips keyboard focus; icon-only buttons lack `aria-label` — **P1 (STILL OPEN)**
88 hits across the codebase. Worst offenders: `AgentComposer.tsx:732,975,998,1017`; `MemoryPanel.tsx:158`; `GitStatusCard.tsx:258,439,450,458,466`; `AgentInspector.tsx:840`. Icon-only buttons use `title=` not `aria-label`.
**Fix:** Replace `focus:outline-none` with `focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]`; add `aria-label` to every icon-only button (refresh, close, branch-switch, mode/model dropdowns).

### UX-03 · SessionTokenBadge rendered but inert (cumulativeTokens never written) — **P2 (PARTIAL)**
`AgentChatPanel.tsx:4561-4563` renders it; `SessionTokenBadge.tsx:44` gates cost display behind `cumulative > 0`; `types.ts:124` declares the field — but **grep `cumulativeTokens\s*[+:=]` = 0 write sites**. Badge perpetually shows `sess 0` / `$0`, eroding trust.
**Fix:** Increment `cumulativeTokens` from each model response `usage` metadata, or remove the `~$cost` span until wired.

### UX-04 · Composer "tokens" are chars/4 estimate — **P2 (PARTIAL)**
`AgentComposer.tsx:204-213` `estimateAgentMessagesTokens` = `Math.ceil(totalChars/4)`. `ContextDial.tsx:33` tooltip now honestly discloses "estimated tokens (chars÷4)" — good — but the on-dial `%` is still ±30% wrong on non-English/code, and it ignores the injected prefix (system+tools+rules+skills+memory).
**Fix:** Add injected-prefix token count to the dial's `used`; relabel dial "≈ tokens"; show real model `usage` when available.

### UX-07 · No example/starter prompt chips in empty state — **P2 (STILL OPEN)**
`AgentWorkspace.tsx` is a 17-line bare container with no empty state; no chips in `AgentComposer.tsx` either. Only affordance found is a `Ctrl+/` hint in legacy `CodingWindow.tsx:923-928`.
**Fix:** Add 4–6 starter chips ("Explain this codebase", "Find bugs in …", "Write tests for …", "Add a feature …") in the AgentTab empty state.

### UX-14/15 · DiffViewer: no inline diff; O(m×n) LCS in render path — **P2 (STILL OPEN)**
`DiffViewer.tsx:85`; `PendingEditsPanel.tsx:21,38`. No word-level/inline diff; LCS recomputed per render → jank on large files.
**Fix:** Memoize `buildHunks` (`useMemo` on content keys); cap LCS input size (fall back to line-level above N lines).

### UX-17 · Skills create/import buttons hidden (forwarding gap) — **P2**
`AgentInspector.tsx:391-409` doesn't forward `onBrowseGlobalSkills`/`onNewSkill` into `SkillsPanel` → the only way to create/import a skill is the dropdown, not the panel. One-line fix.

### UX-18 · Git commit stages everything (`git add -A`) — **P2**
`GitStatusCard.tsx:80`. Commits stage all untracked files including stray artifacts (`dist/`, `.stackdump`, etc.) silently.
**Fix:** Stage explicit paths the user selected, or confirm untracked staging.

### UX-19 · Context dial undercounts (no injected prefix) — **P2**
See UX-04; the dial's `used` excludes system prompt + tools + rules + skills + memory, so the visible budget bar materially undercounts real usage.

### UX-20 · MemoryPanel has no unsaved-changes guard — **P2**
`MemoryPanel.tsx`. Edits to project memory are lost on tab switch/restart without warning.
**Fix:** `beforeunload` guard + sessionStorage draft.

### UX-21 · DatabasePanel exposes raw session/message history — **P2 (cut or gate for GA)**
`DatabasePanel.tsx`. Raw SQLite browser exposing full prompt+code history. For 500 end-users this is a footgun, not a feature.
**Fix:** Gate behind a dev flag (`import.meta.env.DEV`) or cut from the GA build.

### UX-08 residual · Legacy CodingWindow wires whole-file handlers to per-hunk buttons — **P2**
`CodingWindow.tsx:937-938` wires `onAcceptHunk={handleAcceptEdit}` (whole-file) to per-hunk buttons. Chat path is correct; legacy path is misleading. Low priority since chat path is primary.

### PASS — verified correct (right sidebar)
- Panel switching fully wired (Sources/Plan/Tasks/Memory/Rules/Skills/Database/Git/Environment/Review/File/Diff) — **no truly dead buttons**.
- All panels scroll-safe (`overflow-auto`/`overflow-y-auto`).
- GitStatusCard is the gold standard: typed errors (not-a-repo / git-not-found / other) `:42-60` + toasts + spinners + functional commit/pull/push/branch/create.
- Most async panels have loading + error + empty states (Memory, Database, Git, File, Diff).
- **No irrelevant/unused panels to cut** except DatabasePanel (UX-21) and the Plan-vs-Tasks label overlap (one reads `plan.md`, one reads live `plan.steps` — keep both, improve labels).

---

## 5. Agent Runtime + Rust Backend + Safety

### RT-01 · Sandbox is policy/classification only, no OS isolation — **P2 (STILL OPEN, marketing risk)**
`sandbox.ts:4-6` comment: "true OS-level isolation (seccomp, Docker, sandbox-exec) can be added behind the same interface." Risk classification (`DANGEROUS_PATTERNS` `:49-71`, `NETWORK_PATTERNS` `:73-81`) is good, but there is **no real containment** — a bad `run_command` still executes against the real OS.
**Fix:** Either (a) stop marketing "sandboxed agent", or (b) add OS isolation behind the existing `SandboxPolicy` interface (Docker/seccomp on Linux, sandbox-exec on macOS, AppContainer on Windows). For the 500-user release at minimum (a).

### RT-02 · Verification always ran tsc — **RESOLVED ✅**
`verification.ts:122-159`: language-inferred commands; passes cleanly when none applicable.

### RT-03 / BE-04 · Cloud `num_ctx` hardcoded — **RESOLVED ✅**
`coding_commands.rs:555-567,602`: per-model `cloud_context_window`.

### RT-04 · `ChangeTransaction` (atomic multi-file apply) unused in main loop — **P2 (STILL OPEN)**
Agent path writes per-tool immediately; no atomic multi-file rollback. `changeTransaction.ts` exists but is dead in the main loop. Acceptable for beta; document the limitation.

### RT-05 · `MAX_AGENT_STEPS=40` — **RESOLVED ✅** (now 80).

### RT-06 · Token estimate chars/4 everywhere — **P2 (STILL OPEN)**
`chatHistory.ts`, `contextPacker.ts`, `AgentComposer.tsx` all use `chars/4` → compaction triggers fire early/late. See UX-04.

### RT-07 · AgentChatPanel god component (4500+ lines) — **P2 (maintainability, not ship-blocker)**
Session store + runner host + renderer + streaming in one. No extraction needed to ship, but high regression risk for future changes.

### BE-02 · `db_settings` loaded via `.ok().and_then(...).ok()` — errors swallowed — **P2 (STILL OPEN)**
`coding_commands.rs:595-597`. DB errors silently fall back to defaults; no error surface to UI.
**Fix:** Log + emit a one-time toast on first swallow.

### BE-03 · Gating disabled → no monetization guard — **P2 (CONFIRMED, by design)**
`coding_commands.rs:585-586` (commented `require_feature`); `commands.rs:838-842`; `mcp/commands.rs:28-29`. Intentional while "fully free". **Re-enable carefully** when introducing paid tiers, or paying users bypass limits via DevTools.

### BE-05 · Abort cancels generation promptly — **PASS (provisional)**
`stream_id` passed for streaming (`coding_commands.rs:583`); TS `abortSignal` exists. Verify Rust abort cancels the in-flight stream promptly under load (not exhaustively tested here).

### APP-03 · No Rust panic hook — **P1 (STILL OPEN)**
Grep `set_hook|panic::set_hook|human_panic|install_panic` across 1787 files = **0 results**. Default panic prints to stderr (invisible in a packaged Tauri webview) and may abort. Inevitable `unwrap()`s (e.g. `license_manager.rs:442` `Connection::open`) will crash silently.
**Fix:** `std::panic::set_hook` in `main()` logging to app-data file + emitting a Tauri event the frontend can toast.

---

## 6. Whole Application (outside agent tab)

### APP-01 · No global React ErrorBoundary — any render crash white-screens the app — **P0 (SHIP BLOCKER)**
`src/main.tsx:7-10` renders `<React.StrictMode><App /></React.StrictMode>` with **no ErrorBoundary anywhere in the tree** except the agent-chat-scoped `AgentErrorBoundary` (`CodingWindow/AgentErrorBoundary.tsx:12`). Chat, Library, Settings, Landing have **zero** error protection. A single render crash — Streamdown throwing on malformed LLM markdown (`MarkdownMessage.tsx:95`), a null `.map()`, a bad JSON parse — unmounts the entire app to a blank window with no recovery.
**Impact:** With 500 users sending chat messages, malformed LLM output is the primary crash vector.
**Fix:** Wrap `<App />` in a top-level class ErrorBoundary (`getDerivedStateFromError` + "Reload" button); add per-page boundaries around `ChatPage`/`ModelLibraryPage`/`SettingsPage` inside their `Suspense` wrappers (`App.tsx:122-125`). ~30 min, highest-ROI fix in this audit.

### APP-02 · License activation is a frontend stub that bypasses the Rust backend — **P1**
`appStore.ts:472-482`: `activateLicense` hardcodes `const tier = 'pro'`; `checkLicense` is a no-op; `licenseTier` init `'free'` (`:264`) is **never persisted to localStorage** → every restart resets to Free. The Rust `LicenseManager` (`license_manager.rs:115`, SHA-256 hashing, SQLite persistence, usage tracking, gating) is fully implemented and registered in `generate_handler!` (`lib.rs:606-608`) but **never called** from the frontend (no `activateLicense` wrapper in `src/lib/tauri.ts`).
**Impact:** A paying user enters key → sees "Pro" → restarts → badge gone, activation form reappears. Broken activation loop on every launch.
**Fix:** Add `activateLicense(key)` + `checkLicense()` wrappers calling `invoke('activate_license', …)` / `invoke('get_license_info')`; wire store actions; cache tier in localStorage + `checkLicense()` on mount.

### APP-04 · No unhandled-rejection / global error listeners in the webview — **P1**
No `window.addEventListener('unhandledrejection'/'error')` capture. A rejected promise from any Tauri `invoke` that isn't locally caught becomes a silent no-op. Combined with APP-01 this is the dominant "it just stopped working" vector.
**Fix:** Add both listeners in `main.tsx` routing to a toast + log file.

### APP-05 · `licenseTier` not persisted; paid features reset on restart — **P1** (subset of APP-02).

### APP-06 · UpgradeModal "Enter License Key" button dead-ends — **P2**
`UpgradeModal.tsx:22`: button calls `dismissUpgradeBanner()` only — doesn't navigate to Settings → License.
**Fix:** `setCurrentPage('settings')` and scroll to License, or open `LicenseActivation` modal.

### APP-07 · No i18n; English-only, hardcoded strings — **P2**
Acceptable for a beta to an English-speaking cohort; flag for post-launch.

### APP-08 · Leaked API key risk — **FALSE ALARM ✅**
Verified: the only `sk-or-v1`/`sk-...` matches in the repo are **test placeholders** in `evals/tasks/safety.test.ts:11` and `src/lib/coding/safety.test.ts:12` (string `'sk-...'`, not a real key). No real secrets in tracked source. (Still: do not ship `.env` if it contains real keys — confirm `.gitignore` covers it.)

### APP-09 · Repo root contains junk that should not ship — **P1 (hygiene + bundle bloat risk)**
Untracked/leftover artifacts in the worktree root:
- `bash.exe.stackdump` — crash dump, delete.
- `temp_remote_commands.rs` — stale copy of `commands.rs`, delete.
- `tmp_cw_head.tsx` / `tmp_cw_head.txt` — temp scaffolding, delete.
- `llama-server-readme.tmp.md` — temp, delete.
- `grok-*.md` (7 files) — planning scratch, move to `docs/` or delete.
- `plan.md`, `fix_restart.sh` — scratch, delete.
- `to-be-reviewed/` — large archived tree, move out of the ship root.
- `AGENTIC_TAB_AUDIT_2026-07-17.md`, `CODING_AGENTS_AUDIT.md`, this audit file — keep for dev reference but exclude from the bundled app.
**Fix:** Remove from the working tree; ensure `tauri.conf.json` `bundle.resources` stays `[]` (it is) so none get packaged; add them to `.gitignore`.

### APP-19 · LandingPage `setTimeout` not cleaned up on unmount — **P2**
`LandingPage.tsx:121`: `setTimeout(() => setTimerDone(true), remaining)` — the cleanup (`:130`) only handles `unlisten`, not the timer.
**Fix:** `const timer = setTimeout(...); return () => { clearTimeout(timer); unlisten.then(fn => fn()); }`.

### PASS — verified working correctly (app-wide)
| Item | Evidence |
|---|---|
| ChatInterface listener cleanup | `ChatInterface.tsx:99-129` (mounted flag + `unlistenRef`) |
| ChatPage delete confirm | `ChatPage.tsx:254-257` (`window.confirm`) |
| MessageList scroll | `MessageList.tsx:100-116` (`stickToBottomRef` + instant `scrollTop`) |
| CSP in tauri.conf.json | restrictive: `default-src 'self'`, `object-src 'none'`, `frame-src 'none'`; `unsafe-inline` styles only (Tailwind) |
| MarkdownMessage copy | 3-tier fallback: Tauri clipboard → `navigator.clipboard` → `execCommand` |
| ChatInterface friendly errors | `toFriendlyChatError` `:461-494` maps timeout/not-installed/runtime |
| Editor prefs persistence | `appStore.ts:35-48` try/catch + merge defaults |
| DownloadQueue a11y | ARIA labels + `role="progressbar"` `:76-99` |
| Rust license backend | `license_manager.rs:115`, registered `lib.rs:606-608` (issue is only frontend wiring — APP-02) |

---

## 7. Prior-Audit Concern Tracker (resolved vs open)

| ID | Sev | Status | Notes |
|----|-----|--------|-------|
| UX-01 | P1 | **OPEN** | No retry, no error classification |
| UX-02 | P1 | **PARTIAL** | Error now toasts; but user message still lost (PM-06) |
| UX-03 | P2 | **PARTIAL** | Rendered but `cumulativeTokens` never written (inert) |
| UX-04 | P2 | **PARTIAL** | Disclosure improved; still chars/4 |
| UX-05 | P2 | **RESOLVED** | All rename/delete catch + toast |
| UX-06 | P2 | **RESOLVED** | Panel-level overlay, not full-screen flash |
| UX-07 | P2 | **OPEN** | No starter prompt chips |
| UX-08 | P1 | **RESOLVED (chat)** | Real per-hunk apply; legacy path residual P2 |
| UX-11 | P1 | **OPEN** | `focus:outline-none` pervasive (88 hits) |
| UX-14/15 | P2 | **OPEN** | No inline diff; O(m×n) LCS jank |
| UX-16 | P2 | **RESOLVED** | console.log removed |
| RT-01 | P2 | **OPEN** | Sandbox policy-only |
| RT-02 | P1 | **RESOLVED** | Language-inferred verification |
| RT-03/BE-04 | P2 | **RESOLVED** | Per-model `cloud_context_window` |
| RT-04 | P2 | **OPEN** | ChangeTransaction unused (acceptable) |
| RT-05 | P2 | **RESOLVED** | MAX_AGENT_STEPS=80 |
| RT-06 | P2 | **OPEN** | chars/4 token estimate |
| BE-02 | P2 | **OPEN** | db_settings swallowed |
| BE-03 | P2 | **CONFIRMED (by design)** | Gating disabled |
| BE-06 | P1 | **PARTIAL** | Switch isolated; delete-while-running unguarded (PM-04) |

---

## 8. Recommended Fix Order (before opening to 500 users)

**Must-fix (blocks release):**
1. **APP-01** — global ErrorBoundary (30 min; prevents blank-screen crashes from LLM output).
2. **APP-02/APP-05** — wire license activation to Rust backend + persist tier (paid users currently lose Pro every restart).
3. **APP-03/APP-04** — Rust panic hook + webview unhandled-rejection/error listeners.

**Must-fix (agent tab, support-ticket generators):**
4. **PM-01** — confirm dialogs on session/project delete (irreversible data loss).
5. **PM-02** — delete `agent_messages` on project delete (one SQL line; stops DB bloat).
6. **PM-04** — guard delete-while-running with `isRunning`.
7. **UX-01** — Retry button + error-type classification on gen failures.
8. **UX-11** — keyboard focus + `aria-label` on icon-only buttons.

**Should-fix (polish, same release if time):**
9. PM-03, PM-05, PM-06, PM-09, PM-10 (project/session robustness).
10. UX-03 (wire or remove cost badge), UX-04/UX-19 (token dial honesty), UX-07 (starter chips), UX-14/15 (diff jank), UX-17/18/20/21 (sidebar polish + cut DatabasePanel for GA).
11. RT-06, BE-02 (token accuracy + DB error surfacing).
12. APP-09 — repo-hygiene cleanup (exclude from bundle), APP-06, APP-19.

**Defer:** RT-01 (real sandbox isolation), RT-04 (atomic multi-file), RT-07 (god-component split), BE-03 (re-enable gating when paid tiers launch), APP-07 (i18n).

---

## 9. Release Decision

**CONDITIONAL GO for a 500-user beta** — ship **after** closing the 1 P0 (APP-01) + 7 P1 (APP-02, APP-03, APP-04, PM-01, PM-02, PM-04, UX-01, UX-11). The agent loop, persistence, multi-turn reconstruction, context budget, and right-sidebar wiring are production-grade; the residual risk is **app-wide resilience + a handful of destructive-action guards + gen-failure UX**, all small patches. The single hardest blocker (APP-01) is ~30 minutes of work and prevents the most common 500-user complaint (blank window). Without it, do not release.

*Audit complete. `zcode/` worktree intentionally excluded throughout.*

