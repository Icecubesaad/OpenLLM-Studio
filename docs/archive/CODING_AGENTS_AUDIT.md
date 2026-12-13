> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# OPENLLM Studio — Coding Agent System Audit

*Audience: any AI (or engineer) that needs a complete, implementation-grounded
mental model of how the autonomous coding agents in this repo actually work.
Every claim below is traced to a source file you can open and verify.*

Repo: OPENLLM Studio (Tauri v2 + React/TS desktop app for local-LLM coding agents)
Key dir: `src/lib/coding/`  (the entire agent runtime lives here)
Backend inference: `src-tauri/src/coding_commands.rs::coding_agent_chat` → streams
through local_runtime.rs (local models, llama.cpp-style) or OpenRouter/OpenAI/Claude.

There are TWO parallel agent implementations in this repo:

1. **The live AgentChatPanel loop** — what the UI actually runs today.
   Heavily refactored into a headless class: `AgentRunner` (`src/lib/coding/agentRunner.ts`).
   This is the real, authoritative runtime. The UI panel calls `AgentRunner.run()`.

2. **Static planner/verifier helpers** — `planner.ts`, `verifier.ts`,
   `verificationOrchestrator.ts`. These are standalone strategy functions that
   are *available* to the system (and used by the orchestrator) but the primary
   autonomous loop is the `AgentRunner` event loop. They are documented in the
   "Supporting subsystems" section.

---

## 1. ARCHITECTURE AT A GLANCE

```
User message
   │
   ▼
AgentChatPanel.tsx  ──creates──▶  AgentRunner (agentRunner.ts)
   │                                  │
   │                                  │  while (!stopRequested) {
   │                                  │    pack working-memory context
   │                                  │    codingAgentChat(model, msgs, TOOLS)  ──▶ Rust backend
   │                                  │    parse tool_calls (native JSON or text fallback)
   │                                  │    execute each tool via ToolExecutor
   │                                  │    inject system "nudges" (loop/stuck/recovery)
   │                                  │    emit events → UI (streaming, phases, plan cards)
   │                                  │  }
   │                                  ▼
   │                       ToolExecutor (toolExecutor.ts)
   │                          ├─ file ops (read/write/edit/patch/rename/delete)
   │                          ├─ shell (run_command / start_process / run_tests)
   │                          ├─ git (status/diff/commit/branch)
   │                          ├─ checkpoints (git stash or fs copy)
   │                          ├─ subagents (task tool → runSubagent)
   │                          ├─ skills (skill tool)
   │                          ├─ memory (store/recall/forget)
   │                          └─ MCP tools (external servers)
   │
   └── Safety gate: Sandbox + Permissions + AGENTS.md trust boundaries
       wrap EVERY mutating call before it touches disk or the shell.
```

`AgentRunner` is deliberately React-free so it is unit-testable and reusable
from CLI/benchmark harnesses (`AgentRunnerCallbacks` is the only link to the UI).

---

## 2. THE AGENT DEFINITIONS (who the agents are)

Defined in `src/lib/coding/agents.ts` (`AGENT_DEFINITIONS`). Each agent is a
named role with a tool allow-list, max step budget, and (optionally) a system
prompt. There are three modes:

- `primary` — top-level agents the user can launch directly.
- `sub` — callable via the `task` tool.
- `hidden` — internal helpers (compaction, titling) never shown in the UI.

| Agent | Mode | Max steps | Tool scope | Purpose |
|-------|------|-----------|------------|---------|
| `build` | primary | 50 | **all** | Default full coding agent. Edits, runs, verifies. |
| `plan` | primary | 15 | read-only + `write_file`(plan.md only) + `todowrite` | Read-only exploration; writes `plan.md`; never edits source. |
| `general` | sub | 25 | file ops + bash + web (no `task`/`todowrite`/`attempt_completion`) | Focused multi-step subtask. |
| `explore` | sub | 15 | read-only + LSP | Fast research; no edits. |
| `compaction` | hidden | 1 | none | Summarizes conversation history to reclaim context. |
| `title` | hidden | 1 | none | Generates a 6-word session title from the first message. |

