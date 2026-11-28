# Coding Agent Gap Assessment

**Scope:** Verify the provided assessment against the actual codebase and identify additional gaps.
**Date:** 2026-07-04
**Branch:** opencode-parity
**Assessor:** Kimchi (kimi-k2.7)

---

## Executive Summary

The assessment is **largely accurate**: every bottleneck it calls out exists in code and is reproduceable from line references. On top of those, the audit found several additional structural issues, the most severe being a **hard-coded 200K-token effective context in the main loop that contradicts the documented 32K Rust limit**, **zero unit tests for the 4,308-line orchestration component**, and **no checkpoint/rollback anywhere in the agent runtime** (not just subagents).

The gaps are grouped below by severity. Each item cites the exact file/line evidence.

---

## Severity Legend

- **P0 — Critical / broken today**: the feature cannot work as designed or causes immediate failure.
- **P1 — Major / caps capability**: severely limits the agent on real tasks, especially large refactors.
- **P2 — Moderate / friction**: hurts reliability or efficiency but has workarounds.
- **P3 — Minor / polish**: should be fixed but is not blocking.
- **P4 — Structural debt**: long-term maintainability / testability risk.

---

## Confirmed Gaps from the Original Assessment

### P0 — Plan agent cannot follow its own instructions

- **Claim:** `plan` agent is told to use `write_file` to save a plan to `plan.md`, but `write_file` is not in its `allowedTools`.
- **Evidence:**
  - `src/lib/coding/agents.ts:39`: `allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code', 'todowrite']` — no `write_file`.
  - `src/lib/coding/agentConstants.ts:178` (inside `PLAN_PROMPT`): "Use `write_file` to save your plan to `plan.md`."
- **Impact:** The plan agent is literally unable to perform the primary action described in its system prompt. It will either fail silently or call `attempt_completion` without ever persisting a plan.
- **Recommended fix:** Add `'write_file'` to the plan agent’s `allowedTools`.

### P1 — Subagent hard context cap at 24K tokens

- **Claim:** Subagents stop when estimated tokens exceed 24K regardless of model context window.
- **Evidence:**
  - `src/lib/coding/subagents.ts:391`: `if (totalTokens > 24000) { lastResult = '(stopped: context budget exceeded ...)' }`.
- **Impact:** A 200K-context cloud model wastes ~88% of its available context inside a subagent. Large refactors that need long reasoning chains fail prematurely.
- **Recommended fix:** Scale the limit from the model’s actual context window (e.g., pass effective context from the caller or model metadata).

### P1 — No context compaction inside `runSubagent()`

- **Claim:** `compactMessages()` exists but is never called inside the subagent loop.
- **Evidence:**
  - `src/lib/coding/subagents.ts:463`: `export async function compactMessages(...)` defined.
  - `src/lib/coding/subagents.ts:182`: the `runSubagent` loop appends to `apiMessages` on every step but never compacts.
  - Grep results show `compactMessages`/`shouldCompact` only invoked from `AgentChatPanel.tsx` (`:2010`, `:2055`, `:2140`).
- **Impact:** Subagents hit the 24K wall and stop instead of summarizing older turns and continuing.
- **Recommended fix:** Call `compactMessages(apiMessages, effectiveModel)` when `shouldCompact(apiMessages, effectiveCtx)` is true inside the subagent loop.

### P1 — Subagents serialize within a session

- **Claim:** The per-session mutex blocks parallel subagents in the same session.
- **Evidence:**
  - `src/lib/coding/subagents.ts:37-51`: `sessionMutexes` map + `acquireModelMutex`/`releaseModelMutex`.
  - `src/lib/coding/subagents.ts:182`: every step wraps `codingAgentChat` in `callWithMutex(..., mutexSessionId)`.
- **Impact:** Two `task` calls from the same parent session cannot run concurrently, defeating the purpose of parallel exploration.
- **Recommended fix:** Remove or relax the mutex for read-only subagents, or allow concurrent model calls when the provider supports them.

### P2 — Explore agent is underpowered

- **Claim:** Explore agent has only 10 steps and lacks semantic/code-graph tools.
- **Evidence:**
  - `src/lib/coding/agents.ts:74`: `allowedTools: ['read_file', 'list_directory', 'glob', 'grep', 'search_code']`.
  - `src/lib/coding/agents.ts:75`: `maxSteps: 10`.
  - Tools that exist but are excluded: `search_codebase`, `find_symbol`, `get_callers`, `lsp` (defined in `src/lib/coding/tools.ts:283-399`).
