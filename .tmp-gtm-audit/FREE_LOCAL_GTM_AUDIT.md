# OpenLLM Studio — Free-Local Feature Audit (branch `subagents` @ 611e097)

Scope: free local product only. Paid/team/compliance/updater excluded.
Method: 6 GTM-engineer subagents read implementation source only (no .md/test reliance); zcode/ untouched. Lead verified the top blockers below in source.
Overall free-local feature score: **64/100 — usable with caveats.**

Area scores: agent core loop 70 · tools/execution 61 · context/retrieval/memory 62 · sessions/state/extensibility 62 · agent UI ~50 · local platform 78.

---

## A. Coding agent core loop — 70/100

**Shippable:** single-agent build/plan loop on local models (read→edit→verify with manifest-guarded gates); read-only exploration with dedup; todowrite/plan tracking + crash resume; headless AgentCli.run; local prompt path; backoff/timeout/breaker/grammar/tier hardening.
- `AgentRunner.run` (agentRunner.ts:626): abort wiring, per-step model retry, `attempt_completion` verification gate ≤3 rejections then hard-stop (2046–2100), approval default-deny at runner level (2280–2292), snapshot every 10 steps (2904). Model call: 180s turn timeout + 1 retry, 429/5xx exponential backoff 2s→30s ×5, breaker ignoring transients, 400 fail-fast (1497–1703).
- `AgentBrain`: zero-cloud-dependency init, memory recall every 5 steps capped 1500 tok (beforeModelCall 276–338), output truncation >10k.
- Phase tool sets, loop detection (exact/near/cycle), stall kills, staged compaction pipeline all real.

**Blockers (free-local):**
1. Subagent `codingAgentChat` has no turn timeout (subagents.ts:1111–1113) while the runner passes `MODEL_TURN_TIMEOUT_MS` (agentRunner.ts:1561). A hung local turn pins the session mutex + global slot. — VERIFIED: no `MODEL_TURN_TIMEOUT_MS` in subagents.ts.
2. Worktree failure silently falls back to shared workspace (subagents.ts:834–845) while prompts demand 2–3 parallel engineers — parallel local engineers on one tree = clobbered files. Surface the fallback or force serial when `wtPath==null`.
3. `AgentCli` structured-output fiction: accepts `outputSchema` but never enforces, counters hardcoded (agentCli.ts:62,111,124). Don't sell CI/structured output until enforced.

**Risks:** delegation-heavy prompts × weak local models (scope team mode to ≥14B); `AUTO_CONTINUE_STEPS=300` unbounded-feeling runs (meter exists — wire it); custom-agent YAML silently drops complexity; dead `agentState` machine, dead persona gate, workflow budget/parallel gaps; subagent empty-response `completed:true` and `__PENDING__` batch filler mislead parents.

---

## B. Tools & execution safety — 61/100

**Shippable:** read/search/list/glob/grep/LSP lookup; edit/apply/batch_patch (atomic) with syntax check + lint; plan-mode doc writes; test detection; verification gate + 3-iteration fix loop; bounded monitors; stuck scoring; retry/breaker; backend path-scope validators; PTY + sync runner with timeouts/truncation/process-groups.

**Blockers (free-local):**
1. Process kill path broken: `terminalKillProcess(id)` / `terminalKillOwnedProcesses(runId)` (terminal.ts:140,150) omit `workspace_root`, which Rust requires (terminal.rs:1545+, e.g. 1228/1333) — background work unkillable via UI. — VERIFIED.
2. `run_git_command` subcommand-unrestricted (coding_commands.rs:1725–1762); TS-side check skipped on `allow`. Add read/mutating split; block `push --force`, `reset --hard`, `clean -fdx`.
3. MCP approval by name-substring (toolExecutor.ts:172–200, tools.ts:1270–1280) — non-matching tools skip permission. Require explicit per-tool permission, default prompt.
4. Init-window writes: `permissions={}` + `DEFAULT_PERMISSIONS` allow (permissions.ts:23,304; toolExecutor.ts:621) — default-deny/ask until `loadPermissions` resolves.
5. `testRunner` filter/subdir shell injection incl. `shell:true` fallback (testRunner.ts:118,212–255). Quote/allowlist, guard fallback.
6. Generic-codeblock→`write_file` recovery (toolCallParser.ts:500) + #4 — gate recovered writes behind approval or drop that extractor.