### Custom agents (user-extensible)
`agentsConfig.ts` lets users drop `.openllm/agents/*.md` files. Each file has
YAML frontmatter (`name`, `description`, `model`, `permissions: {edit, bash, web}`
each one of `allow | ask | deny`) plus a markdown body that becomes the system
prompt. `loadCustomAgents()` parses them, `toAgentDefinition()` converts
permissions → a concrete tool allow-list, and they become `sub` agents routable
by the `task` tool. Note: `ask`/`deny` BOTH exclude the category for subagents
because subagents cannot pause for human approval.

Subagents are restricted from using `task`, `todowrite`, and `attempt_completion`
via `SUBAGENT_RESTRICTED_TOOLS` — they cannot spawn further agents or end the
parent's run.

---

## 3. THE AUTONOMOUS LOOP (the heart of it)

`AgentRunner.run()` in `agentRunner.ts` is the canonical event loop. Sequence
per step:

1. **Step guard** — `step > maxSteps` (40 for build, 20 for plan) → stop with a
   friendly cap message and rollback the current step's edits.
2. **Context budget check** — estimate tokens; if over `contextBudget`
   (default `DEFAULT_EFFECTIVE_CTX = 20480`, configurable via Settings →
   Optimization → `num_ctx`), run `slidingWindowCompactMessages()` and tell the
   user it compacted.
3. **Stall detection** — if `successfulEdits > 0` and no edit for 15 steps, OR
   no edits at all for 30 steps → stop ("No progress detected").
4. **Inject WORKING MEMORY** — `packAgentContext()` builds a compact block:
   current phase, step budget, todos, edited files, verification results,
   running processes, project context (reads `.openllm/tasks.md` and
   `.openllm/plan.md`), and the model tier. This block is trimmed by priority
   if it exceeds the tier budget (limited 1024 / standard 2048 / full+cloud 4096
   tokens — see `contextPacker.ts`).
5. **Model call** — `codingAgentChat(modelName, messages, tools, apiKey, provider)`
   with up to 3 retries. The host can wire `listenAgentToken` so tokens stream
   live into the UI (the Rust backend emits `agent-token` events). This is what
   makes the chat auto-scroll and render incrementally.
6. **Tool parsing** — prefer native `tool_calls`. Fall back to regex-parsing a
   `{"name":..., "arguments":...}` JSON blob from the text. Last-resort:
   `lastResortExtract()`. Names are cleaned of any `<...>` artifacts.
