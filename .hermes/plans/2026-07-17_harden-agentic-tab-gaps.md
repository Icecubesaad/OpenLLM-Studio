# Harden Agentic Tab — Close Existing Gaps

User wants Codex-level hardening of EXISTING features only. No new features.
Approval mode "auto" stays as-is (user likes it).

## Gaps to harden

### P0-1: Gen failures have no retry (agentRunner.ts:1742)
- Error renders as plain `Error: ${errorText}` text bubble — no retry, no error classification
- 500 devs hitting rate limits see "Error: 429" and must retype everything
- **Fix:** Add a Retry button to error assistant messages in AgentChatPanel.
  - Classify error type from message (rate_limit / auth / network / model_error / unknown)
  - Retry button re-sends the LAST user message that preceded the error
  - Show error type as a small label/badge so user knows what went wrong
- **Files:** `src/components/CodingWindow/AgentChatPanel.tsx` (error bubble render),
  `src/lib/coding/agentRunner.ts` (emit error classification in error message metadata)

### P0-2: DB settings silently swallowed (coding_commands.rs:595-597)
- `db_path.open().ok().and_then(|conn| get_optimization_settings(&conn).ok())`
- DB locked/corrupt → agent silently uses defaults (num_ctx 20480, no GPU)
- 500 devs get degraded performance with zero indication
- **Fix:** Replace silent `.ok()` chain with explicit error logging via `eprintln!` +
  `tracing::warn!` (if available) so the Tauri log captures it. Return a Result or
  emit a warning event to the frontend so a toast can surface "Settings couldn't be
  loaded from database — using defaults."
- **Files:** `src-tauri/src/coding_commands.rs` (lines 595-597, 805)

### P0-3: Sandbox regex hardening (sandbox.ts)
- DANGEROUS_PATTERNS is bypassable: no coverage for PowerShell aliases, quoted paths,
  env-var expansion (`$env:`, `${...}`), base64-encoded commands, piped chains
- **Fix:** Add patterns for:
  - PowerShell aliases (`Remove-Item -Recurse -Force`, `ri`, `del`, `erase`)
  - Env-var path bypass (`$HOME`, `$env:USERPROFILE`, `~`)
  - Base64 encoded commands (`-EncodedCommand`, `-e `, `-enc `)
  - Chained destructive commands via `;`, `|`, `&&`, `||`
  - `Start-Process` with destructive targets
  - `format`, `diskpart`, `bcdedit` (Windows-specific destructive tools)
- **Files:** `src/lib/coding/sandbox.ts`

### P1-1: Sidebar rename/delete errors swallowed (SessionSidebar.tsx:185-223)
- Four catch blocks: `/* keep silent; parent surfaces toasts if needed */`
- But NO toast wiring exists in AgentTab for these paths
- Delete fails → chat reappears on reload, user confused
- **Fix:** Add an `onError` callback prop to SessionSidebar, wire it in AgentTab
  to show a toast (or inline error banner). Surface the actual DB error message.
- **Files:** `src/components/AgentTab/SessionSidebar.tsx`,
  `src/components/AgentTab/AgentTab.tsx` (wire onError → toast)

### P1-2: Network egress via start_process (sandbox.ts)
- sandbox.ts flags `curl`/`wget`/`ssh`/`scp` for approval
- But agent can bypass via `start_process` (spawn Node/Python script that does fetch)
- **Fix:** Extend `classifyCommand` to also scan `start_process` / `Start-Process`
  arguments for network-indicator substrings (`http://`, `https://`, `fetch(`,
  `requests.get`, `urllib`, `socket`). Flag for approval if found.
- **Files:** `src/lib/coding/sandbox.ts`

### P2-1: projectPlanDoc dead wiring cleanup (AgentTab.tsx:1443)
- `projectPlanDoc={null}` is always null — PlanPanel reads disk directly
- Dead prop causes confusion
- **Fix:** Either remove the prop from AgentInspector interface, or wire it to
  actually load plan.md content. User said no new features → remove dead prop.
- **Files:** `src/components/AgentTab/AgentTab.tsx`, `src/components/AgentTab/AgentInspector.tsx`

## NOT doing
- Default approval mode change (user likes "auto")
- OS-level sandbox (landlock/seatbelt/Windows) — new feature, too big
- ChangeTransaction wiring — new feature, Codex doesn't have it either
- Auto-context visibility in Sources panel — new feature addition

## Verification
- `npx tsc --noEmit` → clean
- `npm run build` → exit 0
- `npx vitest run src/components/AgentTab/AgentTab.test.tsx src/components/AgentTab/SessionSidebar.test.tsx src/components/CodingWindow/AgentChatPanel.test.tsx --no-file-parallelism`
- `cd src-tauri && cargo check` → Finished
- Manual: trigger a gen error, verify Retry button appears and works