- **Impact:** Thorough research in large codebases is impossible; the agent is limited to file listing and text search.
- **Recommended fix:** Add `search_codebase`, `find_symbol`, `get_callers`, and `lsp` to explore; raise `maxSteps` to 15–20.

### P1/P2 — No checkpoint/rollback in subagents

- **Claim:** Subagents get a fresh `ToolExecutor` with no checkpoint awareness; bad edits propagate to parent.
- **Evidence:**
  - `src/lib/coding/subagents.ts:168`: `const executor = new ToolExecutor(workspaceRoot, effectiveModel);`.
  - `src/lib/coding/subagents.ts:169`: `executor.setModelName(effectiveModel);`.
  - No checkpoint/rollback wiring in `runSubagent()`.
- **Impact:** A subagent that makes destructive edits across 25 steps cannot be rolled back; the parent inherits partial/broken state.
- **Recommended fix:** Give subagents access to the same change-transaction / checkpoint mechanism used by the main loop (if any), or wrap subagent edits in a transaction that can be reverted on failure.

### P2 — Output truncation at 15K characters

- **Claim:** `applyOutputLimit()` caps tool results at 15K chars by dropping the middle.
- **Evidence:**
  - `src/lib/coding/agentConstants.ts:105-113`: `const cap = 15000;` middle-omission logic.
- **Impact:** Large file reads or long command output lose the middle section, which may contain the exact line the agent needs.
- **Recommended fix:** Make the cap configurable per tool/model, or raise it for cloud models; consider line-based truncation with smarter summaries.

### P3 — No step budget awareness in system prompts

- **Claim:** System prompts do not tell the agent how many steps it has.
- **Evidence:**
  - `src/lib/coding/agentConstants.ts:14-97` (`SYSTEM_PROMPT`): no step-budget language.
  - `src/lib/coding/agents.ts:54-62` (general subagent prompt): no step-budget language.
  - `src/lib/coding/agents.ts:78-85` (explore subagent prompt): no step-budget language.
  - Step count is injected via `packAgentContext()` in the main loop (`AgentChatPanel.tsx:2078-2079`), not in the base system prompt.
- **Impact:** Agents cannot self-prioritize or pace themselves; they may burn budget on exploration.
- **Recommended fix:** Inject a short preamble like "You have up to {maxSteps} steps. Plan accordingly." into each subagent’s effective system prompt and into the main system prompt.

### P4 — Orchestration lives in a 4,308-line React component

- **Claim:** The main loop is inside `AgentChatPanel.tsx` and is untestable, UI-coupled, and not headless.
- **Evidence:**
  - `wc -l src/components/CodingWindow/AgentChatPanel.tsx` → 4308.
  - `find src/components -name "*.test.ts"` → 0.
  - The loop imports React hooks, refs, and UI state directly; it cannot run outside the component.
- **Impact:** Refactoring the loop is high-risk; there is no automated safety net; CI/eval scripting is impossible.
- **Recommended fix:** Extract the loop into a headless `AgentRunner` class/function with a pure API; keep `AgentChatPanel` as a thin React wrapper.

### P1 — Hierarchical planner is unwired

- **Claim:** `executeHierarchicalPlan` and `executePlan` are referenced only in planner code/tests, never the main loop.
- **Evidence:**
  - `src/lib/coding/planner.ts:159`: `executeHierarchicalPlan` defined.
  - `src/lib/coding/planner.ts:334`: `executePlan` defined.
  - `src/components/CodingWindow/AgentChatPanel.tsx:33`: imports `generatePlan, executePlan` but only `generatePlan` is used.
  - `AgentChatPanel.tsx:1170-1173`: `// Keep executePlan import alive; replace raw plan injection with step-by-step execution once the executor callback can run agent turns.` plus `void executePlan;`.
  - `AgentChatPanel.tsx:3453`: `const parsedPlan = generatePlan(planTitle, planContent);` — plan is parsed only for display.
- **Impact:** The dependency-resolving, verification-gated planner is dead code from the runtime perspective. Big tasks use a flat `while` loop instead.
- **Recommended fix:** Replace the ad-hoc loop with `executePlan`/`executeHierarchicalPlan`, or delete the planner if it is not intended to be used.

### P4 — No recorded eval baselines

- **Claim:** `evals/tasks/` has 5 tasks but no saved results/scores/regression tracking.
- **Evidence:**
  - `evals/tasks/`: `edit.test.ts`, `greeting.test.ts`, `memory.test.ts`, `model-router.test.ts`, `sandbox.test.ts`.
  - `find evals -type f \( -name "*.json" -o -name "results*" -o -name "*score*" \)` → none.
  - `evals/regression.test.ts` exists but no historical run artifacts.
