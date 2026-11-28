# Agentic Tab Gap Closure — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every identified gap in the Agentic Tab to reach Codex/Antigravity parity, including e2e test coverage.

**Architecture:** Backend SQLite reliability fixes + startup init; frontend state/inspector wiring; new skills/rules/memory panels; AgentRunner phase FSM, planner, recovery, and compaction improvements; e2e tests for critical flows.

**Tech Stack:** React + TypeScript frontend, Tauri (Rust) backend, SQLite, Playwright for e2e.

---

## Phase 1 — Database & Session Loading (Critical Foundation)

### Task 1.1: Move `ensure_agent_tables()` to app startup (Rust)

**Files:**
- Modify: `src-tauri/src/coding_commands.rs`
- Modify: `src-tauri/src/main.rs`

- [ ] **Step 1: Remove per-command table creation**

In `coding_commands.rs`, locate `ensure_agent_tables()` calls inside individual commands and remove them. Keep the function definition exported.

- [ ] **Step 2: Add startup database initialization**

In `main.rs`, add an `init_database()` function that calls `ensure_agent_tables()` once during Tauri startup.

- [ ] **Step 3: Add `PRAGMA busy_timeout`**

In `coding_commands.rs` connection setup, execute `PRAGMA busy_timeout = 5000;` after opening the connection.

- [ ] **Step 4: Compile-check Rust**

Run: `cargo check --manifest-path src-tauri/Cargo.toml`
Expected: no errors.

### Task 1.2: Serialize session loading (Frontend)

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Replace `Promise.allSettled` with sequential loop**

In `loadProjectsAndSessions`, iterate `for...of` over `dbProjects` and call `listAgentSessions` one project at a time, awaiting each result.

- [ ] **Step 2: Preserve fetched sessions in map**

Populate `sessionsMap` sequentially as before.

### Task 1.3: Merge fetched sessions with local state

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Implement merge strategy**

When `loadProjectsAndSessions` resolves, merge DB results with existing `projectSessions` state: keep local sessions not present in the DB result.

### Task 1.4: Persist inspector width

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Load persisted width**

Initialize `inspectorWidth` from `localStorage.getItem('openllm:inspectorWidth')` (default 300).

- [ ] **Step 2: Persist on resize end**

On `onPointerUp` of the resizer, save the new width to `localStorage`.

---

## Phase 2 — Right Sidebar: Wire Up Broken Panels

### Task 2.1: Wire Up Sources Panel

**Files:**
- Modify: `src/components/AgentTab/AgentInspector.tsx`
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Add props to AgentInspector**

Add `contextFiles?: string[]` and `onRemoveContextFile?: (path: string) => void` to `AgentInspectorProps`.

- [ ] **Step 2: Implement SourcesPanel list**

Render each context file with file icon, basename, and remove button. Clicking a row navigates to `onViewChange({ type: 'file', path })`.

- [ ] **Step 3: Pass props from AgentTab**

In `AgentTab.tsx`, pass `contextFiles` and `onRemoveContextFile` to `<AgentInspector>`.

### Task 2.2: Live-Reload Plan Panel

**Files:**
- Modify: `src/components/AgentTab/AgentInspector.tsx`
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Add plan refresh key prop**

Add `planRefreshKey?: number` to `AgentInspectorProps` and pass to `PlanPanel`.

- [ ] **Step 2: Trigger refresh on plan edits**

In `AgentTab.tsx`, increment `planRefreshKey` in `handleToolEvent` for `write_file`/`edit_file` targeting `plan.md`, `task.md`, `TODO.md`, or `.openllm/plan.md`.

### Task 2.3: Fix Review Panel Dead Buttons

**Files:**
- Modify: `src/components/AgentTab/AgentInspector.tsx`
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Add callback props to ReviewPanel**

Add `onAcceptAll?: () => void` and `onRejectAll?: () => void` to `ReviewPanel` props.

- [ ] **Step 2: Wire buttons**

Wire "Undo all" to `onRejectAll`, "Refresh" to re-fetch pending edits or `onViewChange({ type: 'review' })`. Hide/remove "Settings".

- [ ] **Step 3: Implement handlers in AgentTab**

Create `handleAcceptAllEdits` and `handleRejectAllEdits` delegating to `agentPanelRef.current`.