**Risks:** no OS isolation (sandbox.rs only logs/writes profiles; sandbox.ts header admits it — no sandbox claims); AGENTS.md boundaries prompt-only; `git_checkpoint add -A` sweeps secrets; `redactSecrets` partial; narrow Rust dangerous-list; hook fail-open; TOFU workspace pin; replay files retain raw content.

---

## C. Context, retrieval, memory — 62/100

**Shippable:** context budget dial + working-memory packer (delta needs per-entry caps); heuristic + local-LLM full-replace compaction; keyword search + codebase map; file-backed memory + combined block; history rebuild for fresh sessions; PromptContext default render; mention file/folder suggestions; patch fuzzy matching.

**Blockers:**
1. Per-`search_codebase` full reindex + CodeGraph rebuild + unbounded `git log --numstat` (toolExecutor.ts:2339–2354, hybridIndex.ts:108–149) — cache/incrementalize and bound git history; large repos pay full price per call.
2. `EvalHarness.runTask` pass = `result.completed`, never checks `expectedFiles`/`verifyCommand` (evalHarness.ts:130–150) — gate is vacuous; enforce verification.
3. Mention injection has no total budget (mentions.ts:66–131,217–282); composer `expandMentions` drops `@file` (mentions.ts:170–214 vs AgentComposer.tsx:504) — cap total chars, unify paths.

**Risks:** `autoCompact` 80k default never fires on 20k local ctx; subagent 32k floor overflows small models; `dream()` ephemeral + age-prunes; embedding-dim mixing zeroes scores silently; name-collision edges inflate blast radius; legacy history tool-call ID mismatch; `minimal` prompt drops tools; fuzzy anchor overmatch; memory write races + global profile.

---

## D. Sessions, state, workspaces, extensibility — 62/100

**Shippable:** git-workspace checkpoints + rewind points; fork/replay/edit logic; recents + pinned context + last-workspace; project detection + rules + personas; local skill discovery; todo markers + reminders; env block; plan-path confinement; static MCP catalog browsing; layered config defaults.

**Blockers:**
1. `sessionShare.ts` — 8 invoke wrappers (`createShareLink`, `revokeShareLink`, …) with zero matching Rust handlers. — VERIFIED: grep for `create_share_link|generate_gdpr_report|generate_hipaa_report` in src-tauri/src returns nothing. Anything calling them throws; hide/disable or implement.
2. `CheckpointStore.create/restore` (workspaceSession.ts:124,160) — positional `stash@{0}` race, pop errors ignored; remove or reimplement on checkpoint.ts primitives.
3. `mergeWorktreeBack` (fastWorktree.ts:298) + create/remove shell interpolation — sanitize, add conflict detection + confirm; never `branch -D` unmerged work silently.
4. `resetAgentWorkspaceState` (agentWorkspaceReset.ts:41) deletes all of `.openllm/` — scope + confirm + backup.

**Risks:** unwired `ChangeTransaction` (no real atomicity); `scanGitDiff` LOC inflation; marketplace/plugin supply chain (overwrite-by-default, unpinned fetches, trust wiring unverified); plaintext/volatile MCP OAuth tokens vs "secure storage" claims; `clearSnapshot` no-op in Tauri; `applySwapPolicy` fake summaries; quadratic diff stats; `resolveProjectRules` negative-budget wipe; config `load()` reachability + env coercion.

---