- **Impact:** "Good enough" is judged by vibes, not measured improvement/regression.
- **Recommended fix:** Add an eval harness that writes timestamped result JSON; track pass/fail/score per task across commits.

### P4 — Repository duplication

- **Claim:** `src/lib/coding/` and `zcode/src/lib/coding/` are diverging copies.
- **Evidence:**
  - `diff -rq src/lib/coding zcode/src/lib/coding` shows many files differ and ~20 files exist only in `src/lib/coding` (planner, memory, skills, agentsConfig, checkpoint, etc.).
  - Files present in both often differ (e.g., `agents.ts`, `subagents.ts`, `tools.ts`, `tauri.ts`).
- **Impact:** Drift will cause subtle bugs; fixes applied to one copy may not propagate.
- **Recommended fix:** Consolidate into a single source tree; make `zcode` consume the shared `src/lib/coding` package or delete the duplicate.

---

## Additional Gaps Found During This Audit

### P1 — Main loop context budget is internally inconsistent

- **Evidence:**
  - `src/components/CodingWindow/AgentChatPanel.tsx:2053`: `const EFFECTIVE_CTX = 200000;`.
  - Comment at `:2051-2052`: "The Rust side enforces num_ctx = max(user_setting, 32768) ... so use 32768 as the budget."
  - `shouldCompact(chatMessages, 200000)` therefore triggers at 150K tokens, far above the Rust 32K floor.
- **Impact:** Compaction may fire too late; the request may already be truncated by the backend. The code and comments contradict each other.
- **Recommended fix:** Derive `EFFECTIVE_CTX` from the model’s actual context window (and the Rust floor), or at least set it to 32768 to match the documented behavior.

### P0/P1 — No checkpoint/rollback in the main loop either

- **Evidence:**
  - `src/lib/coding/toolExecutor.ts:248`: `beginStep(stepNumber?: number): void` exists.
  - Grep for `rollbackStep` or `endStep` in `toolExecutor.ts` → none.
  - `AgentChatPanel.tsx:1997`: `executor.beginStep()` is called each turn, but there is no corresponding rollback on stall/error/stop.
- **Impact:** The original assessment focused on subagents, but the same gap exists at the top level. A 40-step run that fails on step 39 leaves the workspace in a half-edited state.
- **Recommended fix:** Implement per-step change transactions and rollback on failure; wire into both main loop and subagents.

### P2 — Plan agent allowedTools also contradicts `PLAN_PROMPT` about `run_command`

- **Evidence:**
  - `PLAN_PROMPT` (`agentConstants.ts:178`) says "You CANNOT ... run commands."
  - The plan agent `allowedTools` already excludes `run_command` — this part is consistent.
  - But the agent also lacks `search_codebase`, `find_symbol`, etc., while the prompt implies read-only exploration is encouraged.
- **Impact:** The plan agent is limited to grep/file listing when planning large changes.
- **Recommended fix:** Give the plan agent the same read-only research tools as a strengthened explore agent.

### P4 — Zero tests for the orchestration component

- **Evidence:**
  - `find src/components -name "*.test.ts"` → 0.
  - `find src -name "*.test.ts"` → 32, but all are for pure utilities (planner, tools, permissions, etc.).
- **Impact:** Any refactor of the 4,308-line component is blind.
- **Recommended fix:** After extracting a headless `AgentRunner`, write unit tests for loop state transitions, compaction triggers, and stop/rollback behavior.

### P2 — Tool output limit is applied indiscriminately

- **Evidence:**
  - `src/lib/coding/subagents.ts:262`: `resultContent = applyOutputLimit(resultContent);` — every subagent tool result is truncated.
  - `src/lib/coding/agentConstants.ts:105`: single global `cap = 15000`.
- **Impact:** Even a modest 20K file read is middle-truncated, which can hide the exact code the agent asked for.
- **Recommended fix:** Make `applyOutputLimit` accept a configurable cap and/or tool-type hint; reserve 15K only for truly huge outputs.

### P2 — `search_code` vs `search_codebase` confusion

- **Evidence:**
  - Explore and plan agents only get `search_code`, not `search_codebase`.
  - `search_code` is a simple grep-like tool (`tools.ts` definition), while `search_codebase` is the semantic/indexed search.
  - The codebase index is built and maintained (`src/lib/coding/codebaseIndex.ts`) but unused by the explore/plan agents.
- **Impact:** Agents cannot leverage the semantic codebase index that already exists.
- **Recommended fix:** Add `search_codebase` to explore/plan/general allowlists.

### P3 — Model tier detection is heuristic and can misclassify