### Task 2.4: Non-Disruptive Event Routing

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`
- Modify: `src/components/AgentTab/AgentInspector.tsx`

- [ ] **Step 1: Add badge state**

Add state variables `hasPendingCommandOutput`, `hasNewEdits`.

- [ ] **Step 2: Guard view switching**

In `handleToolEvent`, if user is in `git`, `plan`, or `sources` view, set badges instead of switching. If in `environment` or `command`, auto-switch as before.

- [ ] **Step 3: Render badges**

In `EnvironmentPanel`, render dot badges on "Changes" and "Sources" rows.

### Task 2.5: Command History

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`
- Modify: `src/components/AgentTab/AgentInspector.tsx`

- [ ] **Step 1: Convert command state to array**

Replace single command view state with `commandHistory: Array<{ command: string; output: string; timestamp: number }>`, capped at 20 entries.

- [ ] **Step 2: Render command history list**

Show latest expanded, older collapsed, with timestamps.

---

## Phase 3 — Git Integration

### Task 3.1: Per-File Diff Viewing

**Files:**
- Modify: `src/components/AgentTab/GitStatusCard.tsx`
- Modify: `src/components/AgentTab/AgentInspector.tsx` (if needed)

- [ ] **Step 1: Make file entries clickable**

Add `onViewDiff?: (path: string, diffContent: string) => void` prop.

- [ ] **Step 2: Compute diff on click**

Run `git diff -- <path>` (or `git diff --cached -- <path>` for staged) and call `onViewDiff`.

### Task 3.2: Auto-Refresh on Agent Edits

**Files:**
- Modify: `src/components/AgentTab/GitStatusCard.tsx`
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Accept refresh key**

Add `refreshKey?: number` prop to `GitStatusCard` and add to `useEffect` deps.

- [ ] **Step 2: Increment key**

In `AgentTab.tsx`, add `gitRefreshKey` state and increment on `edit` events and `handleEditsUpdate`.

### Task 3.3: Branch Creation

**Files:**
- Modify: `src/components/AgentTab/GitStatusCard.tsx`

- [ ] **Step 1: Add "New branch" button**

Add button at bottom of branch dropdown.

- [ ] **Step 2: Inline branch creation**

On click, show inline text input. On submit, run `git checkout -b <name>` and refresh branch list.

---

## Phase 4 — Context, Skills & Memory UI

### Task 4.1: Skills Panel

**Files:**
- Create: `src/components/AgentTab/SkillsPanel.tsx`
- Modify: `src/components/AgentTab/AgentInspector.tsx`

- [ ] **Step 1: Create SkillsPanel component**

Call `discoverSkills({ workspaceRoot })`, render cards with name/description/path. Click opens skill markdown. Toggle enables/disables skill.

- [ ] **Step 2: Add skills view to inspector**

Add `skills` to `InspectorView`, add "Skills" row in `EnvironmentPanel`, render `<SkillsPanel>`.

### Task 4.2: Rules Viewer

**Files:**
- Modify: `src/components/AgentTab/AgentInspector.tsx`

- [ ] **Step 1: Add rules view**

Add `rules` view type, "Rules" row in `EnvironmentPanel`.

- [ ] **Step 2: Implement RulesPanel**

Read `AGENTS.md` / `CLAUDE.md` via `readWorkspaceFile`, render styled markdown, read-only with "Open in editor" link.

### Task 4.3: Memory Viewer

**Files:**
- Create: `src/components/AgentTab/MemoryPanel.tsx`
- Modify: `src/components/AgentTab/AgentInspector.tsx`

- [ ] **Step 1: Create MemoryPanel**

Read `.openllm/memory.md`, parse `## Memory Entry` blocks, render cards with tags/preview/delete button. Delete rewrites file without the block.

- [ ] **Step 2: Add memory view**

Add `memory` view type and "Memory" row in `EnvironmentPanel`.

### Task 4.4: Expand @ Mentions

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`

- [ ] **Step 1: Folder mentions**

Typing `@src/` shows directories; selecting injects a 2-level tree listing.

- [ ] **Step 2: Symbol mentions**

Typing `@#functionName` triggers LSP symbol search; selecting injects function definition.

- [ ] **Step 3: Update resolveMentions**

Handle folder and symbol mention types in addition to files.

---

## Phase 5 — Agent Execution Engine Improvements

### Task 5.1: Activate Phase State Machine

**Files:**
- Modify: `src/lib/coding/agentRunner.ts`

- [ ] **Step 1: Mutate currentPhase**

