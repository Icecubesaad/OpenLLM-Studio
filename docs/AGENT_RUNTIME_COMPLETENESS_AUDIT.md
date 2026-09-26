# Agent Runtime Completeness Audit

Date: 2026-08-18
Scope: `src/lib/coding/*` (TS agent runtime) + `src-tauri/src/*` (Rust backend). Production app, ~500 live users.
Method: read the actual files, cross-checked definitions vs. execution vs. call sites. Every claim cites `file:line`.

Verdict scale: **DONE** / **PARTIAL** (specific gap) / **NOT DONE** / **DEAD CODE**.

---

## Summary table

| # | Area | Verdict | Key gap |
|---|------|---------|---------|
| 1 | Tool surface | DONE | — |
| 2 | Permissions & safety | DONE (with dead code + Windows sandbox no-op) | P-2 modes/fs-rules dead; OS sandbox no-op on Windows |
| 3 | Verification | DONE (with dead code) | `verificationOrchestrator` + `verifyFixLoop` effectively dead |
| 4 | Context mgmt / long-horizon | DONE | — |
| 5 | Session persistence & resume | PARTIAL | Transcript persistence done; **mid-run resume NOT DONE** (snapshot write-only) |
| 6 | Checkpoint / rewind | DONE | Requires git workspace in Tauri |
| 7 | Memory | PARTIAL (split-brain) | Two disconnected memory systems |
| 8 | Plans / todos | DONE (with dead code) | `planner.executePlan`/hierarchical dead |
| 9 | Inference & streaming | DONE | — |
| 10 | Error recovery | DONE | — |

---

## 1. Tool surface — DONE

- 46 tools defined in `src/lib/coding/tools.ts` (`CODING_TOOLS` + `PROCESS_TOOLS` + `MEMORY_TOOLS`; assembled at `tools.ts:1120-1122`).
- Cross-check: **every defined tool has an execution case** in `src/lib/coding/toolExecutor.ts` (dispatch `switch` at `toolExecutor.ts:827-1627`). No defined-but-unexecuted tool found.
- `create_directory` is defined (`tools.ts:613`) and executed (`toolExecutor.ts:964`) but **hidden from every model** via `HIDDEN_TOOLS` in `getToolsForModel` (`tools.ts:1244`), `getPlanModeTools` (`tools.ts:1230`), `formatToolsForOllama` (`tools.ts:1140`), and `buildToolsSystemMessage` (`tools.ts:1302`). This is intentional (write_file creates parent dirs) — not dead, just hidden.
- Per-model capability allowlist is real: `getToolAllowlist` (`modelTiers.ts:203-302`) + `filterToolsByModel` (`modelTiers.ts:308-315`). A prior bug where `batch_task`/`check_subagent`/`list_subagents` were missing from every tier is documented and fixed (`modelTiers.ts:252-258`).
- MCP tools: progressive discovery (`MCP_PROGRESSIVE_DISCOVERY_THRESHOLD = 30`, `tools.ts:7`), `search_mcp_tools` meta-tool (`tools.ts:833`, executed `toolExecutor.ts:1619`), mutating MCP tools filtered out (`tools.ts:1262, 1276-1281`).
- No half-wired tools found.

## 2. Permissions & safety — DONE (with dead code + Windows sandbox no-op)

Active permission model (complete):
- Trust tiers `low/medium/high` → `getPermissionsForTrustLevel` (`permissions.ts:145-268`); `loadPermissions`/`savePermission` persisted via Rust `load_permissions`/`save_permission` (`permissions.ts:270-310`, `coding_commands.rs:2554-2561`).
- `DEFAULT_PERMISSIONS` fallback map (`permissions.ts:31-88`); `checkPermission` (`permissions.ts:312-317`).
- Enforcement in `toolExecutor.executeToolWithLimits` (`toolExecutor.ts:1654-1734`): deny / ask / allow; plan-mode plan-write bypass (`1658-1672`); auto-mode classifier fast-path (`1696-1705`); sandbox evaluate for terminal tools (`1709-1714`); `autoReviewEscalation` second gate (`1718-1727`).
- Auto-approve classifier: heuristic + LLM + fast-path allowlist/deny in `permissionClassifier.ts` (`autoModeFastPath:297`, `HeuristicPermissionClassifier:106`, `LlmPermissionClassifier:219`).
- Rust-side command boundary is real and cross-platform: `reject_dangerous` (`terminal.rs:174-183`) called in `terminal_run_command` (`terminal.rs:887`) and `terminal_start_process` (`terminal.rs:1358`).

