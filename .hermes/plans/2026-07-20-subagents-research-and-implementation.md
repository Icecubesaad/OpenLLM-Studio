# Subagents Implementation Plan

## Research Summary (July 2026)

### Sources studied
1. **Claude Code** (v2.1.200+ — code.claude.com/docs/en/sub-agents.md) — the gold standard
   - Built-in subagents: Explore (read-only), Plan (read-only), General-purpose (all tools)
   - Custom subagents via `.claude/agents/*.md` with YAML frontmatter
   - Frontmatter fields: name, description, tools, disallowedTools, model, permissionMode, maxTurns, skills, mcpServers, hooks, memory, background, effort, isolation (worktree), color, initialPrompt
   - Nested subagents: max depth = 5, session cap = 200 (configurable via env var)
   - Background subagents: run detached, poll via check_subagent
   - Agent teams: multiple sessions with shared task list + inter-agent messaging (experimental)
   - Dynamic workflows: script-driven multi-subagent orchestration with cross-checking

2. **Codex CLI** (openai/codex — Rust source) — thread-based delegation
   - `codex_delegate.rs`: `run_codex_thread_interactive()` spawns sub-Codex threads
   - `SubAgentSource::ThreadSpawn { parent_thread_id, depth, agent_path, agent_nickname, agent_role }`
   - `agent_communication.rs`: inter-agent messaging with kinds: Spawn, Message, Followup, Result
   - `thread_manager.rs`: `spawn_subagent()` forks persisted history, tracks agent graph via `agent_graph_store`
   - `ForkSnapshot`: TruncateBeforeNthUserMessage or Interrupted — history forking strategies
   - `MultiAgentVersion`: V1 protocol for agent graph compatibility

3. **Hermes Agent** (NousResearch/hermes-agent) — delegate_task tool
   - Single + batch modes (up to 3 parallel via `max_concurrent_children`)
   - Background mode: returns handle, result re-enters conversation as new turn
   - Roles: leaf (no re-delegate) vs orchestrator (can spawn workers, bounded by `max_spawn_depth`)
   - Not durable: process-local, lost if parent exits
   - Per-session mutex: subagents in different sessions run in parallel

4. **OpenHands** (OpenHands/OpenHands) — CodeActAgent
   - Single agent that can converse + execute code/bash
   - No native subagent spawning in the base CodeActAgent

5. **OPENLLM Studio** (our codebase) — existing subagent system (UPGRADED)

### What was already in OPENLLM (pre-implementation)
- `subagents.ts`: `runSubagent()` with per-session mutex, loop detection, compaction, context seed
- `agents.ts`: 4 built-in agents (build, plan, general, explore) + compaction/title (hidden)
- `agentsConfig.ts`: custom agents from `.openllm/agents/*.md` (YAML frontmatter)
- `toolExecutor.ts`: `task` tool handler (synchronous, no parallelism)
- `tools.ts`: `task` tool definition (agent, description, model)
- Per-session mutex so subagents in different sessions run in parallel