Start in `explore`. Transition to `plan` on plan file writes, `build` on source code writes/edits, `verify` on test/build commands after edits.

- [ ] **Step 2: Emit phase changes**

Call `callbacks.onPhase(phase)` when phase changes.

### Task 5.2: Wire Up Stateful Planner

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`
- Modify: `src/lib/coding/planner.ts` (if needed)

- [ ] **Step 1: Parse plan into steps**

On "Build from Plan", use `generatePlan()` to parse plan markdown into `PlanStep` objects.

- [ ] **Step 2: Execute steps sequentially**

Call `handleSend` per step with prompt: `"Execute step N: <description>. Do not proceed to the next step."`.

- [ ] **Step 3: Update plan checkboxes**

After each step, rewrite plan file checkbox from `[ ]` to `[x]`.

- [ ] **Step 4: Handle step failure**

On failure, pause and ask user to retry/skip/replan.

### Task 5.3: Smarter Tool Failure Recovery

**Files:**
- Modify: `src/lib/coding/agentRunner.ts`

- [ ] **Step 1: Inject recovery prompt**

Instead of aborting after 3 consecutive failures, add a recovery message asking agent to re-read the target file and retry.

- [ ] **Step 2: Detect loops**

If same tool + same args repeats 3 times, force `read_file` of the target first, then retry.

### Task 5.4: Token Compaction Improvement

**Files:**
- Modify: `src/lib/coding/agentRunner.ts`

- [ ] **Step 1: Sliding window compaction**

Always keep system messages + last 6 conversation turns. Summarize only older messages beyond token budget. Preserve tool results from last 3 turns.

---

## Phase 6 — UX Polish & Final Wiring

### Task 6.1: Composer Cleanup

**Files:**
- Modify: `src/components/AgentTab/AgentComposer.tsx`

- [ ] **Step 1: Inline variant styling**

Ensure inline composer (when `hasMessages` true) has no borders/background on textarea wrapper.

- [ ] **Step 2: Remove residual control row**

Remove any control row elements that render after first message.

### Task 6.2: Tool Card Accordion State

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`

- [ ] **Step 1: Default collapsed for historical**

Collapsible tool cards default collapsed for historical messages, expanded for latest/streaming.

### Task 6.3: Agent Phase Indicator

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Add phase indicator**

Small animated dot + label in top header bar next to model selector: Exploring, Planning, Building, Verifying.

### Task 6.4: Session Search

**Files:**
- Modify: `src/components/AgentTab/SessionSidebar.tsx`

- [ ] **Step 1: Add search input**

Search input at top of sidebar filters sessions by title in real-time.

---

## Phase 7 — e2e Tests

### Task 7.1: Set up / extend e2e test harness

**Files:**
- Create/Modify: existing e2e directory (TBD after checking `package.json`)

- [ ] **Step 1: Identify e2e framework**

Check `package.json` for Playwright or other e2e tooling.

- [ ] **Step 2: Add helper to launch app**

Create/reuse helper that starts the Tauri app in test mode.

### Task 7.2: Cover Phase 1 flows

- [ ] **Step 1: Test projects and sessions load**

Create a project, verify sessions appear in sidebar.

- [ ] **Step 2: Test new chat persistence**

Create new chat, verify it doesn't disappear after load.

- [ ] **Step 3: Test inspector width persistence**

Resize inspector, reload, verify width restored.

### Task 7.3: Cover Phase 2–3 flows

- [ ] **Step 1: Test sources panel**

Trigger read_file tool, verify file appears in Sources panel.

- [ ] **Step 2: Test plan auto-refresh**

Write plan.md, verify PlanPanel reflects new content.

- [ ] **Step 3: Test git diff view**

Modify a file, click it in GitStatusCard, verify diff shown.

### Task 7.4: Cover Phase 4–6 flows

- [ ] **Step 1: Test skills/rules/memory views**

Navigate to each panel, verify content loads.

- [ ] **Step 2: Test phase indicator**

Run agent, verify phase indicator transitions.

- [ ] **Step 3: Test session search**

Type in search, verify filtering works.

---

## Verification

- [ ] Rust compiles: `cargo check --manifest-path src-tauri/Cargo.toml`
- [ ] Frontend type-checks: `npx tsc --noEmit` (or project-specific command)
- [ ] e2e tests pass: project-specific e2e command
- [ ] Dev smoke: `npm run dev` launches and Agentic Tab loads