## E. Agent UI — ~50/100 (weakest area for free-local)

**Shippable:** chat + streaming + stop, session tabs/rename, model/mode pickers, read-only search, terminal view/run, explorer browse/open, plan/task/memory/rules/skills/MCP read surfaces, git status/commit (explicit-path staging + untracked confirm), error/loading/empty states in most panels, crash boundary around chat.

**Blockers:**
1. Auto-approve by default + immediate file writes: `approvalMode ?? 'auto'` (AgentChatPanel.tsx:815), `autoApproveCommands` (:3217–3218), trust high (:2254–2259), "written immediately, Accept/Reject post-hoc" (~5015), `autoAcceptEdits=true` default (:1322). Users get full tool access with no prompt. — VERIFIED. Fix: default `ask`, gate writes behind Accept.
2. Editor tab close discards unsaved work: `handleCloseTab` (CodingWindow.tsx:537–556) has no dirty check; save failure is `console.error`-only (:359–377); read failure blanks editor (:548). — VERIFIED.
3. Unconfirmed history destruction: `handleEditUserMessage` truncates session + DB (`.catch(()=>{})`), no confirm/undo.
4. Cmd+K whole-file overwrite without review (InlineEditModal.tsx:48–98, esp. :88–89 no-selection → replace entire file), no diff/confirm/undo.
5. Diff correctness suspect: rolling 2-row LCS + full-matrix backtrack (DiffViewer.tsx:~135–175) underpins hunk Accept — test/fix before trusting Review.

**Risks:** silent FS failures (FileExplorer console.error-only ×7); one-click MCP install / no-confirm delete + plaintext-secret fallback; one-click forget/delete (memory/persona/session); invisible config-save errors (`ConfigPanel` error hidden when tsconfig loaded); one-click session auto-approve + prefix allowlist; send blocked while approval pending with only a log; `Error`-prefix string-sniffing; cost badge on local models misleads.

---

## F. Local platform — 78/100 (strongest area)

**Shippable:** chat + history, model library + external dirs, HF search/download/pause/resume, hardware detect + optimization settings, crash/diagnostics logging, MCP + secrets vault + LSP as optionals, local usage stats.

**Blockers:**
1. `delete_conversation` orphans messages: FK enforcement only in a test (`db.rs:607`); runtime deletes leave orphan rows — privacy bug. — VERIFIED: `db.rs:107` plain delete, `PRAGMA foreign_keys` only at :607 (test).
2. `createConversation` retry can duplicate rows: `withRetry` (errorRecovery.ts) around create mints a fresh UUID per attempt server-side.

**Risks:** migration dual-truth (duplicate `010_*`, `023_*` on disk but unregistered in plugin list); `num_predict:16384` fixed regardless of hardware; API keys in plaintext localStorage; stale Ollama health badge; `get_db_path` fallback split-brain (`App.tsx:38`).

**Excluded as out-of-scope (correctly inert on free):** TeamAdmin ×9 (gated, `licenseTier:'free'` pinned), LicenseActivation stub, UpgradeModal, licenseGate matcher, in-app updater (`updater.ts` inert — no `updater` capability), team host/client. Note: `TeamCompliance.tsx:12` invokes three commands with no Rust handlers — broken even for paid; fix before ever exposing.

---

## Fix priority for free-local GTM

1. Default `ask` approvals + gate writes behind Accept; fix tab-close data loss.
2. Fix process-kill IPC params; bound git subcommands; explicit MCP per-tool permission; default-deny until permissions load.
3. Hide/disable session-share + compliance surfaces (no backend); fix `delete_conversation` orphaning + create retry duplication.
4. Cache/incrementalize `search_codebase` + bound git history; cap mention injection; fix eval pass criterion.
5. Subagent turn timeout; worktree-fallback surfacing; remove/reimplement `CheckpointStore`; confirm on Cmd+K apply, history truncation, MCP delete, memory forget.