Gaps / dead code:
- **Windows OS sandbox is a no-op.** `sandbox.rs::apply()` on Windows just logs intent and returns `Ok` (`sandbox.rs:244-251`), while `install()` still records `applied = true` (`sandbox.rs:261-271`). So `sandbox_status` reports applied even though nothing is enforced at the OS level on Windows. Linux = Landlock (`sandbox.rs:382`), macOS = Seatbelt (`sandbox.rs:408`). The TS `sandbox.ts` is explicitly *not* an OS sandbox (`sandbox.ts:4-8`) — it is a command classifier. Real protection on Windows is the command-level `reject_dangerous` boundary + TS classifier, not OS isolation.
- **DEAD CODE — P-2 permission modes.** `PermissionMode` / `PERMISSION_MODES` (`permissions.ts:12-13`), `getPermissionsForMode` (`permissions.ts:350-380`), `never-ask`/`untrusted`/`workspace-write`/`plan` mode maps, and granular `FsRule`/`checkFsRule`/`globMatch` (`permissions.ts:16-21, 387-416`) have **no runtime consumers**. The runtime uses trust tiers only (`toolExecutor.ts:553-560`). `getPermissionsForMode`/`checkFsRule` are exported from `index.ts` but never invoked.

## 3. Verification — DONE (with dead code)

- **attempt_completion hard gate is real and enforced.** `agentRunner.ts:1746-1801`: when files were edited, runs `runVerificationGate`; rejects up to `MAX_VERIFICATION_REJECTIONS = 3` (`agentRunner.ts:602`), then **hard-stops the run as a failure** (`agentRunner.ts:1782-1796`) — never claims done with a red typecheck. Guarded by `workspaceHasProjectManifest` + edited-files + not-plan-mode.
- Async post-edit verification (best-effort, 20s bound, injects errors, never blocks): `agentRunner.ts:2227-2256`.
- `autoReview` wired: `toolExecutor.ts:1718` (`autoReview.ts:42`).
- `verification.ts` (`runVerificationGate`) is the live path (used at `agentRunner.ts:1759, 2227`).

Dead / half-wired:
- **DEAD — `verificationOrchestrator.ts`.** `runVerificationOrchestrator` is only reachable through `toolExecutor.runVerificationReport` (`toolExecutor.ts:586-596`), which itself has **no callers** (grep found none). The module is effectively dead.
- **DEAD / HALF-WIRED — `verifyFixLoop.ts`.** Imported by `AgentChatPanel.tsx:87`, handler defined at `AgentChatPanel.tsx:2231-2238`, but the `runVerifyFixLoop` **prop is never invoked by any component** (no call site anywhere). Even the implementation passes `fix: async () => false` (`AgentChatPanel.tsx:2235`), so it can never actually fix — it would just report "no changes". `verifier.ts` (`runVerificationSuite`) is consumed only by `verifyFixLoop.ts`, so it is effectively dead too.

## 4. Context management / long-horizon — DONE

- Constants: `MAX_AGENT_STEPS = 80` (`agentConstants.ts:9`), `MAX_PLAN_STEPS = 20` (`:10`), `AUTO_CONTINUE_STEPS = 300` (`:19`), `MODEL_TURN_TIMEOUT_MS = 180_000` (`:26`), `DEFAULT_EFFECTIVE_CTX = 20480` (`:34`).
- Rust hard step cap `MAX_AGENT_STEPS_RUST = 300` enforced server-side (`coding_commands.rs:683-696`) — cannot be bypassed from DevTools.
- Compaction fully wired in the runner: soft trigger `shouldCompact` (`agentRunner.ts:1161`), `stagedCompact` (`:1165`), `intraCompact` (`:1180`), full-replace (`:1206`), tool-tail shrink fallback (`:1208`).
- Context budget: getter `agentRunner.ts:459-463`, `contextBudget` option (`:421`).
- Working-memory delta packer: `packAgentContextDelta` (`agentRunner.ts:1262-1267`) with in-place `[WORKING MEMORY]` update (`:1287-1295`).
- Long-horizon is genuinely supported.