7. **Truncation guard** — if the response was cut off mid-` ```json ` block with
   no recoverable tool call, inject a "you ran out of tokens" nudge and retry.
8. **Phase inference** — `inferPhaseFromToolCall()` maps the tool to a UI phase
   (explore/plan/edit/verify/complete). Phases are **cosmetic only** — the agent
   is a free agent; no tool is gated by phase (`agentState.ts::isToolAllowed`
   always returns true).
9. **Parallel vs sequential execution** —
   - Read-only tools (read_file, search, grep, glob, LSP, memory_recall, etc.)
     run **in parallel** via `Promise.all`.
   - Mutating tools run **sequentially**, with a 180ms stagger when there are
     several, so file state stays consistent.
10. **Write de-duplication** — if `edit_file` repeats the same (path+search) that
    already succeeded, it is skipped ("You already edited this… try write_file").
    After `FAILED_EDIT_THRESHOLD = 2` failed/blocked edits on a file, the loop
    tells the model to overwrite with `write_file` instead.
11. **Read cooldown** — `read_file` on a file read `< REREAD_COOLDOWN_STEPS = 8`
    steps ago (and not since edited) returns a "Skipped: you already read this"
    message to stop pointless re-reads. Detected once the model edits, the cooldown
    clears.
12. **Must-read-before-edit** — `edit_file`/`apply_patch` on a path never read this
    conversation returns an error forcing `read_file` first.
13. **write_file guards** — content empty → error; `> 4000` lines → reject with a
    "break into steps" instruction; last line looks truncated → warning.
14. **Approval gate** — mutating/shell/destructive tools call
    `onNeedsApproval()`. If `autoApproveCommands` is set, auto-yes. Subagents
    auto-approve internally (they are trusted children). Otherwise the UI prompt
    decides; denied commands report "skipped by user".
15. **Loop / stuck detection** — `isToolLoop()` flags 3 consecutive identical calls
    or a 2/3-cycle; `computeStuckScore()` in `stuckDetection.ts` tracks repeated
    (tool+target) pairs and consecutive errors; `STUCK_RECOVERY_PROMPT` is injected
    when stuck; repeated violations after a nudge → stop. Also a "STOP calling
    read_file" saturation override once 4 of the last 6 results are read skips.
16. **Non-useful turn guard** — 3 consecutive turns where every tool call errored →
    stop.
17. **Completion** — `attempt_completion` sets `completionSignaled`, marks the plan
    complete, emits `__COMPLETION__` and breaks the loop. Text-only turns after
    real work are treated as conclusions and end the run (no filler re-prompting).
18. **Recovery messages** — failed `edit_file` search-not-found injects a recovery
    instruction telling the model to reuse the file content already in context
    rather than re-read; every error gets a `buildToolFailureRecoveryPrompt()`
    telling it to stop retrying and fix the root cause.
19. **Lint feedback** — if tool output reports "Lint: N errors", a system nudge
    orders the model to fix them before `run_tests`/`attempt_completion`.

All of this is wrapped in try/catch/finally: on any crash, an error message is
emitted, the current step is rolled back, and `onStop()` fires.

### Stop / abort (the "STOP button")
`AgentRunner.stop()` sets `stopRequested`. The abort signal is also wired into
the loop (`abortSignal.addEventListener('abort', …)`) so a Stop press interrupts
generation promptly — not just between turns. On stop, `executor.rollbackStep()`
reverts only the in-flight step's edits (the "A7 mid-inference cancel" feature),
then the loop breaks. This is what makes the STOP control actually halt.

---

## 4. THE TOOLKIT (what the agents can do)

Defined in `tools.ts` (`CODING_TOOLS`, `PROCESS_TOOLS`, `MEMORY_TOOLS`). The
executor (`toolExecutor.ts`) maps each to a real operation and classifies risk:

| Risk class | Tools |
|-----------|-------|
| `read-only` | read_file, list_directory, search_code, search_codebase, find_symbol, get_callers/callees/implementations, blast_radius, glob, grep, git_status/diff, lsp, memory_recall, attempt_completion, todowrite, skill |
| `workspace-write` | write_file, edit_file, apply_patch, batch_patch, create_directory, rename_path, memory_store, git_branch, create/undo_checkpoint |
| `destructive` | delete_path, memory_forget |
| `terminal` | run_command, run_tests, start_process, kill_process |
| `network` | webfetch, websearch, task, git_commit |

Notable tools:
- **edit_file** — single surgical search/replace (≤~10 lines). Must read first.
- **apply_patch** — DEFAULT for multi-hunk edits (the preferred multi-change tool).
- **batch_patch** — edits MULTIPLE files atomically (all-or-nothing rollback).
- **run_command** — shell with progressive 5s/10s/20s/30s polling, returns partial
  output; default timeout 30s.
- **start_process / kill_process / read_process_output / list_processes** — managed
  background processes. Output is buffered; reads drain new output. Processes are
  tagged with the agent run id and can be killed on stop.
- **lsp** — code intelligence (goToDefinition, findReferences, hover,
  documentSymbol, workspaceSymbol) via a language server.
- **search_codebase** — semantic/keyword ranked search over an indexed codebase.
- **blast_radius / get_callers / get_implementations** — code-graph impact analysis.
- **todowrite** — todo checklist; the planner UI ("Plan card") is driven by it.
- **task** — delegate to another named agent (see §6).
- **skill** — invoke a discovered SKILL.md procedure.
- **git_*** — status, diff, commit, branch.
- **create_checkpoint / undo_checkpoint** — snapshot/restore (see §9).
- **search_mcp_tools** — progressive MCP tool discovery when >30 MCP tools exist
  (`MCP_PROGRESSIVE_DISCOVERY_THRESHOLD`).

The model only sees tools appropriate to its capability tier (`modelTiers.ts`):
`limited` gets a small allow-list (read, search, patch, todo, complete); `standard`
adds edit/write/bash; `full` adds batch_patch/process/delete/rename/web; `cloud`
adds lsp/glob/process-output. Cloud models and ≥128k-context models get a larger
30k output cap (`getOutputCapForModel`) vs 15k for small local models.

---

## 5. SAFETY, PERMISSIONS & TRUST

This is the part most agents get wrong — here it is enforced at three layers.

**Layer 1 — Permissions (`permissions.ts`)**
Per-tool value `allow | ask | deny`. `DEFAULT_PERMISSIONS` map: read tools `allow`,
destructive/bash/web/mcp `ask`, etc. A `TrustLevel` (`low | medium | high`) expands
the default map: `low` = true read-only (everything else `deny`); `medium` = allow
edits + reads, ask for bash/web/git; `high` = allow everything. Stored per-workspace
via Tauri `load_permissions`/`save_permission`. The executor calls
`checkToolPermission()` before each mutating call.

**Layer 2 — Sandbox (`sandbox.ts`)**
`Sandbox.evaluate(command)` classifies each shell command as
`read-only | workspace-write | network | dangerous`:
- `dangerous` patterns (rm -rf /, format, mkfs, dd if=/dev/zero, fork bomb,
  shutdown/reboot, DROP DATABASE/TABLE, git push --force, git reset --hard,
  chattr +i, …) are **flatly blocked**.
- `network` commands (curl/wget/ssh/scp/http…) **require approval**
  (`networkRequiresApproval`).
- `workspace-write` commands **require approval** by default.
- `isInsideWorkspace()` contains paths to the workspace root.
  Note: this is a *policy/classification* layer, not OS-level isolation
  (seccomp/Docker) — the code explicitly says real isolation can be added behind
  the same interface.

**Layer 3 — AGENTS.md trust boundaries (`safety.ts`)**
`parseAgentsMd()` reads project `AGENTS.md` `# Trust boundaries` / `# Untrusted
sources` / `# Require approval for` sections into a policy. `checkTrustBoundary()`
blocks or requires approval for specific tools/paths. `redactSecrets()` scrubs
private keys, bearer/github/slack/openai/anthropic/aws tokens, etc. from any text
before it enters context or logs — so secrets don't leak to the model.
`defaultSafetyPolicy()` protects `.env`/secrets, marks webfetch/websearch
untrusted, and requires approval for run_command/delete_path/rename_path.

