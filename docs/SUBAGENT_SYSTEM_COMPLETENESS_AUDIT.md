# Subagent / Delegation System — Completeness Audit

Date: 2026-08-18
Scope: `src/lib/coding/{subagents,toolExecutor,agents,agentTeam,subagentPersonas,agentsConfig,fleetAgents,tools,agentRunner}.ts`, `src/components/AgentTab/SubagentsPanel.tsx`, `src-tauri/src/{local_runtime,optimization}.rs`.
Goal: determine whether each aspect of the subagent system is genuinely done vs. stubbed / dead / half-wired. All claims cite file:line against current code.

---

## 1. Delegation tools — DONE

All five delegation tools are defined, executed, and wired to the UI. No defined-but-unused delegation tool.

- Definitions in `CODING_TOOLS`: `task` (tools.ts:1017), `batch_task` (tools.ts:1053), `wait_tasks` (tools.ts:1074), `check_subagent` (tools.ts:1095), `list_subagents` (tools.ts:1111).
- Executors (handlers) in `ToolExecutor.executeTool`: `task` (toolExecutor.ts:1152), `batch_task` (toolExecutor.ts:1284), `wait_tasks` (toolExecutor.ts:1404), `check_subagent` (toolExecutor.ts:1461), `list_subagents` (toolExecutor.ts:1482).
- Included in the main loop's phase tool sets (agentRunner.ts:843-849) so the orchestrator can delegate.
- Roster injected into the `task` description at runtime (tools.ts:1245-1255; `buildTaskToolDescription` tools.ts:157-167).
- UI wiring: SubagentsPanel renders live activity (see area 5).

## 2. Roster & personas — DONE

- Team roles `AGENT_ROLES` (agentTeam.ts:74-233) and built-in `AGENT_DEFINITIONS` (agents.ts:37-267) are real.
- Custom `.openllm/agents/*.md` loader (agentsConfig.ts:128-155, 233-277).
- `buildDelegationRoster` (tools.ts:120-150) + `buildTaskToolDescription` (tools.ts:157-167) build the live roster from team roles + built-ins + custom agents, injected into the `task` tool description at runtime (tools.ts:1248-1253). The description cannot drift from the executor's validation.
- `subagentPersonas.ts` `BUILT_IN_PERSONAS`/`BUILT_IN_ROLES` are consumed via `agentBrain.resolveSubagent` (agentBrain.ts:488-500), which is called in the `task`/`batch_task` handlers (toolExecutor.ts:1201-1206, 1336, 1373).

## 3. Capacity & nesting — PARTIAL (nesting depth is effectively dead)

Capacity is enforced; nesting depth is NOT.

- Session cap: `getMaxSubagentsPerSession()` = 20 (agents.ts:298-304), `isSessionAtCapacity` (subagents.ts:159-161), `incrementSessionCount` (subagents.ts:151-156), enforced in `runSubagent` (subagents.ts:600-602) and pre-checked in the tools (toolExecutor.ts:1196, 1316). Real.
- Nesting depth: `MAX_SUBAGENT_DEPTH = 5` (agents.ts:292). The depth-aware tool filter exists (subagents.ts:1313-1315 removes `task`/`batch_task` at max depth) and `runBatchSubagents` has a depth guard (subagents.ts:1250-1257).
- **GAP — depth is never propagated.** The `task`/`batch_task` tool handlers always pass `depth: 0` to the child (toolExecutor.ts:1247, 1266, 1389), and `runBatchSubagents` is always called with `parentDepth = 0` (toolExecutor.ts:1389). The ToolExecutor carries no depth field. Therefore `childDepth = parentDepth + 1` is always 1 (subagents.ts:1248), the `childDepth > MAX_SUBAGENT_DEPTH` guard never fires, and the depth-aware tool filter at subagents.ts:1313 never triggers. Subagents can nest arbitrarily deep, bounded only by the 20/session cap — not by `MAX_SUBAGENT_DEPTH`. The depth machinery is effectively dead in the delegation path.

## 4. Concurrency — DONE with a real caveat

- Per-session model mutex (subagents.ts:33-92). Background/batch subagents get derived child session IDs so they do not serialize on the parent's mutex (toolExecutor.ts:1235, 1339; subagents.ts:1284). Same-session subagents serialize (intended).
- Local runtime supports concurrency: `parallel_slots` passed to llama-server `--parallel` (local_runtime.rs:1100-1102, 1279). Hardware auto-detect sets 3 slots for >=16GB, 2 for >=8GB, 1 otherwise (optimization.rs:38-43).
- **Caveat — user-saved settings disable it.** `spawn_params_from_settings` (used when the user has saved Optimization Settings) hardcodes `parallel_slots: 1` (optimization.rs:117). So concurrency only holds under hardware auto-detect with sufficient VRAM; a user with saved settings runs subagents serially at the server even though the JS layer allows parallel calls. Low-VRAM (<8GB) also defaults to 1.

## 5. Activity store & UI — DONE

- Live activity registry + pub/sub (subagents.ts:319-428), `upsertSubagentActivity` emitted on lifecycle transitions (subagents.ts:715, 761, 942, 1069, 1164), retention cap 200 (subagents.ts:331-344).
- `subscribeSubagentActivity` / `listSubagentActivities` (subagents.ts:385, 410) consumed by SubagentsPanel (SubagentsPanel.tsx:116-123), which renders live running/completed/failed state, per-tool-call status, files read, step budget, and result previews (SubagentsPanel.tsx:57-183).
- Panel mounted in AgentInspector.tsx:456 with the active session id.
- Session hygiene: `clearSubagentActivities` on session switch (AgentTab.tsx:1204-1211); command output bridged via `subscribeSubagentCommandActivity` (AgentTab.tsx:1227).

