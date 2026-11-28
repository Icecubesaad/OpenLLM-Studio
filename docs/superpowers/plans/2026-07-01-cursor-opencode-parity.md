# Cursor / OpenCode Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-LEVEL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring OpenLLM Studio's coding agent up to parity with Cursor/OpenCode by adding model-specific prompts, robust stuck-recovery, subagent model routing, a browser tool, and smarter exploration — while preserving the free-loop architecture we just shipped.

**Architecture:** Keep the single free agentic loop (no phases). Add a thin "agent runtime" layer that selects provider-specific prompts/tools, tracks doom-loop state, and routes subagents to cheaper or stronger models. New capabilities are exposed as additional tools and config files, not workflow gates.

**Tech Stack:** React/TypeScript frontend, Rust Tauri backend, Vite build, Vitest tests.

---

## Phase 1: Model-Specific Prompts & Tool Schemas

**Goal:** Send the right system prompt and tool set for each model family, matching OpenCode's provider-specific prompts and Cursor's per-model tooling.

**Files:**
- Create: `src/lib/coding/prompts/anthropic.txt`, `src/lib/coding/prompts/openai.txt`, `src/lib/coding/prompts/gemini.txt`, `src/lib/coding/prompts/local.txt`
- Modify: `src/lib/coding/agentConstants.ts`, `src/lib/coding/tools.ts`, `src/components/CodingWindow/AgentChatPanel.tsx`, `src/lib/coding/modelTiers.ts`
- Test: `src/lib/coding/agentConstants.test.ts`, `src/lib/coding/tools.test.ts`

### Task 1.1: Split SYSTEM_PROMPT into provider-specific files

- [ ] **Step 1: Create prompt directory and base Anthropic prompt**

  Create `src/lib/coding/prompts/anthropic.txt` starting from the current `SYSTEM_PROMPT` but tuned for Claude:
  - Strong XML / `<thinking>` conventions.
  - Explicit "call tools, never paste code in chat" rule.
  - One-line tool examples.

- [ ] **Step 2: Create OpenAI prompt**

  Create `src/lib/coding/prompts/openai.txt`:
  - Prefers concise function-call JSON.
  - Emphasizes `write_file` for overwrites and `apply_patch` for multi-hunk.

- [ ] **Step 3: Create Gemini prompt**

  Create `src/lib/coding/prompts/gemini.txt`:
  - Slightly more verbose examples because Gemini benefits from few-shot.
  - Avoids XML tags that confuse the model.

- [ ] **Step 4: Create local-model prompt**

  Create `src/lib/coding/prompts/local.txt`:
  - Very short, bullet-heavy prompt for small context windows.
  - Repeats "read before edit" and "one tool per step" rules.

- [ ] **Step 5: Add loader in agentConstants.ts**

  ```typescript
  export function getSystemPromptForModel(modelId: string): string {
    const provider = detectProvider(modelId);
    const prompts: Record<string, string> = {
      claude: ANTHROPIC_PROMPT,
      anthropic: ANTHROPIC_PROMPT,
      openai: OPENAI_PROMPT,
      gemini: GEMINI_PROMPT,
    };
    return prompts[provider] ?? LOCAL_PROMPT;
  }
  ```

- [ ] **Step 6: Replace hard-coded SYSTEM_PROMPT usage in AgentChatPanel.tsx**

  In `runAgentLoop`, replace `SYSTEM_PROMPT` with `getSystemPromptForModel(selectedModel)`.

- [ ] **Step 7: Tests**

  Run:
  ```bash
  npx vitest run src/lib/coding/agentConstants.test.ts src/lib/coding/tools.test.ts
  npx tsc --noEmit
  ```

---

## Phase 2: Post-Edit LSP Diagnostics Everywhere

**Goal:** After every file mutation, query LSP diagnostics and feed them back so the model self-corrects before running tests. Matches OpenCode's inline diagnostic reporting.

**Files:**
- Modify: `src/lib/coding/toolExecutor.ts`, `src/lib/coding/lsp/manager.ts` or `src/lib/coding/tauri.ts`
- Test: new `src/lib/coding/toolExecutor.lsp.test.ts` or extend existing tests

### Task 2.1: Run LSP diagnostics after every write/edit

- [ ] **Step 1: Add `getLintDiagnostics` to all mutation paths**

  In `toolExecutor.ts`, ensure `writeFile`, `editFile`, `applyPatch`, `batch_patch`, and `rename_path` call `this.getLintDiagnostics(relPath)` and include output in the result string.