**Auto-review (`autoReview.ts`)**
`autoReviewEscalation()` is a deterministic pre-filter before pestering the user:
it hard-denies destructive command substrings and sensitive paths (.env, id_rsa,
private_key), allows read-only, and escalates network/dangerous to a human prompt.

**MCP tool permissions**
`checkPermission(server, tool, workspace)` in `toolExecutor.ts` resolves
namespaced → server → tool-name keys, falling through `allow | deny | prompt`.
Mutating MCP tool names are heuristically detected via verb patterns
(create/write/update/delete/edit/commit/push/drop…).

---

## 6. SUBAGENTS (delegation / parallelism)

`task` tool → `runSubagent()` in `subagents.ts`. Mechanics:
- Each **session** gets its own model mutex (`acquireModelMutex`). Subagents in
  *different* sessions run in parallel; within the same session they serialize so
  context doesn't corrupt. Across sessions you get true parallelism.
- Subagent gets a stripped tool set (its agent's allowed tools minus the
  restricted `task`/`todowrite`/`attempt_completion`).
- A **context seed** from the parent (files read, greps done) is injected as
  "## Parent Context" so the subagent doesn't re-discover what the parent knows.
- Subagents **auto-approve** all their allowed tools (no human pause).
- Built-in loop detection: exact-repeat (same tool+arg 3×), oscillation (3×
  across a 6-window), and 3 consecutive errors → corrective `[SYSTEM: …]` nudges
  and eventual stop.
