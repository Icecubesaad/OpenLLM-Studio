# MCP Runtime Optimization — Phase 2 Research Note

**Date:** 2026-07-03  
**Scope:** Optimize MCP runtime in OpenLLM Studio (Tauri v2 + Rust backend + React/TypeScript frontend) and add trust gating for external tools.  
**Current state:** `src-tauri/src/mcp/` eagerly starts all configured servers, discovers tools once at startup, and injects every MCP tool into the agent system prompt. Transport timeouts are coarse and there is no permission gating.

> **Methodology note:** Synthesized from the local MCP implementation, the MCP 2025-03-26 specification, and current Rust/Tauri agent-client patterns known through mid-2026. No live `web_search`/`web_fetch` tool was available, so official spec details should be re-verified before implementation.

---

## 1. Progressive tool discovery / `search_mcp_tools` meta-tool

**Problem.** Injecting all discovered MCP tools into every turn bloats the system prompt and hurts accuracy when many tools are irrelevant.

**Pattern.** Expose a small built-in `search_mcp_tools` meta-tool. The LLM calls it with a natural-language task, and the backend returns a ranked subset of matching MCP tools. Only those tools are added to the current turn's tool list.

**Recommendation.**
- Add `search_mcp_tools` in `src/lib/coding/tools.ts` with parameters `query` and optional `server`.
- Implement ranking in `McpManager` using keyword + semantic similarity over cached tool metadata (name, description, input schema). A SQLite FTS5 table or `sqlite-vec` embedding cache is sufficient for desktop scale.
- Replace the full MCP tool list in `buildMcpToolsSystemMessage` with a short instruction: "Use `search_mcp_tools` to find external MCP capabilities."
- Allow users to pin specific tools so they always appear in the prompt.

---

## 2. Lazy/deferred MCP server startup

**Problem.** `McpManager::start_all` starts every configured server at app launch, blocking on the slowest one.

**Pattern.** Keep servers in a `Configured` state until the agent first needs a tool from that server, or until the user explicitly starts one in Settings.

**Recommendation.**
- Extend `McpServerInstance` with lifecycle states: `Configured`, `Starting`, `Running`, `Failed`.
- In `call_tool`, lazily start the target server if it is not yet `Running`. Use a per-server `tokio::sync::Mutex` or `OnceCell` to coalesce concurrent starts.
- Keep `mcp_start_server`/`mcp_start_all` for eager pre-warming in the Settings UI.
- Add a `lazy: bool` field to `McpServerConfig` (default `true`). Marketplace entries that are low-latency and trusted can opt into eager start.
- Add a background health monitor that reaps crashed/inactive servers and restarts them lazily on next use.

---

## 3. Tool list caching with TTL

**Problem.** `tools/list` is fetched once at startup and never refreshed. Runtime tool changes are missed, while refetching every turn is wasteful.

**Pattern.** Cache tool lists per server with a TTL and refresh asynchronously after expiry. Listen for MCP `notifications/tools/list_changed` to invalidate immediately.

**Recommendation.**
- Store a `CachedToolList { tools, fetched_at, ttl }` in `McpServerInstance`.
- Serve stale-while-revalidate: `list_all_tools` returns cached data and triggers a background refresh when TTL expires.
- Handle `notifications/tools/list_changed` in the stdio reader loop and SSE event stream to clear the cache.
- Persist discovered tool metadata in SQLite keyed by `server_name` so `search_mcp_tools` works even before a server is lazily started.
- Cache `mcpListTools()` results in the frontend (`src/lib/coding/tauri.ts`) for 30–60 seconds and expose a manual refresh for Settings.

---

## 4. Per-request timeouts and circuit breakers

**Problem.** Stdio transport has no per-request timeout; SSE uses a fixed 30-second client timeout. A hung server can block the agent turn.

**Pattern.** Apply phase-specific timeouts and wrap each server in a per-server circuit breaker.

**Recommendation.**
- Add phase-specific timeouts in `McpTransport`:
  - Process spawn: 10 s
  - `initialize` handshake: 10 s
  - `tools/list`: 15 s
  - `tools/call`: 60–120 s, configurable per server
  - SSE connection: 20 s
- Wrap each request in `tokio::time::timeout` and produce clear error messages.
- On timeout, send `$/cancelRequest` before shutting down the transport.
- Implement a circuit breaker in `McpServerInstance`: after 3 consecutive failures enter `Open` fail-fast state for 60 s; after 5 failures enter `HalfOpen` for a single probe; close on success.
- Surface timeout and circuit-open errors in the chat UI as retryable cards.

---

## 5. Trust/permission gating for mutating MCP tools

**Problem.** All installed MCP tools are exposed to the agent equally. Servers can mutate files, call paid APIs, or execute remote actions without explicit user consent.

**Pattern.** Classify tools by capability and gate mutating/network/filesystem actions behind per-workspace user approval.

**Recommendation.**
- Add `McpServerTrust` to `McpServerConfig` with flags: `auto_allow_read_only`, `require_approval_for_mutating`, `require_approval_for_network`, `require_approval_for_filesystem`.
- Port the `isLikelyMutating` heuristic from `src/lib/coding/tools.ts` to Rust and extend it to tag tools as `read-only`, `mutating`, `network`, or `filesystem`.
- Store per-workspace permission decisions in SQLite or `.openllm/permissions.json`.
- On first gated use, show a Tauri modal with server metadata, tool name, description, and requested arguments (redacting secrets). Offer "Allow once / Allow always for this workspace / Deny".
- In plan mode, hide mutating MCP tools entirely; the agent can only propose them for later approval.
- Add an audit log table recording server, tool, timestamp, argument hash, and result status.

---

## 6. Recommended implementation order

| Priority | Change | Primary files |
|---|---|---|
| P0 | Phase-specific timeouts + cancel requests | `transport.rs`, `manager.rs` |
| P0 | Lazy server startup | `manager.rs`, `commands.rs` |
| P1 | Tool-list cache + TTL + `list_changed` | `manager.rs`, `protocol.rs` |
| P1 | `search_mcp_tools` meta-tool | `tools.ts`, `manager.rs` |
| P1 | Trust classification + permission gate | `manager.rs`, frontend modals |
| P2 | Circuit breakers + health monitor | `manager.rs` |
| P2 | Persisted tool metadata cache | settings DB |

---

## 7. Open questions for Phase 3

- Should `search_mcp_tools` be a Rust command returning ranked results, or stay in TypeScript with a backend cache?
- Which timeout defaults should be user-configurable in Settings?
- Should MCP sampling/authorization (2025 spec) be supported for servers requesting LLM completions or OAuth tokens?