## 5. Session persistence & resume — PARTIAL

Transcript persistence — DONE:
- SQLite tables `agent_sessions` / `agent_messages` / `projects` (`coding_commands.rs:1136-1174`); save/load/list with pagination (`coding_commands.rs:1370, 1396, 1412, 1420, 1494`); `tool_calls_json` persisted. Wired to UI via `tauri.ts:355-383`.
- `buildApiChatHistoryWithCompact` reconstructs model-facing history from persisted rows (`chatHistory.ts:123-200`), used at `AgentChatPanel.tsx:820, 3442, 4064`.
- A user can close and reopen a session and continue chatting.

Mid-run resume — **NOT DONE**:
- `SessionRecovery` (`workspaceSession.ts:206-272`) saves a snapshot (`agentBrain.ts:429-438`), but `loadSnapshot` / `hasRecoverableSession` / `clearSnapshot` have **no consumers**. `agentBrain.ts:160-163` calls `hasRecoverableSession()` and then does nothing (empty `if` body; comment "the runner can query it"). The snapshot is **write-only** — there is no code path that restores in-flight agent state (plan, todos, tool state, phase) after a crash/close. Resume of a *running* agent is not real.

## 6. Checkpoint / rewind — DONE

- `createCheckpoint` (git `stash create` / filesystem fallback) `checkpoint.ts:196-275`; `undoCheckpoint` `checkpoint.ts:284-345`.
- `rewindStore.ts`: `createRewindPoint` (`:94`), `rewindToPoint` (`:144`), localStorage persistence, `MAX_POINTS_PER_SESSION = 20` (`:40`).
- Auto-checkpoint on multi-file steps: `agentRunner.ts:2266-2278`.
- UI: `rewindToPoint` (`AgentChatPanel.tsx:1860`), `createRewindPoint` (`:1896, 3745`), `listRewindPoints`/`subscribeRewindStore` (`:1828-1833`).
- Caveat: in the Tauri runtime, checkpoints require a **git workspace** — the filesystem fallback is Node-only (`checkpoint.ts:249-254`). Non-git workspaces get no rewind.

## 7. Memory — PARTIAL (split-brain)

Two disconnected systems:
- **`memory.ts`** (markdown `.openllm/memory.md`): used by the UI — project-memory block injected into context via `formatMemoryBlock` (`AgentChatPanel.tsx:3943`), and user-correction / rejection notes via `updateMemory` (`AgentChatPanel.tsx:2172, 2192, 3601, 4399`).
- **`memoryStore.ts`** (JSON knowledge graph `.openllm/memory.json`): used by the **agent's memory tools** — `memory_store`/`memory_recall`/`memory_forget` call `MemoryStore` (`toolExecutor.ts:1590, 1600, 1610` via `memoryStoreTool`), and by `MemoryPanel` (`MemoryPanel.tsx:80, 110`). It is also wrapped by `semanticMemory.ts` (`SemanticMemoryStore`) used by `agentBrain` (`agentBrain.ts:90`).

The agent's `memory_store` writes land in `memory.json` (memoryStore), but the project-memory block injected into the prompt reads `memory.md` (memory.ts). **They share no data** — agent-written memories are invisible to the injected project-memory block and vice versa. This is a genuine split-brain, not a single coherent memory system.

## 8. Plans / todos — DONE (with dead code)

- `todoMarkers.ts` fully wired: `agentRunner.ts:62-65`, `toolExecutor.ts:34-36`, `reminders.ts:14`.
- Runner plan state: `currentPlan`, `syncPlanFromTodos`, `emitPlanChange` (`agentRunner.ts:656-763`); `todowrite` tool surfaces via `executor.getTodos()`.
- Plan-mode plan writes: `resolvePlanWritePath` / `isOpenllmPlansPath` (`planPaths.ts:27-53`), enforced in `toolExecutor.ts:1658-1672`.
- UI surfacing: `PlanPanel` / `TasksPanel` rendered in `AgentInspector.tsx:444, 450`, fed by runner `onPlanChange`.
- **DEAD — `planner.ts` execution engine.** `generatePlan` is used (`AgentChatPanel.tsx:2127, 4176`), but `executePlan` is a deliberate no-op ("Keep executePlan import alive", `AgentChatPanel.tsx:1215-1218`), and `executeHierarchicalPlan` / `generateHierarchicalPlan` / `replan` / `replanHierarchical` / `retryStep` have **no consumers**. The runner executes plans via its own loop, not `planner.ts`.