- Auto-compaction via `shouldCompact()` (`COMPACTION_TRIGGER_RATIO = 0.75`) →
  `compactMessages()` preserves system + first user + last 2 tool turns and can
  use the `compaction` agent for an LLM summary.
- Returns `{ result, stepsUsed, completed, filesRead }`; the parent uses
  `filesRead` to avoid re-reading.

---

## 7. PLANNING & VERIFICATION (supporting subsystems)

**Planner (`planner.ts`)** — pure strategy functions, not the live loop but
available/reused:
- `generatePlan()` / `executePlan()` — flat numbered markdown plan with retries
  and optional `onReplan`.
- `generateHierarchicalPlan()` / `executeHierarchicalPlan()` — tree of `PlanNode`s
  with `dependencies` and per-node `VerificationFunction`s (typecheck/test/lint/
  file_exists/contains/custom). Respects dependency order, runs verifications
  after each node, retries up to `maxRetries`, and can replan on failure.

**Verifier (`verifier.ts`)** — deterministic gates: `verifyTypecheck`
(`tsc --noEmit`), `verifyLint`, `verifyTests` (auto-detects vitest/jest/mocha/
playwright/cargo/pytest), `verifyCustom`. `runVerificationSuite()` runs all three.
`verificationOrchestrator.ts` ties this to edited files and the executor appends
the report to tool results (`runVerificationReport`).

**Verify-fix loop (`verifyFixLoop.ts`)** — pairs the agent's edits with the
verifier in a fix→re-verify cycle.

**Auto-review escalation (§5)** — second line of defense before user prompts.

The live `AgentRunner` uses the *planner UI* (todowrite → Plan card) and the
*verifier* (post-edit lint + run_tests) rather than the static `executePlan`
driver, but both share the same vocabulary.

---

## 8. MEMORY, SKILLS & PROJECT CONTEXT

- **Memory tools** (`memory.ts` / `memoryStore.ts`): `memory_store` /
  `memory_recall` / `memory_forget` — entity/relation/observation triples
  persisted per workspace. The agent can recall facts across turns.
- **Skills** (`skills.ts`): discovered from `**/*.SKILL.md`,
  `.openllm/skills/**`, `.agents/skills`, `.kimchi/skills`. Frontmatter → name/
  description; body → procedure. `formatSkillDefinitions()` renders them into a
  `<skills>` block in the system prompt; the `skill` tool invokes one by id.
  Global skills (from `~/.openllm`) load first, project skills override by id.
- **Project context**: the loop reads `.openllm/tasks.md` and `.openllm/plan.md`
  at the start of every step and injects them as `[Project Tasks]` / `[Project
  Plan]` into working memory. `projectDetector.ts` infers language/framework/
  entrypoint/build+test commands and `contextPacker` trims it to fit the tier.

---

## 9. CHECKPOINTS (undo)

`checkpoint.ts`: `createCheckpoint()` snapshots the working tree —
- if inside a git repo: `git stash create` (falls back to `HEAD` when clean);
- else (Node/test only): copies the workspace into `.openllm/checkpoints`,
  excluding `.git`, `node_modules`, `dist`, etc.
`undoCheckpoint()` restores via `git checkout <ref> -- .` or a directory sync
(removing files created since the snapshot). The `task` tool's per-step rollback
(`rollbackStep`) is the in-memory equivalent for an in-flight stop.

---

## 10. MODEL ROUTING & PROMPTS

- **Provider prompt families** (`prompts.ts`): Anthropic/OpenAI/Gemini/Local each
  get a tuned system prompt imported as raw `.txt` (`prompts/anthropic.txt` etc.).
  `detectPromptProvider()` classifies by model id (handles `claude/…`,
  `openai/gpt-…`, `google/gemini…`, local fallback for anything unknown). This is
  why a 7B local model gets a short imperative prompt while Claude gets the long
  detailed one.
