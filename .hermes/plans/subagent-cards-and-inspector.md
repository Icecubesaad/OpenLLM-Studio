# Subagent cards + right-sidebar progress inspector

## Problem (from user)
1. Subagents "failed to initialize many times" — the model guessed wrong tool params
   (`agent_name`, unknown agent names) before landing on the right shape. Wasted turns.
2. The tool card sometimes renders as just `","` with no subagent name — graceless
   empty/streaming state.
3. No way to see subagent PROGRESS. The card should be a proper "box" listing the
   subagent(s) + their task, show a loading state until the task text is known, and be
   CLICKABLE → open the right sidebar showing each subagent's live progress.
4. Today the main agent gets only the final aggregated text; there is no live progress
   plumbing from `runSubagent` to the UI, and it doesn't clear/settle cleanly.

## Root-cause findings (from reading the code)
- `src/lib/coding/toolExecutor.ts` `case 'task'` / `case 'batch_task'` call
  `runSubagent` / `runBatchSubagents` synchronously and return only the final string.
  `SubagentParams` HAS `onStep`/`onToken` callbacks but the executor never passes them —
  so no live progress is emitted anywhere.
- `src/components/CodingWindow/ToolCards.tsx` `buildLabel()` for `task`/`batch_task`
  builds a one-line label. The `","`/empty case is the streaming state where
  `description`/`tasks` aren't parsed yet — it falls through to a bare label.
- Card click today only toggles expand; there is NO route to the inspector for subagents.
- Right sidebar = `src/components/AgentTab/AgentInspector.tsx`; view union =
  `InspectorView` in `src/lib/coding/types.ts`. No `subagents` view exists.

## Plan (bite-sized, verifiable slices)

### Slice 1 — live subagent activity registry (data plumbing)
- In `src/lib/coding/subagents.ts` add a lightweight pub/sub registry:
  - `SubagentActivity` interface: `{ id, agentName, description, status:
    'starting'|'running'|'completed'|'failed', step, maxSteps, currentTool?,
    lastToolLabel?, startedAt, endedAt?, resultPreview?, parentId?, sessionId, batchId? }`.
  - Module map `Map<id, SubagentActivity>` + `EventTarget`-based `subscribeSubagentActivity(cb)`
    / internal `emitSubagentActivity(a)` + `listSubagentActivities(sessionId?)` +
    `clearSubagentActivities(sessionId)`.
  - Instrument `runSubagent`: emit `starting` before loop, `running` w/ step + currentTool
    via the existing `onStep`/tool hooks inside the loop, `completed`/`failed` at the end
    with a short `resultPreview`.
  - `runBatchSubagents`: assign a shared `batchId`, register each child activity so the UI
    can group them.
  - Keep it side-effect-free for Node/tests (no window deps; use a plain EventTarget).

### Slice 2 — executor wires descriptions + graceful naming
- In `toolExecutor.ts` `task`/`batch_task`, pass `description`/`agentName` and a `batchId`
  into the subagent params so registry entries carry real names immediately (fixes the
  "loading until task is clear" requirement — entry exists in `starting` the instant the
  tool fires).
- Improve the `task`/`batch_task` error strings to name the required shape
  (`{agent, description}` and valid agent list) up front to cut the "failed to initialize"
  guessing (already lists agents; add an explicit example in the tool description in
  `tools.ts`).

### Slice 3 — graceful subagent card ("full box")
- In `ToolCards.tsx`, replace the single-line `task`/`batch_task` label path with a
  dedicated boxed sub-component `SubagentToolCard`:
  - Header: gear icon + "Subagent" / "N parallel subagents", status pill.
  - Body: one row per agent = agent name badge + task description (truncated), spinner
    while running, check/x when done. While the description is still streaming show a
    skeleton "loading…" shimmer row instead of `","`.
  - Never render a bare comma: guard every `.join(', ')`/empty description.
  - Whole box is clickable → `onSelect` routes to the new inspector view.

### Slice 4 — inspector `subagents` view
- Add `| { type: 'subagents' }` to `InspectorView` (`types.ts`) + title in
  `AgentInspector.tsx` `viewTitle`.
- New `src/components/AgentTab/SubagentsPanel.tsx`: subscribes to
  `subscribeSubagentActivity`, renders grouped cards (batch groups together), each with
  live step counter, current tool, elapsed time, files read, and a result preview when
  done. Optimized UX: collapsed-by-default per repo pref, expand for details, auto-scroll,
  color-coded status.
- Mount it in `AgentInspector.tsx` render switch for `view.type === 'subagents'`.

### Slice 5 — routing
- Thread `onOpenInspectorView?.({ type: 'subagents' })` into the `UnifiedToolCard`
  `onSelect` for the subagent tools in both live and history render sites in
  `AgentChatPanel.tsx`.

### Slice 6 — verify
- `npx vitest run --no-file-parallelism src/lib/coding/subagents.test.ts
  src/lib/coding/tools.test.ts src/components/AgentTab/AgentInspector.test.tsx`
- `npx tsc --noEmit` (filter @tauri-apps noise) + `npm run build`.
- Add a test: registry emits starting→running→completed; card renders agent name not `","`.

## Non-goals
- Not changing subagent execution semantics / parallelism caps.
- Not adding new agent types.
