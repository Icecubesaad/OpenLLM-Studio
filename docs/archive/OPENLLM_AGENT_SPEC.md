> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# OPENLLM Coding Agent — Agent Specification

> Scope: This document describes ONLY the coding agent — its loop, modes, tools, capabilities, and safety model. It does not describe the surrounding application, business model, distribution, or infrastructure.
> Machine-readable companion: `OPENLLM_AGENT_SPEC.json`.
> Source of truth: `src/lib/coding/agents.ts`, `agentRunner.ts`, `toolExecutor.ts`, `tools.ts` (branch `opencode-parity`).

## 1. What it is
An autonomous, tool-calling coding agent. It edits a local workspace by driving an LLM in a loop: the model emits tool calls, a ToolExecutor runs them against the workspace, results are fed back, and the loop repeats until the model calls `attempt_completion`. Model inference is pluggable — local llama.cpp or any OpenAI-compatible provider via user-supplied keys.

- **Orchestrator:** `src/lib/coding/agentRunner.ts` — a tool-calling REPL.
- **Stateful:** yes (per-session).
- **Interaction:** human-in-the-loop chat. Auto-approve is the default approval mode. A user `Stop` halts generation AND rolls back the in-flight step's edits.

## 2. The loop
1. Model emits tool calls.
2. `ToolExecutor` executes them against the workspace.
3. Results are fed back to the model.
4. Repeat until the model calls `attempt_completion`.

- Default step cap: 50.
- Context managed by sliding-window compaction (`/compact`) that drops stale `[WORKING MEMORY]` blocks.
- Stuck-detection and a verify-fix loop prevent the agent from spinning.

## 3. Modes
- **build** — full agent, all tools, 50-step cap. Default.
- **plan** — read-only exploration; writes a plan to `.openllm/plans/` only, no source edits. 15-step cap.
- **general** — subagent for focused multi-step subtasks. 25-step cap. Spawned via the `task` tool. Cannot use `task`, `todowrite`, or `attempt_completion`.
- **explore** — fast read-only research subagent. 15-step cap. Same restrictions as `general`.
- **compaction** — hidden internal: summarizes conversation history to save context.
- **title** — hidden internal: generates a short session title from the first user message.

Subagent rules: subagents never receive `task`, `todowrite`, or `attempt_completion`. Subagents serialize within a session. A per-session model mutex prevents concurrent model calls.

## 4. Capabilities (implemented)
- **Code intelligence:** symbol lookup, callers/callees, implementations, blast-radius impact analysis, LSP.
- **Search:** regex grep, glob, hybrid text+vector codebase index (BM25 + embedding), git status/diff.
- **Planning:** hierarchical dependency-ordered plans with per-step verification functions; todo list.
- **Self-verification:** typecheck (`tsc --noEmit`), `cargo check`, `pytest`, `go build`, `node --check`, lint, `file_exists`, `contains`, custom commands — auto-inferred per file extension, retried on failure.
- **Checkpointing:** create/undo checkpoints + reversible change transactions.
- **Memory:** persistent workspace memory (`.openllm/memory.md`), store/recall/forget, project rules, custom skills + marketplace.
- **Multi-agent:** spawns subagents via `task`; per-session model mutex.
- **MCP:** connect external MCP servers, per-tool permissions, progressive discovery for servers exposing >30 tools.
- **Terminal:** run_command, start_process (background), read_process_output, kill_process, run_tests, list_processes.
- **Network:** webfetch, websearch, git_commit.

## 5. Tool surface (built-in)
- **Read-only:** read_file, list_directory, glob, grep, search_code, search_codebase, find_symbol, get_callers, get_callees, get_implementations, blast_radius, lsp, git_status, git_diff, read_process_output, list_processes, skill, attempt_completion, todowrite, memory_recall.
- **Workspace-write:** write_file, edit_file, apply_patch, batch_patch, create_directory, rename_path, memory_store, git_branch, create_checkpoint, undo_checkpoint.
- **Destructive:** delete_path, memory_forget.
- **Terminal:** run_command, run_tests, start_process, kill_process.
- **Network:** webfetch, websearch, git_commit, task (spawns subagent).
- **Dynamic:** any tools from connected MCP servers.

## 6. Safety model
- **Permissions:** per-tool allow/deny/ask map, trust levels, auto-approve default. Implemented.
- **Secret redaction:** run logs + crash reports are redacted. Implemented.
- **OS sandbox: NOT IMPLEMENTED.** `sandbox.ts` is a command-risk *policy*, not isolation. An approved `run_command` runs on the real host OS. Dangerous commands (`rm -rf /`, `format`, `mkfs`…) are blocked/classified, and network commands can require approval — but there is no container/seccomp/Docker boundary. Do not call this "sandboxed execution."