- **Model tiers** (`modelTiers.ts`): `inferModelTier()` parses parameter count or
  provider to `limited | standard | full | cloud`, driving the tool allow-list and
  output caps. Known context windows are table-driven with `128k`/`32K`/`1M`
  hint parsing.
- **ModelRouter** (`modelRouter.ts`): a full multi-provider router with
  strategies (`default | cost | capability | latency`), candidate scoring,
  failure-count + latency tracking, provider fallback on throw, and cost telemetry.
  (The live Rust backend does the actual per-provider streaming; ModelRouter is the
  TS-side abstraction also usable from the CLI/benchmark harness.)
- **Abort/streaming**: the backend streams `agent-token` events; `listenAgentToken`
  forwards them so the UI renders live. The abort signal interrupts mid-stream.

---

## 11. HOW AN AI SHOULD THINK ABOUT THIS SYSTEM

If you (another AI) need to operate or extend these agents:

1. The **single source of truth for autonomous behavior is `AgentRunner.run()`**.
   Do not look for a fixed state machine — there isn't one. Phases are labels;
   the model decides tool order.
2. **Every disk/shell mutation flows through `ToolExecutor`**, which enforces
   permissions → sandbox → AGENTS.md → auto-review before anything runs. To add a
   capability, add a tool in `tools.ts`, handle it in `toolExecutor.ts`, and set
   its default permission in `permissions.ts`.
3. **Guardrails live in the loop**, not the prompt: max-steps, stall/loop/stuck
   detection, read-cooldown, must-read-before-edit, write-size caps, and the
   truncation/retry nudge logic. Prompt instructions are reinforced by code that
   refuses or nudges.
4. **Stop is real**: `stop()` + abort signal + per-step rollback make the STOP
   button actually halt and revert in-flight edits.
5. **Subagents = parallel, auto-approved, context-seeded children** behind a
   per-session mutex. They cannot spawn further agents or end the parent run.
6. **Safety is three-layered** (permissions, sandbox, AGENTS.md) plus secret
   redaction and deterministic auto-review. Dangerous commands are blocked,
   network/workspace-write need approval, secrets never reach the model.
7. **Model behavior is tier-aware**: tool set, output cap, context budget, and
   prompt family all adapt to whether the model is a 3B local or a cloud GPT/Claude.
8. **Verification is built in**: post-edit LSP lint + `run_tests` are appended to
   tool results so the model self-corrects; a separate verifier/orchestrator can
   run full typecheck/lint/test suites.

---

## 12. EVIDENCE / FILE INDEX

- Loop & phases & plan cards: `agentRunner.ts` (1783 lines), `agentState.ts`
- Agent definitions & custom agents: `agents.ts`, `agentsConfig.ts`
- Toolkit: `tools.ts` (1118 lines), `toolExecutor.ts` (2442 lines)
- Subagents & compaction: `subagents.ts` (695 lines)
- Safety/trust: `safety.ts`, `sandbox.ts`, `permissions.ts`, `autoReview.ts`
- Planner & verifier: `planner.ts`, `verifier.ts`, `verificationOrchestrator.ts`,
  `verifyFixLoop.ts`
- Memory/skills/context: `memory.ts`, `memoryStore.ts`, `skills.ts`,
  `contextPacker.ts`, `projectDetector.ts`
- Checkpoints: `checkpoint.ts`
- Model tiers/prompts/router: `modelTiers.ts`, `prompts.ts`, `modelRouter.ts`
- Backend inference: `src-tauri/src/coding_commands.rs::coding_agent_chat`
  → `src-tauri/src/local_runtime.rs`
- Tool/loop constants & prompts: `agentConstants.ts`
- Tests proving the loop is exercised: `agentRunner.test.ts`,
  `toolExecutor.test.ts`, `subagents.test.ts`, `sandbox.test.ts`,
  `permissions.test.ts`, `planner.test.ts`, `verifier.test.ts`,
  `checkpoint.test.ts`, `skills.test.ts`, `agentsConfig.test.ts` (and more)