- [ ] **Step 2: Report diagnostics on affected files for batch_patch**

  For `batch_patch`, collect diagnostics for each changed file, not just the first.

- [ ] **Step 3: Add a system nudge when diagnostics are non-empty**

  In `AgentChatPanel.tsx`, if a tool result contains `[lint diagnostics: ...]` with errors, append a system message:
  ```
  [SYSTEM: LSP diagnostics reported errors in the edited file. Fix them before running tests or calling attempt_completion.]
  ```

- [ ] **Step 4: Tests**

  Run:
  ```bash
  npx vitest run src/lib/coding/toolExecutor.test.ts
  npx tsc --noEmit
  ```

---

## Phase 3: Doom-Loop / Stuck Recovery

**Goal:** Detect when the model is spinning (repeated edits, repeated errors, repeated reads) and inject a recovery prompt. OpenCode has a `doom_loop` permission and recovery prompt; Cursor relies on model self-correction plus explicit modes.

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`, `src/lib/coding/agentConstants.ts`
- Test: `src/lib/coding/agentLoop.test.ts` (new)

### Task 3.1: Detect and recover from stuck loops

- [ ] **Step 1: Extend loop detector with severity score**

  Add a `stuckScore` that increments on:
  - Same `(tool, arg)` pair repeated ≥3 times.
  - `edit_file` failing with "search string not found" ≥2 times.
  - Consecutive text-only or error-only turns ≥3.

- [ ] **Step 2: Inject recovery system message**

  When `stuckScore > threshold`, push:
  ```
  [SYSTEM: You appear to be stuck. Stop repeating the same action. Pick ONE of these strategies:
  1. Read a different file that might contain the answer.
  2. Use run_command to inspect runtime behavior.
  3. Ask the user a clarifying question.
  4. Call attempt_completion if the task is genuinely done.]
  ```

- [ ] **Step 3: Surface stuck score in UI**

  Show a subtle "Agent may be stuck" indicator in the context bar when stuck score is high.

- [ ] **Step 4: Tests**

  Run:
  ```bash
  npx vitest run src/lib/coding/agentLoop.test.ts
  npx tsc --noEmit
  ```

---

## Phase 4: Custom Agents & Per-Task Model Routing

**Goal:** Let users define custom agents with custom prompts/permissions/models, and let the `task` tool route subagents to cheaper or stronger models. This is OpenCode's headline feature and a clearCursor differentiator (subagents in Agents Window).

**Files:**
- Create: `src/lib/coding/agentsConfig.ts`, `.openllm/agents/` directory support
- Modify: `src/lib/coding/tools.ts`, `src/lib/coding/subagents.ts`, `src/lib/coding/toolExecutor.ts`, `src/components/CodingWindow/AgentChatPanel.tsx`
- Test: new `src/lib/coding/agentsConfig.test.ts`, `src/lib/coding/subagents.test.ts`

### Task 4.1: Agent configuration layer

- [ ] **Step 1: Define agent config schema**

  ```typescript
  export interface AgentConfig {
    name: string;
    description: string;
    model?: string;           // optional override
    prompt?: string;          // system prompt override
    permissions: {
      edit: 'allow' | 'ask' | 'deny';
      bash: 'allow' | 'ask' | 'deny';
      web: 'allow' | 'ask' | 'deny';
      // ...
    };
  }
  ```

- [ ] **Step 2: Load `.openllm/agents/*.md` files**

  Similar to how AGENTS.md/CLAUDE.md are loaded, discover and parse agent definitions from `.openllm/agents/*.md` with YAML frontmatter.

- [ ] **Step 3: Add `agents` list to app store / executor**

  Expose `listAgents()` in `toolExecutor` so the `task` tool description can enumerate available agents.

### Task 4.2: Model routing for `task` tool

- [ ] **Step 4: Extend `task` tool parameters**

  Add optional `model` parameter to `task` tool definition:
  ```typescript
  model: {
    type: 'string',
    required: false,
    description: 'Optional model override for this subagent (e.g. "anthropic/claude-haiku-4"). Defaults to parent model.',
  }
  ```

- [ ] **Step 5: Pass model override into `runSubagent`**

  In `toolExecutor.ts` `case 'task'`, use `args.model ?? this.modelName` when calling `runSubagent`.

- [ ] **Step 6: Honor agent config permissions in subagent**

  When a custom agent is invoked, apply its `permissions` to the subagent's tool executor.

- [ ] **Step 7: Tests**

  Run:
  ```bash
  npx vitest run src/lib/coding/agentsConfig.test.ts src/lib/coding/subagents.test.ts
  npx tsc --noEmit
  ```

---

## Phase 5: Browser Tool

**Goal:** Add a browser automation tool so the agent can test UI, check deployed APIs, and scrape interactive pages. Cursor has native browser use; OpenCode supports it via MCP.

**Files:**
- Create: `src/lib/coding/browserTool.ts` (frontend wrapper around Tauri commands)
- Create/Modify: Rust Tauri commands in `src-tauri/src/web_commands.rs` or new `src-tauri/src/browser_commands.rs`
- Modify: `src/lib/coding/tools.ts`, `src/lib/coding/toolExecutor.ts`
- Test: new `src/lib/coding/browserTool.test.ts` (mocked)

### Task 5.1: Implement browser tool

- [ ] **Step 1: Add Tauri commands**

  Add commands: `browser_navigate`, `browser_click`, `browser_type`, `browser_read`, `browser_screenshot`. Use `headless_chrome` or similar Rust crate.

- [ ] **Step 2: Add frontend tool definitions**

  In `tools.ts`, add `browser_navigate`, `browser_click`, `browser_type`, `browser_read`, `browser_screenshot`.

- [ ] **Step 3: Wire into toolExecutor**

  In `toolExecutor.ts`, implement handlers that call Tauri commands.

- [ ] **Step 4: Add permission gate**

  Browser tool requires `browser: allow` or `ask` permission.

- [ ] **Step 5: Tests**

  Run:
  ```bash
  npx vitest run src/lib/coding/browserTool.test.ts
  npx tsc --noEmit
  ```

---

## Phase 6: Smarter Exploration / Codebase Index

**Goal:** Reduce the "read 9 files before acting" pattern. Build a lightweight codebase index once per workspace and inject a summary into the system prompt. Cursor does this via repo indexing; OpenCode relies on LSP + grep.

**Files:**
- Create: `src/lib/coding/codebaseIndex.ts`
- Modify: `src/lib/coding/projectDetector.ts`, `src/components/CodingWindow/AgentChatPanel.tsx`
- Test: new `src/lib/coding/codebaseIndex.test.ts`

### Task 6.1: Build and cache a codebase summary

- [ ] **Step 1: Generate file tree summary**

  Use `globSearch` to list source files and produce a compact map:
  ```
  src/lib/coding/agentState.ts — phase labels, no gating
  src/components/CodingWindow/AgentChatPanel.tsx — agent loop UI
  ```

- [ ] **Step 2: Extract top-level symbols via LSP**

  For each source file, use LSP `documentSymbol` to list exported functions/classes and include them in the index.

- [ ] **Step 3: Cache index per workspace**

  Cache in memory and refresh on file-watcher events.

- [ ] **Step 4: Inject index into system prompt**

  Add a short `[CODEBASE MAP]` block to the system prompt when available, with instructions:
  ```
  Use this map to find relevant files. Read 1-2 files, make a change, then verify. Avoid reading more than 3 files before acting.
  ```

- [ ] **Step 5: Tests**

  Run:
  ```bash
  npx vitest run src/lib/coding/codebaseIndex.test.ts
  npx tsc --noEmit
  ```

---

## Phase 7: UX / Agents Window Parity

**Goal:** Surface parallel agent sessions, better diff review, and automations. Lowest priority because core loop improvements matter more.

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`, `src/components/CodingWindow/DiffViewer.tsx`, `src/store/appStore.ts`

### Task 7.1: UI improvements

- [ ] **Step 1: Per-edit accept/reject in DiffViewer**
  Currently diffs are grouped. Add accept/reject per pending edit.

- [ ] **Step 2: Agent session tabs improvements**
  Allow renaming sessions, pinning, and parallel runs in separate tabs.

- [ ] **Step 3: Cost / token tracking**
  Track cumulative input/output tokens per session and display in context bar.

---

## Verification checklist for the whole plan

- [ ] `npm run build` passes after each phase.
- [ ] `npx tsc --noEmit` passes after each phase.
- [ ] `npx vitest run` passes for all modified/new tests.
- [ ] Manual smoke test: run the agent on a simple task (e.g., "add a route to the Express app") and verify it completes without phase errors and without excessive exploration.

## Recommended order

Start with **Phase 1** (model-specific prompts). It's the smallest change and will immediately improve tool-calling reliability for Claude vs GPT vs local models. Then **Phase 2** and **Phase 3** (diagnostics + stuck recovery). **Phase 4** (custom agents / model routing) is the biggest differentiator but also the most work. **Phase 5** (browser) and **Phase 6** (codebase index) are high-value follow-ups. **Phase 7** is polish.