- **Evidence:**
  - `src/lib/coding/modelTiers.ts`: tier is derived from parameter string (e.g., "7B") or provider substring.
  - No lookup table or model metadata; custom/local model names may be classified as `standard` by default.
- **Impact:** A 32K-context local model might be treated as `standard` and get a restricted tool list or context budget.
- **Recommended fix:** Maintain a model-metadata registry (context window, tool support) and let users override tier.

### P3 — Main loop silently drops tool results >1,500 chars after compaction

- **Evidence:**
  - `AgentChatPanel.tsx:2056-2061`: after `compactMessages`, every tool message longer than 1,500 chars is sliced to 1,500 chars.
- **Impact:** Even more aggressive than the 15K cap; surviving tool results are truncated to a tiny window after compaction.
- **Recommended fix:** Only truncate if still over budget; raise the post-compaction cap; or summarize rather than hard-cut.

### P4 — `zcode/` appears to be a stale or experimental copy

- **Evidence:**
  - `zcode/src/lib/coding` lacks most of the newer modules (planner, memory, agentsConfig, skills, checkpoint, etc.).
  - Shared files such as `agents.ts`, `subagents.ts`, and `tools.ts` differ from `src/lib/coding`.
- **Impact:** Two versions of core agent logic must be maintained, or one will silently bit-rot.
- **Recommended fix:** Decide whether `zcode/` is active code or archived; if active, merge into `src/`; if archived, delete or move to a branch.

---

## Recommended Fix Priority (Combined)

| Priority | Fix | File(s) | Rationale |
|----------|-----|---------|-----------|
| P0 | Add `write_file` to plan agent allowedTools | `src/lib/coding/agents.ts:39` | The plan agent is currently broken. |
| P0 | Resolve `EFFECTIVE_CTX` contradiction (200K vs 32K) | `src/components/CodingWindow/AgentChatPanel.tsx:2053` | Prevents silent truncation/backend mismatch. |
| P1 | Wire `compactMessages()` into `runSubagent()` | `src/lib/coding/subagents.ts:182` | Removes the 24K hard-cap pressure. |
| P1 | Scale subagent token limit by model context window | `src/lib/coding/subagents.ts:391` | Lets cloud models use their full context. |
| P1 | Wire hierarchical planner into the main loop (or delete it) | `src/components/CodingWindow/AgentChatPanel.tsx` | Stop maintaining dead code; use structured planning. |
| P1 | Implement checkpoint/rollback for main loop and subagents | `src/lib/coding/toolExecutor.ts`, `AgentChatPanel.tsx`, `subagents.ts` | Prevents half-finished edits on failure. |
| P2 | Add `search_codebase`, `find_symbol`, `get_callers`, `lsp` to explore/plan | `src/lib/coding/agents.ts:39,74` | Better research capability. |
| P2 | Increase explore `maxSteps` to 15–20 | `src/lib/coding/agents.ts:75` | 10 steps is too tight for large codebases. |
| P2 | Make `applyOutputLimit` configurable/raise cap | `src/lib/coding/agentConstants.ts:106` | Avoid hiding critical middle content. |
| P3 | Inject step budget into system prompts | `src/lib/coding/agents.ts`, `agentConstants.ts` | Enables self-pacing. |
| P4 | Extract headless `AgentRunner` from `AgentChatPanel.tsx` | `src/components/CodingWindow/AgentChatPanel.tsx` | Enables testing and headless evals. |
| P4 | Add eval baseline/results tracking | `evals/` | Objective quality measurement. |
| P4 | Consolidate `src/lib/coding` and `zcode/src/lib/coding` | both trees | Stop divergence. |

---

## Quick Verification Commands

```bash
# Component size and test coverage
wc -l src/components/CodingWindow/AgentChatPanel.tsx
find src/components -name "*.test.ts" | wc -l

# Planner usage
grep -R "executePlan\|executeHierarchicalPlan" src --include="*.tsx" --include="*.ts"

# Subagent context cap
grep -n "totalTokens > 24000" src/lib/coding/subagents.ts

# Compaction usage
grep -R "compactMessages(" src --include="*.ts" --include="*.tsx"

# Repo duplication
diff -rq src/lib/coding zcode/src/lib/coding | head -40

# Eval results
find evals -type f \( -name "*.json" -o -name "results*" -o -name "*score*" \)
```

---

## Conclusion

The original assessment correctly identified the most painful bottlenecks. The codebase is not just missing optimizations — several core features are either non-functional (plan agent), unused (hierarchical planner), or internally inconsistent (context budgeting). Fixing the P0/P1 items first will unlock the agent’s ability to handle large tasks reliably; the P4 structural items are prerequisites for safe ongoing iteration.
