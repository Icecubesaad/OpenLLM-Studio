# NEW SESSION PROMPT — OPENLLM Studio: MCP UI, Skills dialog, Streamdown sidebar

Copy everything below the line into a fresh Hermes/agent session.

═════════════════════════════════════════════════════════════════════════════

You are continuing work on **OPENLLM Studio** — an agentic AI coding IDE. Repo root:
`C:\Users\saadq\OneDrive\Documents\code\startups\OPENLLM` (Windows, git-bash/MSYS shell).
Branch in progress: `opencode-parity`.

## HARD CONSTRAINTS (read first)
- This is a Tauri 2 + React/TypeScript/Vite desktop app. Frontend TS, Rust backend in `src-tauri/`.
- **EXCLUDE `zcode/`** — it is a SEPARATE git worktree, not part of this project. Never grep/edit/audit it.
- Plan-before-execute convention: write an actionable bite-sized plan to `.hermes/plans/` before any non-trivial execution. (Do NOT execute during plan mode.)
- Verify with real tool output before claiming done: `npx vitest run <paths>`, `npx vite build`, `cargo check` (in `src-tauri`). Target: vitest 78/78 in `src/components/AgentTab`; `vite build` EXIT 0; `cargo check` EXIT 0.
- **DO NOT touch** the pre-existing debug `{console.log(...)}` JSX at `src/components/CodingWindow/AgentChatPanel.tsx:2889` — it's a known TS2322 blocker for `npm run build`. Leave it alone.
- All comms in English. No secrets in artifacts; redact keys as [REDACTED].
- `npm run build` is currently BLOCKED by that TS2322 at AgentChatPanel.tsx:2889 — use `vite build` / `tsc --noEmit -p tsconfig.json` (note: bare `npx tsc` outside the Vite project config throws pre-existing target/raw-import errors that are NOT real; ignore them) for verification.

## APPLICATION OVERVIEW
OPENLLM Studio is an agentic coding assistant (Codex/Antigravity-style in-tab agent). Core pieces:
- **Agent loop (frontend):** `src/lib/coding/agentRunner.ts` — `AgentRunner.run()` drives the multi-step loop. Each step calls `codingAgentChat(...)` (a Tauri `invoke`, BLOCKING) at line ~596, then `emitStreaming(false, result.content)` with the whole blob. It also calls pre-loop gathers: `resolveMentions`, `detectProjectContext`, `loadMemory`, `resolveProjectRules`, `discoverSkills`, `getOrBuildCodebaseIndex`, `captureEnvironment`, `buildMcpToolsSystemMessage` — ALL serial (causes the 2–3s "Thinking" delay the user reported earlier).
- **Backend model command:** `src-tauri/src/coding_commands.rs` `coding_agent_chat` (line ~505) and `src-tauri/src/commands.rs` `send_chat_message`. Cloud providers (openrouter/openai/claude) stream via `app_handle.emit("agent-token", {content, seq})` — the Rust side ALREADY streams; the agent loop just never subscribed (see "fixed work" below). Local models stream via `stream_chat_completion` → `chat-token` events (plain chat UI consumes those; agent uses `agent-token`).
- **MCP:** `src-tauri/src/mcp/` (config `McpServerConfig` in `config.rs`, manager starts stdio servers). Config file on disk: `C:\Users\saadq\.openllm\mcp.json`. Frontend MCP wrappers in `src/lib/coding/tauri.ts` (`mcp_get_config` etc.).
- **Skills:** global skills dir ~ `~/AppData/Local/hermes/skills/` (or project `.hermes/skills/`). Loader likely `src/lib/coding/skills.ts`. The app has a `SessionSidebar` (left) with a "Skills & Tools" row (`src/components/AgentTab/SessionSidebar.tsx:184`, `onOpenPlugins`) that opens the right panel.
- **Right sidebar / Inspector:** `src/components/AgentTab/AgentTab.tsx` owns `rightPanelOpen` (line 76) and renders the right panel (line 932). `src/components/AgentTab/AgentInspector.tsx` is the tabbed inspector (Database/Chat/Environment/etc.). `src/components/CodingWindow/AgentChatPanel.tsx` is the CodingWindow's agent chat + right-side interaction map (see its header comment at line 117, plan §3).