### What OPENLLM is MISSING (gaps vs. Claude Code/Hermes)
1. **No parallel subagent execution** — `task` tool runs synchronously; multiple `task` calls in one step don't fan out
2. **No background subagents** — subagent blocks the parent until done; no way to dispatch and continue
3. **No nested subagents** — subagents can't spawn their own subagents (depth=1 only)
4. **No subagent depth/limit tracking** — no session-level cap on spawned agents
5. **No `batch_task` tool** — can't dispatch N subagents in one tool call
6. **No foreground/background modes** — no `background: true` field on agent definitions
7. **No `isolation: worktree`** — no git worktree isolation for parallel agents editing the same repo
8. **No subagent streaming to UI** — `onToken` callback exists but isn't wired to show subagent work in the chat panel
9. **No `maxTurns` frontmatter field** — only `maxSteps` (same thing, but naming differs from Claude Code convention)
10. **No `disallowedTools` field** — only `allowedTools` (can't inherit-then-remove)
11. **No subagent status panel** — no UI showing running/finished subagents

---

## Implementation Plan (7 phases)

### Phase 1: Parallel batch_task tool
**Files:** `tools.ts`, `toolExecutor.ts`, `subagents.ts`

Add a `batch_task` tool that dispatches N subagents in parallel via `Promise.all`:
- Schema: `{ tasks: [{ agent, description, model? }] }`
- Each subagent gets its own `sessionId` (derived: `${parentId}-sub-${i}`) so they don't serialize on the parent's mutex
- Results aggregated into a single tool result string
- Cap at `MAX_PARALLEL_SUBAGENTS = 3` (matches Hermes default)

**Verification:** unit test in `subagents.test.ts` — mock `codingAgentChat`, dispatch 3 subagents, assert all run concurrently (timestamps overlap), results aggregated.

### Phase 2: Background subagents
**Files:** `subagents.ts`, `toolExecutor.ts`, `agentRunner.ts`

Add `background: true` to `SubagentParams`:
- When `background: true`, `runSubagent` returns immediately with a `{ subagentId, status: 'running' }` handle
- The subagent continues running in the background (detached Promise)
- Parent agent gets the handle as the tool result and can continue working
- Add a `check_subagent` tool: `{ subagentId }` → returns result if done, `{ status: 'running' }` if not
- Add a `list_subagents` tool: returns all running/completed subagents for this session

**Verification:** unit test — dispatch background subagent, assert parent gets handle immediately, poll `check_subagent` returns running, then done.

### Phase 3: Nested subagents (depth tracking)
**Files:** `subagents.ts`, `agents.ts`, `toolExecutor.ts`

- Add `MAX_SUBAGENT_DEPTH = 5` constant (matches Claude Code)
- Track depth in `SubagentParams` (parent passes `depth + 1`)
- Subagents at `depth >= MAX_SUBAGENT_DEPTH` don't get the `task`/`batch_task` tools
- Add `SUBAGENT_RESTRICTED_TOOLS` already exists — extend to include `batch_task` when at max depth
- Track `sessionSubagentCount` in a module-level Map; enforce `MAX_SUBAGENTS_PER_SESSION = 50`

**Verification:** unit test — spawn subagent at depth 5, assert `task` tool not in its tool definitions.

### Phase 4: Enhanced agent definitions (Claude Code parity)
**Files:** `agents.ts`, `agentsConfig.ts`

Add fields to `AgentDefinition`:
- `disallowedTools?: string[]` — remove from inherited set
- `background?: boolean` — always run as background
- `effort?: string` — reasoning effort (passed to model if supported)
- `color?: string` — display color for UI
- `isolation?: 'worktree' | undefined` — future worktree support

Update `agentsConfig.ts` to parse these from `.openllm/agents/*.md` frontmatter.

Rename `maxSteps` → `maxTurns` internally (keep `maxSteps` as alias for backward compat).

**Verification:** unit test — parse an agent .md file with `disallowedTools`, assert tools removed from set.

### Phase 5: Subagent streaming + UI status
**Files:** `subagents.ts`, `agentRunner.ts`, `ToolCards.tsx`, `AgentChatPanel.tsx`

- Wire `onToken` callback from `runSubagent` to emit a Tauri event `subagent-token` with `{ subagentId, agentName, token, step }`
- In `AgentChatPanel.tsx`, listen for `subagent-token` events and show a collapsible "Subagent: {name}" card with live streaming text
- Add a `subagents` state array to track running/completed subagents for this session
- Show subagent status (running/done/steps used) in a sub-section of the tool card for the `task`/`batch_task` call

**Verification:** tsc + build pass; visual smoke test — dispatch a subagent, see the streaming card appear.

### Phase 6: Improved context inheritance
**Files:** `subagents.ts`, `toolExecutor.ts`

- Expand `contextSeed` beyond file reads: include recent tool results (last 3), current plan state, and pending edits
- Add `parentContext` param to `SubagentParams`: a structured object `{ filesRead, recentSearches, planState, pendingEdits }`
- Build a rich context seed in the `task` tool handler from the parent's state
- Subagent system prompt gets `## Parent Context` section with structured info

**Verification:** unit test — pass parentContext, assert it appears in the system prompt sent to the model.

### Phase 7: Tests + verification
**Files:** `subagents.test.ts` (new tests), `agents.test.ts`, `agentsConfig.test.ts`

- Test parallel batch_task: 3 subagents run concurrently
- Test background subagent: returns handle, pollable
- Test depth limiting: depth 5 subagent has no task tool
- Test disallowedTools: tools removed from set
- Test maxTurns alias: maxSteps still works
- Test context seed: parentContext appears in system prompt
- Run `npx vitest run --no-file-parallelism src/lib/coding/subagents.test.ts`
- Run `npm run build` (tsc + vite)

---

## Architecture (after implementation)

```
User sends message
  ↓
AgentRunner.run() — main loop (80 steps max)
  ↓
Model calls task tool
  ↓
ToolExecutor.executeToolWithLimits('task', { agent, description })
  ↓
runSubagent({ agentName, description, workspaceRoot, sessionId, depth: 0 })
  ├── Creates isolated ToolExecutor (restricted tools)
  ├── Builds messages: systemPrompt + contextSeed + description
  ├── Runs own loop (maxTurns steps, with compaction + loop detection)
  ├── Streams tokens via onToken callback → Tauri event → UI
  └── Returns { result, stepsUsed, completed, filesRead }
  ↓
Tool result returned to parent agent
  ↓
Parent continues (can call task again, or batch_task for parallel)

Background mode:
  runSubagent({ background: true }) → returns { subagentId } immediately
  Parent calls check_subagent(subagentId) later
  Or list_subagents() to see all

Nested:
  Subagent at depth 1 can call task → depth 2 subagent
  Depth 5 subagent has no task/batch_task tools
```