## 6. Resume — DONE with a caveat

- `resume_from` / `resumeTranscript` params (subagents.ts:495-499), transcript captured on every run and capped for storage (capTranscript, subagents.ts:548-563, MAX 200).
- `buildInitialMessages` seeds a run from a prior transcript, replacing the system prompt and dropping stale step-budget reminders (subagents.ts:1355-1398).
- Wired through the `task`/`batch_task` tools (`resume_from` passed at toolExecutor.ts:1248, 1267, 1354, 1386).
- **Caveat (documented in code):** assistant messages never carry `tool_calls` arrays in the live loop, so a resumed transcript replays tool results by `tool_call_id` without their declaring assistant call (subagents.ts:1181-1184). Functional, but the replayed transcript is not a faithful tool-call transcript.

## 7. Fleet — DEAD CODE

`fleetAgents.ts` defines a full fleet API (submit/get/list/cancel, schedule triggers, webhooks, config) but has **no consumers anywhere** — no import outside the file, and no corresponding Rust backend commands (`submit_fleet_task`, `get_fleet_task_status`, etc. are absent from `src-tauri/src/`). It is not exported from the coding index and never invoked. Entirely dead/unwired.

## 8. Cross-session isolation — DONE

- `emitToolEvent` chokepoint stamps the emitting session onto every tool event (agentRunner.ts:648-654) so a backgrounded run's commands are attributed to its own chat, not the one on screen.
- Subagent streaming uses a unique stream id `${mutexSessionId}__${activityId}` (subagents.ts:840), passed to the backend `coding_agent_chat` `streamId` (tauri.ts:227-230). The UI filters `agent-token` and tool-call deltas by `stream_id !== activeSessionId` (AgentChatPanel.tsx:2348, 2503, 3138), so subagent tokens/tool cards cannot leak into the parent chat.
- `parentSessionId` attribution groups batch members under the parent session for the panel while the mutex runs on derived child sessions (subagents.ts:701, 1284-1286).

## 9. Permissions for subagents — PARTIAL

- `SUBAGENT_RESTRICTED_TOOLS` (`task`, `batch_task`, `todowrite`) enforced (agents.ts:286; filtered at subagents.ts:1304; hard gate in runOne at subagents.ts:954-959). Real.
- Depth-aware tool filter exists but is non-functional (see area 3).
- **GAP — subagents do NOT inherit the parent's trust/permission mode.** `runSubagent` creates a fresh `ToolExecutor` (subagents.ts:693) and never calls `setPermissions` / `setTrustLevel` / `setPlanMode`. The parent executor gets these from the UI (AgentChatPanel.tsx:1204, 1975, 1985), but the subagent executor defaults to allow-all permissions and auto-approves anything flagged `needsApproval` (subagents.ts:965-971). A user who set a restricted trust level ("ask before every write", B2B `untrusted`) is bypassed by subagents, which run unrestricted. Only the per-agent `allowedTools`/custom-agent permission categories constrain them.

## 10. Verification within subagents — DONE (minor caveat)

- Subagents self-verify: `runVerificationGate` runs on `attempt_completion` when the subagent edited files (subagents.ts:1100-1123); on failure the error is injected and the subagent is allowed up to 2 extra steps to fix before completing.
- **Minor caveat:** the gate runs against `workspaceRoot` (the original path), not `effectiveWorkspaceRoot` (the worktree) for worktree-isolated engineer agents (subagents.ts:1103 vs. 607-621). A worktree-isolated subagent's edits are verified against the main workspace, not its own worktree.

---

## Verdict table

| # | Area | Verdict |
|---|------|---------|
| 1 | Delegation tools (task/batch_task/wait_tasks/check_subagent/list_subagents) | DONE |
| 2 | Roster & personas (AGENT_ROLES, AGENT_DEFINITIONS, custom, injected into task desc) | DONE |
| 3 | Capacity & nesting (cap + MAX_SUBAGENT_DEPTH) | PARTIAL — cap enforced; depth never propagated (always `depth:0`), so MAX_SUBAGENT_DEPTH is effectively dead |
| 4 | Concurrency (per-session mutex, derived sessions, parallel_slots) | DONE w/ caveat — `spawn_params_from_settings` hardcodes `parallel_slots:1`, disabling concurrency under saved user settings |
| 5 | Activity store & UI (SubagentsPanel live state) | DONE |
| 6 | Resume (resume_from, capped transcript) | DONE w/ caveat — transcript replays tool results without declaring assistant tool_calls |
| 7 | Fleet (fleetAgents.ts) | DEAD CODE — no consumers, no Rust backend |
| 8 | Cross-session isolation (sessionId stamping, stream_id filter, parentSessionId) | DONE |
| 9 | Permissions for subagents (SUBAGENT_RESTRICTED_TOOLS, depth filter, trust inheritance) | PARTIAL — restricted-tool set enforced, but subagents do NOT inherit trust/permission mode (fresh allow-all executor, auto-approve) |
| 10 | Verification within subagents (self-verify gate) | DONE w/ minor caveat — gate verifies main workspace, not worktree |

## Dead / stubbed / half-wired summary
- **Dead code:** `fleetAgents.ts` (entire module, no consumers, no backend).
- **Half-wired / effectively dead:** `MAX_SUBAGENT_DEPTH` nesting depth (always `depth:0` from the tool handlers); depth-aware tool filter (subagents.ts:1313) and `runBatchSubagents` depth guard (subagents.ts:1250) never fire.
- **Real gaps:** subagent trust/permission inheritance (area 9); parallel_slots disabled under saved settings (area 4).
- **Documented caveats:** resume transcript shape (area 6); worktree verification path (area 10).