## 9. Inference & streaming — DONE

- `coding_agent_chat` (`coding_commands.rs:659`) streams via `stream_openrouter_chat_completion` / `stream_openai_chat_completion` / `stream_claude_chat_completion` / `stream_chat_completion` (`coding_commands.rs:774-915`) with per-token events + `stream_id`.
- Local streaming is real: SSE handling, `CancellationToken`, stall timeout + force-close (`local_runtime.rs:528-608`).
- Cancel is wired for **both local and cloud**: `stop_chat_generation` (`commands.rs:1017`) → `runtime_manager.stop_generation()` (`local_runtime.rs:1033-1041`) cancels the `active_chat_cancel` token, which is set on every streaming path (`local_runtime.rs:724, 776, 809, 842`). Frontend `stopAgentGeneration` (`tauri.ts:281-289`) is called on Stop (`AgentChatPanel.tsx:4232`).
- Optimization settings applied for local models: `num_ctx`, `num_gpu`, `num_batch`, `flash_attention`, `speculative_decoding`, `prompt_caching`, cache types, `use_fit`, `n_cpu_moe`, `ubatch_size` (`coding_commands.rs:732-764`) from `get_optimization_settings`.

## 10. Error recovery — DONE

- `resilience.ts`: `CircuitBreakerRegistry` / `CrashHandler` / `executeWithFallback` used in `agentBrain.ts:29, 467, 739`; `SessionRecorder` used in runner (`agentRunner.ts:531, 538, 2813`); `retryWithBackoff` available.
- Model-call retries: up to 3 attempts, backoff `500ms * (attempt+1)`, compaction between retries, timeout fail-fast (`agentRunner.ts:1394-1415`).
- Stuck detection: `isToolLoop` + `computeStuckScore` with warning-then-stop (`agentRunner.ts:2368-2388`).
- Stall ceilings: `STALL_AFTER_EDIT_THRESHOLD = 15`, `NO_EDIT_CEILING = 30` (`agentRunner.ts:1215-1234`).
- `monitors.ts`: `monitor` tool (`toolExecutor.ts:3444-3521`).
- `reminders.ts`: todo nudge + todo gate (`agentRunner.ts:2569-2579`).

---

## Consolidated dead code / stubs / half-wired list

1. **`verificationOrchestrator.ts`** — DEAD. Only reachable via `toolExecutor.runVerificationReport`, which has no callers.
2. **`verifyFixLoop.ts` + `verifier.ts`** — DEAD/HALF-WIRED. `runVerifyFixLoop` prop never invoked; fix callback is a no-op (`AgentChatPanel.tsx:2235`).
3. **P-2 permission modes + FsRules** (`permissions.ts:12-13, 350-416`) — DEAD. Runtime uses trust tiers only.
4. **`planner.ts` execution engine** (`executePlan`, `executeHierarchicalPlan`, `generateHierarchicalPlan`, `replan*`, `retryStep`) — DEAD. `executePlan` is a kept-alive no-op.
5. **`SessionRecovery.loadSnapshot` / `hasRecoverableSession`** — NOT WIRED (mid-run resume is write-only). `agentBrain.ts:160-163` is a stub.
6. **Windows OS sandbox** (`sandbox.rs:244-251`) — NO-OP but reports `applied=true`.
7. **Memory split-brain** — `memory.ts` (UI project memory) vs `memoryStore.ts` (agent memory tools) share no data.

## Highest-impact gaps for a production agent

- **Mid-run resume is not real** (Area 5): a user cannot resume an in-flight agent run after closing the app; the recovery snapshot is never loaded.
- **Two memory systems disagree** (Area 7): agent `memory_store` writes never appear in the injected project-memory block.
- **Windows has no OS-level sandbox** (Area 2): only command-pattern rejection + TS classifier protect the host; `sandbox_status` still reports applied.
- **`verifyFixLoop` is dead** (Area 3): the advertised verify-fix loop cannot run and cannot fix even if triggered.
