# Agent fixes: MCP config, path-guard, toolcard collapse, cloud streaming

## Context
User reported (with screenshots + logs):
1. Agent run fails: filesystem MCP server has placeholder path `/path/to/allowed/dir` in
   `C:\Users\saadq\.openllm\mcp.json` → MCP never starts → every read/list errors "outside workspace root".
2. Tool results mislabeled `OK` when they're errors in the agent log (agentRunner.ts:997).
3. Toolcards render expanded by default → looks bad. User wants them collapsed; click to open.
4. No token streaming when using cloud providers (openrouter/etc.) in the agentic tab — the whole
   reply appears at once.

Investigation findings (evidence):
- `src-tauri/src/coding_commands.rs:551-577` — `coding_agent_chat` ALREADY streams via
  `app_handle.emit("agent-token", {content, seq})` for openrouter/openai/claude/local.
  So the Rust side works; the frontend agent loop just doesn't subscribe.
- `src/lib/coding/tauri.ts:75` — `codingAgentChat` is a **blocking** `invoke`; frontend awaits
  the full `ChatCompletionResult` and `agentRunner.ts:605` does `emitStreaming(false, result.content)`.
- `src/components/CodingWindow/ToolCards.tsx:150` `UnifiedToolCard` -> `useState(!defaultCollapsed)`;
  `:285` `CommandRunCard` -> `useState(!defaultCollapsed && (isInProgress||isDone||isFailed))`.
- `src/components/CodingWindow/AgentChatPanel.tsx:2932,2950` pass
  `defaultCollapsed={index < activeMessages.length - 1}` → only the last message's cards expand,
  but the active run IS the last message, so its toolcards expand (the ugly state in the screenshot).
- `agentRunner.ts:997` error detection: `toolResult.startsWith('Error')` misses wrapped
  `[read_file: ERROR] ...` prefixes → mislabels as `OK`.

## Tasks

### Task 1 — Fix filesystem MCP allowed dir (config)
Edit `C:\Users\saadq\.openllm\mcp.json` filesystem server args:
  `["-y","@modelcontextprotocol/server-filesystem","/path/to/allowed/dir"]`
→ replace placeholder with the real workspace (and note the app should auto-inject
  workspaceRoot; tracked separately — for now set a sane default pointing at the user's
  Downloads/websites-openllm and document it). Also add a Rust-side safety: in
  `src-tauri/src/mcp/manager.rs` `start_single_inner`, if a filesystem server's args contain
  `/path/to/allowed/dir` (or any non-existent path), substitute `workspaceRoot`.
  - Locate where workspaceRoot is available in mcp::manager (pass via McpServerConfig or env).
  - Minimal: skip arg that equals the literal placeholder and append workspaceRoot.

### Task 2 — Path-guard accepts relative paths that don't exist yet
`src-tauri/src/coding_commands.rs:40-61` `validate_path_for_read`: `root.join(input)` then
`canonicalize()` fails when file is missing. For READ validation, fall back to a non-canonical
scope check (strip `..`, ensure resolved starts_with root) when canonicalize errors. This makes
`README.md` resolve correctly even before the file exists. Add a Rust test.

### Task 3 — Fix `OK`/`ERROR` mislabel in agent log
`src/lib/coding/agentRunner.ts:997-999`: change detection to prefix-tolerant regex
  `const failed = /^\s*(error|\[[^\]]*error)/i.test(toolResult);`
so `[read_file: ERROR] ...` is labeled `ERROR`. Mirror in line 1003 guard so agent recovery fires.

### Task 4 — Toolcards default collapsed
- `AgentChatPanel.tsx:2932,2950`: pass `defaultCollapsed={true}` (all tool cards start collapsed).
- `ToolCards.tsx:285` `CommandRunCard`: keep approval/run cards usable — only auto-expand when
  `isPendingApproval` (so the Run/Skip UI stays visible); otherwise start collapsed.
  Remove the auto-expand `useEffect` (289-292) or guard it on `isPendingApproval`.
- Verify existing ToolCards tests still pass (they assert expand/collapse on prop).

### Task 5 — Wire cloud/agent token streaming into the agent loop
The Rust `agent-token` event already exists. Add an injected event hook to `AgentRunner` so the
loop surfaces tokens live:
- `agentRunner.ts`: add optional `options.listenAgentToken?:
   (cb: (token: string) => void) => (() => void)` (no-op default for Node/tests).
  In `run()`, inside the attempt loop around `codingAgentChat` (574): register listener, accumulate
  `acc`, call `emitStreaming(true, acc)` per token; after resolve, `emitStreaming(false, result.content)`
  with the authoritative final content. Unregister in `finally`.
- `AgentChatPanel.tsx`: build a `listenAgentToken` that wraps Tauri `listen('agent-token', ...)`
  filtered by the active run (single active run; guard with a per-run seq/flag), and pass it into
  `new AgentRunner({ ..., listenAgentToken })`.
- Tests: agentRunner.test already injects a mock `codingAgentChat`; add a test proving that when
  `listenAgentToken` fires tokens, `onStreaming(true, acc)` is called incrementally.

## Verification
- `npx tsc --noEmit -p tsconfig.json` (changed TS files clean; pre-existing console.log JSX at
  AgentChatPanel.tsx:2889 unrelated).
- `npx vitest run src/components/CodingWindow src/lib/coding` (ToolCards + agentRunner suites).
- `npx vite build` EXIT 0.
- `cargo check` (src-tauri) for Tasks 1-2 + new test.

## Notes / risks
- Task 1 config edit is user-specific (Windows path). Keep it minimal and document the auto-inject
  idea as the proper fix.
- Task 5 must not break the existing non-streaming path (local models, tests). The no-op default
  preserves Node/test behavior.
- Do NOT touch the pre-existing debug `console.log` JSX at AgentChatPanel.tsx:2889.
