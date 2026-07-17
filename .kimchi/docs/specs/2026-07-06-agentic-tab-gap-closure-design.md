# Agentic Tab Gap Closure — Design Spec

> **Date:** 2026-07-06  
> **Goal:** Bring the Agentic Tab to Codex/Antigravity parity by closing gaps across DB/Sessions, Right Sidebar, Git Integration, Context/Skills/Memory, Agent Execution Engine, and UX Polish.

## Scope

This spec covers the entire Agentic Tab surface in the OpenLLM Studio desktop app (Tauri + React + TypeScript). It includes backend Rust changes for SQLite reliability, frontend React changes for the Agent Tab and its inspector sidebar, and e2e test coverage for the critical user flows.

## Architecture

The Agentic Tab is composed of:

- **AgentTab.tsx** — top-level container orchestrating workspace, sessions, inspector, composer, and agent execution.
- **AgentChatPanel.tsx** — chat surface that hosts AgentRunner and emits tool events.
- **AgentInspector.tsx** — right sidebar with environment, git, review, plan, sources, command, file, and diff views.
- **GitStatusCard.tsx** — git status mini-card rendered inside the inspector.
- **SessionSidebar.tsx** — left sidebar listing projects and their sessions.
- **AgentComposer.tsx** — chat input composer.
- **AgentRunner.ts** — headless agent loop (tool executor, prompt compaction, recovery).
- **coding_commands.rs / db.rs** — Tauri backend for sessions, projects, and SQLite.

## Key Design Decisions

1. **SQLite contention fix (Rust)** — Move `ensure_agent_tables()` to app startup and add `PRAGMA busy_timeout = 5000`. On the frontend, serialize session fetches with `for...of` to avoid piling concurrent writes onto the same connection.
2. **Session state merge** — When `loadProjectsAndSessions` resolves, merge DB results with local transient state so newly-created chats are not overwritten.
3. **Non-disruptive event routing** — Tool events that would normally auto-switch the inspector view will instead set a badge if the user is in `git`, `plan`, or `sources` view.
4. **Phase state machine** — AgentRunner tracks current phase (`explore`, `plan`, `build`, `verify`) and emits changes via `callbacks.onPhase(phase)`.
5. **Stateful planner** — "Build from Plan" parses plan markdown into steps and executes them sequentially, updating checkboxes in the plan file.
6. **Skills/Rules/Memory panels** — New inspector views that surface workspace skills, `AGENTS.md`/`CLAUDE.md`, and `.openllm/memory.md`.
7. **e2e verification** — Add Playwright (or existing e2e framework) tests covering session loading, inspector views, git diff, plan execution, and phase transitions.

## Open Questions Resolved

- Implementation scope: **Full plan, single branch/session.**
- Rust changes: **Make the proper Rust changes** (startup table creation + busy_timeout).
- Verification: **Add e2e tests and test the whole Agentic Tab** (override the original "no tests" note).

## Files Involved

- `src-tauri/src/coding_commands.rs`
- `src-tauri/src/main.rs`
- `src/components/AgentTab/AgentTab.tsx`
- `src/components/AgentTab/AgentInspector.tsx`
- `src/components/AgentTab/GitStatusCard.tsx`
- `src/components/AgentTab/SessionSidebar.tsx`
- `src/components/AgentTab/AgentComposer.tsx`
- `src/components/CodingWindow/AgentChatPanel.tsx`
- `src/lib/coding/agentRunner.ts`
- New: `src/components/AgentTab/SkillsPanel.tsx`
- New: `src/components/AgentTab/MemoryPanel.tsx`
- e2e tests (location TBD by implementation plan)