## WHAT WAS FIXED THIS SESSION (code already edited — verify, don't re-do)
1. **Bug: filesystem MCP had placeholder path.** `C:\Users\saadq\.openllm\mcp.json` filesystem server `args` still contains `"/path/to/allowed/dir"` (line 33) → MCP server refuses to start (`None of the specified directories are accessible`), breaking ALL agent file reads. **NOT yet fixed in code/config.** Action: replace with the real workspace root and/or add a Rust safeguard in `src-tauri/src/mcp/manager.rs` `start_single_inner` to substitute `workspaceRoot` when an arg equals `/path/to/allowed/dir` or a non-existent path.
2. **Bug: relative read paths wrongly rejected.** `src-tauri/src/coding_commands.rs` `validate_path` (line ~26) used `canonicalize()` which fails when the file doesn't exist, mapping to "outside workspace root". **FIXED:** now falls back to a string-prefix scope check when canonicalize errors (lines ~48–61). Needs `cargo check` + a Rust unit test.
3. **Bug: tool results mislabeled `OK` when errored.** `src/lib/coding/agentRunner.ts` ~line 997 detection was `toolResult.startsWith('Error')`, missing `[read_file: ERROR] ...` wrapped prefixes. **FIXED:** now `/^\s*(error|\[[^\]]*error)/i.test(toolResult)` and reused for the recovery guard.
4. **Toolcards default collapsed.** `src/components/CodingWindow/AgentChatPanel.tsx` both render sites (lines 2932, 2950) now `defaultCollapsed={true}`. `ToolCards.tsx` `CommandRunCard` (line ~285) now only auto-expands on `isPending` (so Run/Skip approval stays visible), otherwise respects `defaultCollapsed`.
5. **Cloud/agent token streaming (infra ready, wiring partial).** `src/lib/coding/agentRunner.ts` added `options.listenAgentToken?` (lines 235, 241) and the loop now subscribes around `codingAgentChat`, accumulates tokens, and calls `emitStreaming(true, streamed)` per token (lines 584–607), falling back to streamed text if final content is empty. **NOT yet wired:** `AgentChatPanel.tsx` `new AgentRunner({...})` at line 2009 does NOT pass `listenAgentToken`. NOTE: `AgentChatPanel.tsx:1562` ALREADY has a `listen('agent-token', ...)` handler — investigate what it does BEFORE adding a second listener (avoid duplicate/unfiltered streaming). Likely need to reuse/extend that handler to feed `emitStreaming`.

**Verification NOT yet run** for tasks 2–5. The earlier session's edits are untested; run vitest/vite/cargo before building on them. The DB-consolidation plan (Tasks 1–8) completed earlier is fully verified (78/78 vitest, vite EXIT 0, cargo EXIT 0) — unrelated to this request.

## NEW REQUEST (the actual task for this session)
1. **Better MCP interface.** The current MCP UI is insufficient. Build a proper in-app interface for managing MCP servers (view enabled servers, add/remove/configure, see status/health). Reuse the existing `mcp.json` config + `src-tauri/src/mcp/` backend; surface it in the right sidebar / a dedicated panel. Must fix the broken filesystem allowed-dir (above) as part of this.
2. **Skills browse & add dialog.** There is currently NO dialog to browse and add skills. Requirement: a dialog/panel that shows the user's **globally configured skills** (global skills dir), and from that sidebar the user can **add the specific skills they need into the current project** (copy/link into project `.hermes/skills/`). Wire a button (e.g., the existing `SessionSidebar` "Skills & Tools" row at `AgentTab/SessionSidebar.tsx:184` `onOpenPlugins`) to open this. Should list global skills with name/description and an "add to project" action per skill.
3. **Vercel `streamdown` in the right sidebar.** Add **`@vercel/streamdown`** (React component used widely to render streaming Markdown) to the right sidebar to render Markdown content (skill docs, agent notes, plan files, etc.). Confirm the package name `streamdown` by `npm view streamdown` / `npm view @vercel/streamdown` before installing — the user said "I think that's what it's called." Install into the frontend (Vite/React). Render at least one real streamed/Markdown source in the right panel (e.g., the active plan, a skill's README, or the agent's latest thinking) using `<Streamdown>`.

## SUGGESTED PLAN STRUCTURE (write to `.hermes/plans/`)
A. Read & map: MCP UI current location, skills loader (`skills.ts`), `SessionSidebar`/`AgentTab` right panel, existing `streamdown` usage (none). Confirm package name.
B. Fix filesystem MCP allowed-dir (config edit + Rust safeguard in `mcp/manager.rs`).
C. Build MCP management UI (list/add/remove/configure, status) in right sidebar.
D. Build Skills browse/add dialog: global skills list → "add to project" (copy into `.hermes/skills/`). Wire `onOpenPlugins`.
E. Integrate `@vercel/streamdown` into right sidebar; render a real Markdown source.
F. Finish wiring agent-token streaming into `AgentChatPanel` (reuse the existing `listen('agent-token')` at 1562 — do not duplicate). Run vitest + vite build + cargo check.

## DEFINITELY VERIFY BEFORE CLAIMING DONE
- `npx vitest run src/components/AgentTab src/components/CodingWindow src/lib/coding`
- `npx vite build` (EXIT 0)
- `cargo check` in `src-tauri` (EXIT 0)
- Manually confirm: MCP servers list shows real status; skills dialog lists global skills and "add" copies into project; right sidebar renders Markdown via streamdown; a cloud (openrouter) run now streams tokens live.

## OPEN QUESTIONS TO RESOLVE EARLY
- Confirm exact package: `npm view @vercel/streamdown version` and `npm view streamdown version`; pick the real one.
- Where should the new MCP UI and Skills dialog live? Right sidebar panel + modal dialog is the likely fit (match `SessionSidebar`/`AgentInspector` styling — dark theme).
- The existing `AgentChatPanel.tsx:1562` `agent-token` listener: read it fully; decide whether to extend it to drive `emitStreaming` or to wire `listenAgentToken` from the runner instead (avoid two listeners causing double rendering).
═════════════════════════════════════════════════════════════════════════════
