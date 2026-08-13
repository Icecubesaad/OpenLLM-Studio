# Grok Build vs OPENLLM Studio — Gap Analysis
Date: 2026-07-28
Source: grok-build-main/ (~2,365 Rust files, ~80 crates) vs OPENLLM src/lib/coding/ (~50 TS files)

## SCALE COMPARISON

Grok Build: ~2,365 .rs files across ~80 crates. Full Rust monorepo. Production TUI (ratatui).
OPENLLM: ~50 TS files in src/lib/coding/ + ~40 Rust files in src-tauri/src/. Tauri desktop app.

Grok is a terminal-first coding agent (like Claude Code / Codex CLI).
OPENLLM is a GUI desktop app with an embedded coding agent.

---

## 1. AGENT CORE LOOP

GROK: Agent struct (agent.rs) is immutable after construction. Holds AgentDefinition,
PromptContext, rendered system prompt, Arc<ToolBridge>, ReminderPolicy, CompactionPolicy,
hosted tools (server-side), backend_search toggle. AgentBuilder assembles from definition +
session context. Config is 2,592 lines — AgentDefinition parsed from .grok/agents/*.md
markdown files with frontmatter. Supports PermissionMode, CompletionRequirement, PromptMode,
multiple tool flavors (grok_build, grok_build_concise, grok_build_hashline, codex, opencode).

OPENLLM: AgentRunner class (2,728 lines) — headless, callback-based, testable. Runs the
autonomous loop. Agent definitions in agents.ts + agentsConfig.ts.

GAP: MINIMAL. Both have solid agent loops. Grok's is more modular (builder pattern,
immutable agent, separate definition vs session). OPENLLM's is a monolithic class but
functional. Grok's multi-flavor tool system (concise, hashline, codex-compat, opencode-compat)
is more flexible. OPENLLM doesn't have agent definitions parsed from markdown files.

---

## 2. PROMPT SYSTEM

GROK: PromptContext (1,432 lines) — first-class, serializable, inspectable. Captures all
inputs to prompt rendering. Template system (880 lines) with XOR-obfuscated prompts
(decrypted at runtime, Zeroizing<String> wipes memory). Modules: agents_md, context,
ignore, skills, subagent_prompts, template, user_message, workspace_user. Supports
TemplateOverride, PromptMode, audience-aware rendering (compacted for subagents).
AGENTS.md formatted as <system-reminder> blocks for user-message injection.

OPENLLM: prompts.ts builds system prompt. contextPacker.ts (221 lines) does phase-aware
packing. agentConstants.ts has constants.

GAP: SIGNIFICANT.
- No serializable/inspectable PromptContext (debugging prompt issues is harder)
- No template override system
- No audience-aware rendering (subagent prompts aren't compacted differently)
- No AGENTS.md → system-reminder injection as user messages
- No prompt encryption/obfuscation (less relevant for local-first)
- No workspace_user module (workspace-specific user context)

---

## 3. TOOL SYSTEM

GROK TOOLS (from implementations/mod.rs):
  BashTool, ReadFileTool, SearchReplaceTool, GrepTool, ListDirTool,
  WebSearchTool, WebFetchTool, AskUserQuestionTool, EnterPlanModeTool,
  ExitPlanModeTool, TaskTool (subagent spawn), TaskOutputTool, KillTaskTool,
  WaitTasksTool, TodoWriteTool, MemoryGetImpl, MemorySearchImpl,
  SearchTool (unified), UseTool (meta-tool), Skills tools,
  LSP tools, EditorInfra tools,
  OpenCode compat: BashTool, EditTool, GlobTool, GrepTool, ReadTool, SkillTool, TodoWriteTool, WriteTool
  Codex compat tools
  cursor_rules_on_read (auto-injects .cursorrules on file read)

Plus: ToolBridge (owns ToolRegistry + ToolState + SessionContext), tool_taxonomy,
normalization, retry, persistence, notification system, reminders (lsp_diagnostics,
skill_discovery, task_completion), attribution (auth 401 tracking).

Tool Protocol (xai-tool-protocol): JSON-RPC envelope, capabilities negotiation,
connection management, handshake, hooks, IDs, methods, notification_wire,
output_wire, registration, session_event, turn_hook.

Tool Runtime (xai-tool-runtime): context extensions, dispatch, error conversion,
notification serde, render, search, streaming, tool trait (dyn-safe), blocking.

OPENLLM TOOLS (from tools.ts, 1,249 lines):
  read_file, write_file, search_replace, run_command, list_dir, grep_search,
  glob_search, web_search, web_fetch, ask_user, enter_plan_mode, exit_plan_mode,
  spawn_subagent, todo_write, memory_read, memory_write, search_memory,
  search_codebase, code_graph, git_status, git_diff, git_commit, git_branch,
  checkpoint_create, checkpoint_restore, mcp tools (progressive discovery >30 tools),
  search_mcp_tools (meta-tool)

ToolExecutor handles execution. toolCallParser handles parsing.

GAP: MODERATE.
- No tool_taxonomy (categorization for progressive disclosure)
- No tool normalization layer
- No tool retry with backoff
- No tool persistence (tool state across sessions)
- No tool notification system (async notifications from tools)
- No tool attribution (tracking which auth token caused 401s)
- No LSP tools (go-to-definition, diagnostics as tools)
- No editor_infra tools
- No cursor_rules_on_read (auto-inject rules when reading files)
- No codex/opencode compatibility tool flavors
- No JSON-RPC tool protocol (tools are direct function calls)
- No streaming tool output
- No tool search (semantic search over available tools)
- MCP progressive discovery EXISTS in OPENLLM (good)

---

## 4. COMPACTION

GROK: xai-grok-compaction (shared crate, transport-agnostic). THREE strategies:
  1. code_compaction — grok-build's whole-session full-replace (prompt/summary/failure/
     config, assemble, orchestration). DEFAULT_AUTO_COMPACT_THRESHOLD_PERCENT.
     Self-summarization prompt. Degenerate summary detection. HTTP error classification.
  2. intra_compaction — Grok chat's tail-keep, per-step pass. Trigger-based.
  3. inter_compaction — Grok chat's chunked, between-turn pass.
  Plus: history filtering, step-level prompts, token counting, sampler trait,
  selection (tool-pair-safe tail-keep), reminder formatting.
  Trait seams: CompactionItem, ItemTokenCounter, CompactionSampler, CompactionStreamProc,
  IntraCompactionObserver, InterCompactionObserver.

OPENLLM: compaction.ts (463 lines) — full-replace only, modeled on Grok Build.
  shouldCompact(), compactMessages(), fullReplaceCompact().
  Subagents.ts has cheap staged snipping (snip/microcompact).

GAP: SIGNIFICANT.
- Only 1 of 3 compaction strategies (missing intra + inter)
- No trait-based abstraction (hardcoded to one approach)
- No degenerate summary detection
- No tool-pair-safe selection (keeping tool call + result together)
- No compaction observer/metrics
- No history filtering/validation
- No user-query preservation during compaction

---

## 5. PERMISSIONS

GROK: xai-grok-workspace/permission/ — 14 files, deeply layered:
  - auto_mode: LLM-based permission classifier (system prompt, fast path, allowlists,
    heuristic + LLM classifiers, JSON schema output parsing)
  - bash_command_splitting: splits compound bash commands for per-command approval
  - claude_settings: reads Claude Code's settings for compat
  - exec_risk: risk scoring for commands
  - gate_preflight: pre-execution gate
  - hub_permission: remote permission via hub transport
  - manager: PermissionHandle, spawn_permission_manager
  - policy: CompiledPolicy
  - prompter: AcpPrompter, bash/MCP permission UI, scope selection
  - resolution: decision resolution
  - rules: permission rules
  - shell_access: ProtectedEditPermission, ProtectedEditReason
  - state: PermissionState, cleanup_stale_permission_state
  - types: AccessKind, ClientType, Decision, PermissionCommand, PermissionEvent

OPENLLM: permissions.ts (395 lines) — TrustLevel (low/medium/high), PermissionMode
(plan/workspace-write/untrusted/never-ask), granular filesystem rules (Codex-style),
Rust-side permissions.rs in src-tauri.

GAP: SIGNIFICANT.
- No LLM-based auto-mode classifier (Grok uses an LLM to decide if a command is safe)
- No bash command splitting (compound commands approved as one unit)
- No exec_risk scoring
- No gate_preflight
- No hub/remote permission transport
- No compiled policy engine
- No permission state persistence/cleanup
- No ProtectedEditPermission (protected file detection)
- No Claude settings compatibility

---

## 6. SANDBOX

GROK: xai-grok-sandbox (901 lines) — REAL OS-LEVEL sandboxing:
  - nono crate: Landlock (Linux) / Seatbelt (macOS) kernel enforcement
  - Profiles: Workspace, Devbox, Custom, Off
  - Network policy: per-subprocess network blocking via seccomp
  - Child network policy with website-level granularity
  - bwrap (bubblewrap) support
  - Hook write deny protection
  - SandboxLogger, SandboxMetrics, SandboxEvent
  - Applied once at process startup, covers tokio::fs + child processes

OPENLLM: sandbox.ts (187 lines) — command risk classification ONLY.
  Explicitly states: "This is NOT an OS sandbox." Classifies dangerous/network
  commands, may block or require approval, but approved commands run on real host.

GAP: CRITICAL. This is the biggest single gap.
- No OS-level sandboxing whatsoever
- No Landlock/Seatbelt/seccomp
- No network isolation for child processes
- No sandbox profiles
- No bwrap/container support
- OPENLLM honestly labels this — it's a policy layer, not a sandbox

---

## 7. MEMORY

GROK: xai-grok-memory — full semantic memory system:
  - Markdown-based storage (~/.grok/memory/ + workspace-scoped)
  - SQLite-vec for ANN (approximate nearest neighbor) search
  - Embedding provider (batch embed, 32-chunk batches)
  - Chunker (splits memory into embeddable chunks)
  - Dream (background processing/consolidation)
  - MMR (Maximal Marginal Relevance for diverse retrieval)
  - Query expansion
  - Search (semantic + keyword)
  - Watcher (file system monitoring for memory changes)
  - Archive, schema, text_utils

OPENLLM: memory.ts (176 lines) — simple markdown file (.openllm/memory.md).
  MemoryEntry {id, timestamp, content, tags}. Read/write/list. No search.

GAP: CRITICAL.
- No embeddings / vector search
- No semantic retrieval
- No chunking
- No background consolidation ("dream")
- No MMR diversity
- No query expansion
- No file watcher
- No workspace-scoped memory directories
- Memory is a flat markdown file with no intelligence

---

## 8. CODEBASE GRAPH / INDEXING

GROK: xai-codebase-graph — tree-sitter based, multi-language:
  - Go-to-definition, go-to-references
  - Languages: Go, JavaScript, Python, Rust, TypeScript
  - Incremental reindexing via FSNotify events
  - Parallel processing (rayon)
  - Memory-mapped I/O, zero-copy
  - Scope graph (edges, nodes, graph)
  - IndexManager with channel-based queries (no full-index clone)
  - Cache with lock file
  - Benchmarks

OPENLLM: codeGraph.ts (505 lines) — TypeScript compiler API, TS/JS ONLY.
  Symbols + relationships (contains, calls, imports, implements, extends).
  codebaseIndex.ts + hybridIndex.ts for indexing.

GAP: SIGNIFICANT.
- Only TS/JS (no Go, Python, Rust)
- No tree-sitter (uses TS compiler API — can't parse other languages)
- No incremental reindexing (rebuild on demand)
- No parallel processing
- No memory-mapped I/O
- No scope graph
- No channel-based query API
- No go-to-references (only definitions)

---

## 9. WORKSPACE / SESSION

GROK: xai-grok-workspace — massive (1,032-line session module alone):
  - Session: checkpoint (1,052 lines), checkpoint_store, file_state, git, jj (Jujutsu!),
    swap_policy, tool_config
  - FileSystem: local, mock, client, ext, acp, codebase_index, content, file_tree,
    fuzzy, git_status, jj_status, index, walk
  - Worktree: fast worktree integration
  - Hub: remote workspace server, auth, channel, IDs
  - Permission: (see section 5)
  - MCP: workspace-level MCP
  - Preview supervisor
  - Recovery
  - Telemetry
  - Trust (folder trust)
  - Upload (environment)
  - Foreign sessions: Claude Code, Codex session import
  - envrc support
  - RPC envelope
  - Workspace ops

OPENLLM: workspace.ts (49 lines) — just a recent-projects list in localStorage.

GAP: CRITICAL.
- No session management (checkpoint store, file state tracking, swap policy)
- No file system abstraction layer
- No Jujutsu (jj) support
- No remote workspace / hub
- No foreign session import (Claude Code, Codex)
- No folder trust
- No preview supervisor
- No workspace recovery
- No envrc support
- No RPC envelope
- Workspace is literally just a localStorage list

---

## 10. FAST WORKTREE

GROK: xai-fast-worktree — high-performance git worktree creation:
  - CoW (copy-on-write) file cloning with hash-based sharding
  - BTRFS snapshot support (O(1) cloning on Linux)
  - Overlay filesystem support
  - Parallel copy engine with workers
  - SQLite metadata tracking
  - Auto GC with configurable max age
  - Worktree sync API for pre-created pools
  - Discovery and rebuild
  - Dirty file replication, ignored file copying

OPENLLM: Nothing equivalent. checkpoint.ts (328 lines) does git stash-based checkpoints.

GAP: CRITICAL for multi-agent workflows.
- No worktree isolation for parallel agents
- No CoW cloning
- No worktree pooling
- No auto GC
- Checkpoints are git-stash based (fragile, single-branch)

---

## 11. HUNK TRACKER

GROK: xai-hunk-tracker — actor-based diff tracking:
  - Source attribution (Agent vs External changes)
  - Actor pattern with message-passing
  - Integration with sessions
  - LOC tracking
  - Diff computation

OPENLLM: Nothing equivalent. gitTools.ts has basic git operations.

GAP: SIGNIFICANT.
- No attribution of changes (agent vs user vs external)
- No hunk-level tracking
- No LOC accounting
- Can't show "what the agent changed" vs "what was already changed"

---

## 12. HOOKS

GROK: xai-grok-hooks — file-based discovery, command execution:
  - 4 events: session_start, pre_tool_use, post_tool_use, session_end
  - Command-backed hooks (child processes)
  - JSON config (compatible settings format)
  - pre_tool_use can deny/allow (blocking)
  - Fail-open by default
  - Trust management
  - HTTP hooks (runner/http.rs)
  - Env expansion
  - Matcher (pattern matching for tool names)

OPENLLM: hooks.ts (297 lines) — TS function hooks:
  - 4 events: PreToolUse, PostToolUse, PostToolBatch, Stop
  - In-process TS functions (not child processes)
  - PreToolUse can block
  - PostToolBatch fires after parallel tool calls

GAP: MODERATE.
- No file-based discovery (hooks are code-registered, not config files)
- No command-backed hooks (can't run external scripts)
- No HTTP hooks
- No trust management for hooks
- No env expansion
- No matcher/pattern system
- BUT: PostToolBatch is a nice addition Grok doesn't have

---

## 13. PLUGINS

GROK: xai-grok-agent/plugins — full plugin system:
  - manifest (plugin.json parsing)
  - discovery (filesystem scanning)
  - trust (project-plugin trust)
  - registry (in-memory active plugins)
  - marketplace
  - git_install (install from git repos)
  - hooks_adapter (plugins can register hooks)
  - install_registry
  - local_refresh
  - Plugins bundle: skills, agents, MCP configs, hooks

OPENLLM: Nothing equivalent. Skills exist but no plugin bundling.

GAP: SIGNIFICANT.
- No plugin system
- No plugin manifest
- No plugin marketplace
- No git-based plugin install
- No plugin trust management
- Skills/agents/MCP/hooks can't be bundled as a distributable unit

---

## 14. WORKFLOW ENGINE

GROK: xai-workflow — Rhai-scripted workflows:
  - Phases (up to 64), parallel execution (up to 1,024)
  - Agent budgets (default 128, max 1,024)
  - Journal (audit trail)
  - Validation (script validation before execution)
  - Meta extraction (workflow metadata)
  - Pause/resume (PauseKind, WorkflowOutcome)
  - Host request pattern

OPENLLM: planner.ts (460 lines) — simple plan steps with status tracking.
  No scripting, no parallel phases, no journal.

GAP: SIGNIFICANT.
- No scriptable workflows
- No parallel phase execution
- No workflow journal/audit
- No workflow validation
- No pause/resume
- No agent budget tracking per workflow

---

## 15. SUBAGENTS

GROK: xai-grok-subagent-resolution — pure resolution logic:
  - Config precedence: explicit > role > persona > parent
  - Persona instruction loading (inline + file)
  - Role prompt file loading
  - Resume identity validation
  - Capability mode intersection
  - Harness toolset context
  - Agent definition discovery/gating
  - Runtime config resolution

OPENLLM: subagents.ts (1,267 lines) — spawn, run, compact, verify.
  MAX_SUBAGENT_DEPTH, SUBAGENT_RESTRICTED_TOOLS, verification gate.

GAP: MODERATE.
- No persona system (personas with instructions files)
- No role-based prompt loading
- No resume identity validation
- No capability mode intersection
- No agent definition discovery/gating
- No harness toolset context
- BUT: OPENLLM's subagent loop is functional and has verification gate

---

## 16. MCP

GROK: xai-grok-mcp — production MCP:
  - ACP transport
  - Credentials management
  - Liveness checking
  - HTTP client
  - OAuth (full flow + config)
  - Server management
  - Wire protocol
  - SSE flood protection (test)

OPENLLM: mcpManager (TS) + smithery.ts + McpPage/McpServerCard/McpServerForm (UI).
  MCP marketplace, install, config UI.

GAP: MODERATE.
- No OAuth for MCP servers
- No liveness checking
- No ACP transport
- No SSE flood protection
- No credentials management
- BUT: OPENLLM has a nice MCP marketplace UI

---

## 17. CONFIG

GROK: xai-grok-config — enterprise config:
  - Campaigns, config_override, fs_atomic writes
  - Global hook sources
  - Loader with precedence
  - macOS managed preferences
  - Managed cache with claims
  - Managed text (format, source, transaction, validator)
  - Signed policy (cryptographic policy signing)
  - Shell detection
  - Validation
  - Version overrides

OPENLLM: agentsConfig.ts, skillsConfig.ts, opencode.json. Basic JSON config.

GAP: SIGNIFICANT.
- No signed policy
- No managed preferences (enterprise/B2B)
- No config precedence/override system
- No atomic file writes
- No version overrides
- No config validation framework

---

## 18. CRASH HANDLING / RESILIENCE

GROK: xai-crash-handler (format, handler, symbolicate, terminal).
  xai-circuit-breaker (full circuit breaker pattern with states, windows, retry policy).

OPENLLM: errorRecovery.ts exists. No crash handler, no circuit breaker.

GAP: MODERATE.
- No crash symbolication
- No circuit breaker for external calls
- No structured crash reporting

---

## 19. TUI / RENDERING

GROK: xai-grok-pager — full ratatui TUI:
  - agent_view (CTA, input, interactions, jump, links, media, modals, notices,
    panes, paste, plan, prompt, queue, render, rewind, selection, session,
    shell_completion, viewer, workflows_overlay)
  - acp_handler (background, follow_ups, interactions, mcp, permissions,
    prompt_origin, queue, routing, session_notification, settings,
    subagent_activity, workflow_ingest + 20 test files)
  - dispatch (auth, billing, CTA, dashboard, telemetry)
  - xai-grok-markdown (terminal markdown with LaTeX, mermaid, syntax highlighting,
    streaming, source maps)
  - xai-grok-mermaid (pure Rust mermaid → SVG)
  - xai-ratatui-inline, xai-ratatui-textarea

OPENLLM: React/TS GUI (CodingWindow, AgentChatPanel, DiffViewer, FileExplorer,
  TerminalPanel, ToolCards, etc.). Monaco editor.

GAP: N/A — different paradigms. OPENLLM's GUI is a strength for desktop users.
  Grok's TUI is better for SSH/remote/headless use.
  OPENLLM is missing: mermaid rendering, LaTeX rendering, streaming markdown.

---

## 20. TELEMETRY / OBSERVABILITY

GROK: xai-grok-telemetry, xai-mixpanel, xai-tracing (fastrace, grpc, http, tokio),
  xai-tracing-macros (#[timed], #[timestamp]).

OPENLLM: telemetry.rs in src-tauri. Basic.

GAP: SIGNIFICANT.
- No distributed tracing
- No structured telemetry pipeline
- No performance macros
- No analytics integration

---

## 21. VOICE

GROK: xai-grok-voice — audio capture, STT streaming, pipeline, language detection.

OPENLLM: Nothing.

GAP: Nice-to-have, not critical for coding agent.

---

## 22. AUTO-UPDATE

GROK: xai-grok-update — auto-update with version policy, artifact server, subprocess
  install, network checks, downgrade matrix, concurrent convergence.

OPENLLM: Tauri has built-in updater. Likely adequate.

GAP: MINIMAL (Tauri handles this).

---

## 23. FOREIGN SESSION IMPORT

GROK: xai-grok-workspace/foreign_sessions — imports sessions from:
  - Claude Code (projects, settings)
  - Codex (db, files)

OPENLLM: Nothing.

GAP: NICE-TO-HAVE for migration/switching costs.

---

## PRIORITY RANKING (what to build first)

TIER 1 — CRITICAL (blocks competitiveness):
  1. OS-level sandbox (Landlock/Seatbelt/seccomp) — #6
  2. Semantic memory (embeddings, vector search, chunking) — #7
  3. Workspace/session management (file state, checkpoints, recovery) — #9
  4. Fast worktree (CoW cloning for parallel agents) — #10

TIER 2 — SIGNIFICANT (differentiators):
  5. Multi-language codebase graph (tree-sitter) — #8
  6. LLM-based permission classifier (auto-mode) — #5
  7. Compaction strategies (intra + inter, not just full-replace) — #4
  8. Plugin system (bundle skills+agents+MCP+hooks) — #13
  9. Workflow engine (scriptable, parallel phases) — #14
  10. Hunk tracker (agent vs external attribution) — #11

TIER 3 — MODERATE (polish):
  11. PromptContext (serializable, inspectable) — #2
  12. Tool protocol (JSON-RPC, streaming, retry) — #3
  13. Hooks (file-based discovery, command/HTTP hooks) — #12
  14. Subagent personas/roles — #15
  15. MCP OAuth + liveness — #16
  16. Config system (signed policy, managed prefs) — #17
  17. Circuit breaker + crash handler — #18

TIER 4 — NICE-TO-HAVE:
  18. Foreign session import (Claude Code, Codex) — #23
  19. Voice input — #21
  20. Telemetry/tracing — #20
  21. Mermaid/LaTeX rendering — #19

---

## WHAT OPENLLM ALREADY DOES WELL

- GUI desktop experience (Tauri + React) — Grok is TUI-only
- MCP marketplace UI
- Model router with multi-provider fallback
- Stuck detection / doom-loop scoring
- Verification gate on subagent completion
- PostToolBatch hook (Grok doesn't have this)
- Fleet agents interface (B2B GPU pool concept)
- Context budget + context packer (phase-aware)
- Progressive MCP tool discovery (>30 tools → meta-tool)
- Team admin UI (audit, compliance, members, usage)
- License activation / subscription gating

---

# PART 2 — SUBAGENT ORCHESTRATION PARITY (2026-07-30)

Deep-dive on "does the agent truly know when to spawn subagents in parallel?"
comparing the delegation runtime of grok-build-main vs OPENLLM's src/lib/coding/.

## How Grok Build makes delegation structural (not just prose)

1. **Tool description is built from the real catalog at runtime.**
   `build_task_description()` in `xai-grok-agent/src/builder.rs` renders the
   `task` tool description from the *discovered* subagent catalog every run.
   The description and the executor's validation can never disagree.

2. **The parent orchestrator does not block.** The `task` tool defaults
   `run_in_background: true`; the model fires several background subagents in
   ONE response (parallel tool calls from the sampler), then collects them with
   a multi-id wait (`get_task_output(task_ids, timeout_ms)` with
   `wait_all`/`wait_any`). The parent keeps working while children run.

3. **Subagents parallelize their own tool calls.** `subagent_prompt.md` line 8:
   "Parallelize independent tool calls in a single response."

4. **Delegation is thin but consistent.** The main prompt keeps delegation
   guidance brief; the `task` tool schema + subagent prompts carry the real
   knowledge, so there is exactly one source of truth.

## Where OPENLLM was lacking (as of 2026-07-28)

### L1 — Three conflicting roster descriptions (FIXED)
The model was told three different teams:
- `agentConstants.ts` SYSTEM_PROMPT: `explore/explorer/plan/general/build`
- `tools.ts` static `task` description: `explorer/architect/engineer/verifier/build/plan/general`
- `agentTeam.ts`/`agents.ts` runtime: roles + built-ins + custom agents

The SYSTEM_PROMPT's "Your specialists" list was stale (missing `architect` and
`verifier` — the two most important delegation targets) and could drift from
the executor.

### L2 — The orchestrator cannot overlap work (REMAINS)
`task`/`batch_task` block the parent until every subagent returns. Grok's
background-by-default + multi-id wait lets the parent keep working. OPENLLM
has `runSubagentBackground`/`check_subagent` but the `task` tool only uses the
background path for agents flagged `background: true` in their definition, and
`batch_task` always blocks. There is no multi-subagent wait primitive.

### L3 — Subagent tool calls run serially (FIXED)
The subagent loop executed every tool call in a serial `for` loop. An explorer
that requested 6 reads paid 6 sequential round-trips.

### L4 — Phantom tool in the model's view (FIXED)
`agentRunner.ts` allowlists included `invoke_subagent`, which no tool executor
implements. A name the model sees but can never call undermines trust in the
whole delegation system.

### L5 — No delegation state carry-over (REMAINS)
Subagents cannot resume; every delegation starts a fresh conversation with a
context seed. Grok supports `resume_from` identity validation.

## Changes shipped 2026-07-30

| Fix | Change | Files |
|---|---|---|
| L1 (roster) | `buildDelegationRoster()` + `buildTaskToolDescription()` build the `task` description from the LIVE roster (team roles + built-in defs + custom `.openllm/agents/*.md`) every run; `AgentRunner` passes `executor.getCustomAgents()` into `getToolsForModel()` | `tools.ts`, `toolExecutor.ts`, `agentRunner.ts` |
| L1 (prompt) | SYSTEM_PROMPT now points at the live `task` description instead of a stale roster | `agentConstants.ts` |
| L3 (parallel reads) | `runSubagent` partitions tool calls into parallel-safe reads (run via `Promise.all`) and mutating/serial calls (run in order); results assembled in original call order so API pairing stays exact | `subagents.ts` |
| L4 (phantom) | `invoke_subagent` removed from the runner's tool allowlists | `agentRunner.ts` |

## Remaining work (deferred — touches orchestration core)

### Fix 2 — Background-by-default + multi-wait (SHIPPED 2026-08-06)
`task` and `batch_task` now run subagents in the BACKGROUND by default:
- The `task` tool gained a `background` param defaulting to true. In background
  mode it returns the subagentId immediately (dispatched via
  `runSubagentBackground` on a DERIVED child session so the child never
  serializes on the parent's model mutex), and the parent keeps working.
- `batch_task` gained the same `background` param; in background mode it returns
  every subagentId immediately and the parent continues.
- New `wait_tasks(task_ids, timeout_ms)` tool backs the collect phase with
  `waitForBackgroundSubagents()` — a poll-based multi-wait (mode 'all'/
  'any' ready) that blocks until every listed subagent is terminal or the
  deadline passes, then returns all results at once (Grok's
  `get_task_output(task_ids, timeout_ms)` with wait_all/wait_any).
- `background:false` preserves the old blocking semantics for both tools.
- Tool descriptions, SYSTEM_PROMPT delegation guidance, permission defaults,
  model-tier allowlists, runner tool sets, and the ToolCards UI were all
  updated so no layer still describes the old blocking model.

This closes L2. See the "Subagent Orchestration Parity" part of this doc for
how the model is told to use the new flow (dispatch → keep working →
wait_tasks).

### Fix 4 — `resume_from` for subagents (SHIPPED 2026-08-06)
`SubagentParams` now accepts `resumeFrom` (a prior background subagent ID) or
`resumeTranscript` (a raw transcript). When set, `runSubagent` seeds
`apiMessages` from the prior run's conversation (stale system prompt replaced,
history + compaction summaries preserved, new instructions appended as a
resume-marked user turn) instead of starting from scratch. Every run now
captures its final transcript on `SubagentResult.transcript`, and background
handles retain it — so the parent can dispatch a follow-up with
`resume_from="<subagentId>"` (wired through the `task` tool and per-task in
`batch_task`) and the subagent continues digging instead of re-exploring. This
closes L5 and matches Grok's `resume_from` identity/context continuation.

Fallback: if the referenced subagent has no recoverable transcript (never
completed, or cleaned up), the run starts fresh with an explicit note in the
user message.

### Nits worth a follow-up
- The static `CODING_TOOLS` `task` entry still carries a hardcoded roster as a
  fallback for `formatToolsForOllama` / `getToolDefinitionsForPrompt`; route
  those through `buildTaskToolDescription` too for full single-source-of-truth.
- Consider mirroring the `task`-tool dynamic description into the `batch_task`
  tool's `tasks` parameter description (it currently shows an inline example).

---

# PART 3 — PRODUCTION-READINESS AUDIT (2026-08-06)

Audit lens: "if I (the model) am deployed in this app calling tools and running
long tasks, am I fast, non-stalling, and is every right-sidebar surface live?"

## What was already solid (no change needed)
- **Tool execution parallelism**: read-only calls run concurrently; writes are
  path-scoped parallel (cap 6) with deterministic result ordering; pathless tools
  run serially after writes. No naive `Promise.all` on writes.
- **Realtime sidebar wiring**: runner → `onToolEvent`/`onPlanChange`/`onEditsUpdate`
  → AgentTab refresh keys (`gitRefreshKey`, `planRefreshKey`, `skillRefreshKey`,
  `mcpRefreshKey`, command badge) is complete for git, plan, todos, subagents,
  memory, skills, sessions, and command history. SubagentsPanel/MemoryPanel use
  direct pub/sub (`subscribeSubagentActivity`, `subscribeMemoryChange`).
- **Long-running processes**: `start_process` returns immediately; `monitor`
  streams; `run_command` blocks by design with progressive polling; `wait_tasks`
  waits on background subagents. Command output streams live via
  `command-output`/`command-status` listeners.
- **Progressive tool disclosure** (phase-filtered schemas), context delta packing,
  and Grok-style compaction already keep per-step cost low.

## CRITICAL BUG FOUND + FIXED — the post-edit verification gate stalled the loop

**The bug.** `agentRunner.ts` "async verification (4.7)" claimed to fire
verification in the background but actually `await`ed `runVerificationGate`
inline after every edit step. The gate runs `tsc --noEmit` / `cargo check` with
up to a **120s timeout per command** — so on real projects the agent froze for
potentially minutes after EVERY edit, then repeated the wait after the next
edit. This was the single biggest long-running-task killer.

**The fix (2026-08-06).**
- `agentRunner.ts`: the gate now fires without awaiting; a `.then` handler
  injects `[ASYNC VERIFY]` failures into `chatMessages` while the next model
  call is in flight (zero added latency). An in-flight guard prevents stacking
  concurrent tsc/cargo processes on edit-heavy runs. The `attempt_completion`
  hard gate still blocks as designed (model can't declare done while tsc fails).
- `verification.ts`: added `timeoutSecs` to `VerificationOptions` (async gate
  uses 20s; completion gate keeps the 120s default). Timed-out commands now
  report a non-zero exit instead of `exit_code ?? 0` masking an unfinished
  typecheck as PASS.
- Tests: slow-gate run completes in ms (proves non-blocking); failure is
  injected into the next model call's context.

## Secondary fix — git sidebar went stale on shell-level git

**The bug.** `handleToolEvent` only bumped `gitRefreshKey` for `edit`/`git`/`file`
events. Agents commonly run git through `run_command` (`git add -A && git
commit`), leaving the Git status card showing stale state until the next edit.

**The fix (2026-08-06).** `AgentTab.handleToolEvent` now bumps `gitRefreshKey`
when a command event's text matches a git command (leading `git ` or
`git add|commit|push|pull|checkout|branch|reset|revert|stash|merge|rebase|rm|mv`).

## Test-infra fixes (pre-existing, unblocked the AgentTab suite)
- `AgentTab.test.tsx` tauri mock was missing `globSearch`/`readWorkspaceFile`,
  which `toolExecutor → codebaseIndex` requires at module init — the entire
  suite failed to load. Added both.
- A stale session-rename assertion expected `renameAgentSession` to fire from
  the sessions-sync handler; renames persist via the sidebar's
  `handleRenameSession`, so the assertion was aligned to the current contract.

## Remaining (deferred, non-blocking)
- `workspaceHasProjectManifest` runs `existsSync` on 6 manifests every step;
  cheap, but could be cached per run.
- Model-turn timeout is 180s — fine as an upper bound for slow local models.
- Long-running `run_command` (30s+ progressive polling) is intentionally
  blocking; consider nudging the model to `start_process`/`monitor` for
  genuinely long work (prompt already documents this).
