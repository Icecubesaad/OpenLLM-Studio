# Agentic Tab Scoping Refactor — Plan/Tasks Split + Chat-Scoped Command/Review State

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Unfuse the three overlapping planning systems (project plan.md, chat todowrite, live UI blob) and stop global command-history / pending-edits leak across chat switches — so the right sidebar feels coherent (chat work vs project setup).

**Architecture:**
- **Project-scoped** (persist disk/localStorage by `workspaceRoot`): rules, skills, memory, git, sources pins, *optional* `plan.md` design doc.
- **Chat-scoped** (persist via session transcript + optional session meta): todos (transcript-backed), command history, pending edits, auto-context reads.
- **Turn-scoped** (ephemeral, cleared aggressively): phase, streaming, live tool events, `agentTurnChanges`.

Concrete moves:
1. Split the single `livePlan: PlanState` into **two props** in the inspector: `chatTodos: PlanState | null` (session-scoped, transcript-derived) and `projectPlan: { markdown: string } | null` (disk file). `PlanPanel` = project plan.md only. `TasksPanel` = chat todos only.
2. Make `agentCommandHistory` a `Record<sessionId, CommandHistoryItem[]>` in the store, or clear it on session switch (start with clear-on-switch + cap 20 — minimal blast radius).
3. Clear `pendingAgentEdits` on session switch (today only `agentTurnChanges` is cleared; `pendingAgentEdits` survives).
4. Plan mode default: write chat-local plan (transcript card), NOT stomp project `plan.md`. Add explicit "Save as project plan" affordance.
5. Sources: keep project pins; do NOT auto-pin every `read_file`/`file` tool event into project sources — auto-reads stay chat-scoped (session meta, not localStorage project map).

**Tech Stack:** React/TypeScript, Zustand (`src/store/appStore.ts`), Vitest + @testing-library/react.

---

## Scope truth table (target state)

| Surface            | Scope  | Source                                                        |
|--------------------|--------|---------------------------------------------------------------|
| Plan panel         | Project| `plan.md` / `.openllm/plan.md` on disk (label "Project plan")|
| Tasks panel        | Chat   | `todosFromAgentMessages(session.messages)` via ToolExecutor   |
| Sources (pins)     | Project| localStorage map keyed by workspaceRoot                       |
| Auto context       | Chat   | session meta (not persisted to project pins)                  |
| Memory/Rules/Skills| Project| disk files                                                    |
| Git                | Project| `workspaceRoot` git status                                    |
| Review/pending     | Chat   | `pendingAgentEdits` keyed/cleared by session                  |
| Command output     | Chat   | `agentCommandHistory` keyed/cleared by session, cap 20        |
| Database           | Debug  | project (unchanged)                                           |
| Environment home   | Mixed  | shows project snapshot + chat badges (unchanged structurally) |

---

## Files likely to change

- `src/lib/coding/types.ts` — add `ChatTodoState` type alias; keep `InspectorView` (no new view types).
- `src/store/appStore.ts` — session-keyed command history + pending edits clear on switch.
- `src/components/AgentTab/AgentTab.tsx` — split `livePlan` into `chatTodos` + `projectPlan`; clear chat-scoped state on session switch; stop auto-pinning tool reads into project sources.
- `src/components/AgentTab/AgentInspector.tsx` — two props (`chatTodos`, `projectPlan`) instead of one `plan`; `EnvironmentPanel` reads both.
- `src/components/AgentTab/PlanPanel.tsx` — project plan.md ONLY; drop the `plan?.documentContent` fallback that fuses chat todos. Label "Project plan".
- `src/components/AgentTab/TasksPanel.tsx` — chat todos ONLY; drop `planRefreshKey` (not disk-driven); keep `plan` prop but rename to `chatTodos`.
- `src/components/CodingWindow/AgentChatPanel.tsx` — stop emitting `documentContent` in the chat-scoped `livePlanState`; emit separate `onChatTodosChange` (transcript) and `onProjectPlanChange` (only when chat writes plan.md explicitly).
- `src/components/CodingWindow/PlanMarkdownCard.tsx` — add "Save as project plan" action (calls `writeWorkspaceFile('plan.md', …)`).
- Tests: `src/components/AgentTab/AgentTab.test.tsx`, `PlanPanel` test (new), `TasksPanel` test (new), `src/components/CodingWindow/AgentChatPanel.test.tsx`.

---

## Task 1: Split PlanState type — chat todos vs project plan doc

**Objective:** Introduce a type-level separation so the two concepts can't be fused by accident.

**Files:**
- Modify: `src/lib/coding/agentRunner.ts` (export `ChatTodoState`, `ProjectPlanDoc`)
- Modify: `src/lib/coding/types.ts` (re-export)

**Step 1: Add types**

In `src/lib/coding/agentRunner.ts`, after the existing `PlanState` interface (around line 52-59), add:

```ts
/** Chat-scoped todo checklist for ONE session. Transcript-backed via todowrite. */
export interface ChatTodoState {
  goal?: string;
  steps: PlanStepState[];
  status?: 'active' | 'completed';
  /** Session id this todo list belongs to. */
  sessionId?: string;
}

/** Project-scoped plan document on disk (plan.md / .openllm/plan.md). Never carries chat todos. */
export interface ProjectPlanDoc {
  /** File path the doc was read from (workspace-relative). */
  path: string;
  /** Raw markdown content. */
  markdown: string;
  /** Title extracted from first H1, if any. */
  title?: string;
}
```

Keep `PlanState` as-is for backward compat (the runner still uses it internally) but new code uses `ChatTodoState` / `ProjectPlanDoc`.

**Step 2: Verify tsc**

Run: `npx tsc --noEmit`
Expected: 0 errors (types are additive).

**Step 3: Commit**

```bash
git add src/lib/coding/agentRunner.ts src/lib/coding/types.ts
git commit -m "refactor(agent): split PlanState into ChatTodoState + ProjectPlanDoc types"
```

---

## Task 2: PlanPanel — project plan.md ONLY (no chat todo fusion)

**Objective:** PlanPanel reads `plan.md` / `.openllm/plan.md` from disk and labels it "Project plan". Never falls back to `plan?.documentContent` (that was the fusion bug).

**Files:**
- Modify: `src/components/AgentTab/PlanPanel.tsx`

**Step 1: Rewrite PlanPanel to be disk-only**

Replace the `PlanPanelProps` interface and the effect so it ONLY reads from disk and never accepts a `plan` prop with `documentContent`:

```tsx
export interface PlanPanelProps {
  workspaceRoot: string;
  /** Bumped when the agent writes/edits plan.md so the panel re-reads. */
  planRefreshKey?: number;
}

const PLAN_CANDIDATES = ['plan.md', '.openllm/plan.md', 'PLAN.md'];

export function PlanPanel({ workspaceRoot, planRefreshKey }: PlanPanelProps) {
  const [doc, setDoc] = useState<{ path: string; markdown: string; title?: string } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      for (const file of PLAN_CANDIDATES) {
        try {
          const content = await readWorkspaceFile(file, workspaceRoot);
          if (cancelled) return;
          if (content && content.trim()) {
            const titleMatch = content.match(/^#\s+(.+)$/m);
            setDoc({ path: file, markdown: content, title: titleMatch?.[1]?.trim() });
            setLoading(false);
            return;
          }
        } catch { /* try next */ }
      }
      if (!cancelled) { setDoc(null); setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [workspaceRoot, planRefreshKey]);

  // ... loading / empty / content render
  // Empty state copy: "No project plan document. Create plan.md in your project root,
  //   or ask the agent in plan mode to save a plan."
  // Header shows "Project plan" label + the file path (doc.path).
}
```

Drop the `plan` prop entirely. Drop `parsePlanFromMarkdown` re-export if nothing else imports it — but `AgentChatPanel.tsx:247` imports it, so keep the export, just stop using it here.

**Step 2: Update call site in AgentInspector**

In `src/components/AgentTab/AgentInspector.tsx:375`, change:
```tsx
<PlanPanel workspaceRoot={workspaceRoot} planRefreshKey={planRefreshKey} plan={plan} />
```
to:
```tsx
<PlanPanel workspaceRoot={workspaceRoot} planRefreshKey={planRefreshKey} />
```

**Step 3: Verify build**

Run: `npx tsc --noEmit && npm run build`
Expected: 0 errors.

**Step 4: Commit**

```bash
git add src/components/AgentTab/PlanPanel.tsx src/components/AgentTab/AgentInspector.tsx
git commit -m "refactor(agent): PlanPanel reads project plan.md only — no chat-todo fusion"
```

---

## Task 3: TasksPanel — chat todos ONLY (rename prop, drop disk refresh)

**Objective:** TasksPanel renders transcript-backed todos for the active chat only. Drop `planRefreshKey` (not disk-driven) and `workspaceRoot` (not needed).

**Files:**
- Modify: `src/components/AgentTab/TasksPanel.tsx`
- Modify: `src/components/AgentTab/AgentInspector.tsx` (call site)

**Step 1: Rewrite TasksPanel props**

```tsx
import type { ChatTodoState } from '../../lib/coding/agentRunner';

export interface TasksPanelProps {
  /** Chat-scoped todos for the active session (transcript-derived). */
  chatTodos?: ChatTodoState | null;
  onToggleStep?: (index: number) => void;
}

export function TasksPanel({ chatTodos, onToggleStep }: TasksPanelProps) {
  const steps = chatTodos?.steps ?? [];
  const goal = chatTodos?.goal;
  const status = chatTodos?.status;
  // ... rest unchanged except remove workspaceRoot + planRefreshKey references
}
```

Empty state copy stays: "No tasks for this chat. When the agent uses todowrite, its checklist for this conversation appears here."

**Step 2: Update AgentInspector call site** (`AgentInspector.tsx:381`)

```tsx
<TasksPanel chatTodos={chatTodos} />
```

Add `chatTodos` to `AgentInspectorProps` (see Task 4).

**Step 3: Verify build**

Run: `npx tsc --noEmit`
Expected: 0 errors.

**Step 4: Commit**

```bash
git add src/components/AgentTab/TasksPanel.tsx src/components/AgentTab/AgentInspector.tsx
git commit -m "refactor(agent): TasksPanel renders chat-scoped todos only"
```

---

## Task 4: AgentInspector — two props (chatTodos + projectPlan) instead of one `plan`

**Objective:** The inspector receives `chatTodos` (chat-scoped, from session) and `projectPlanDoc` (project-scoped, from disk) as SEPARATE props. `EnvironmentPanel` shows both with distinct labels.

**Files:**
- Modify: `src/components/AgentTab/AgentInspector.tsx`

**Step 1: Replace `plan` prop with two**

In `AgentInspectorProps`:
```ts
// Remove:
//   plan?: PlanState | null;
// Add:
  /** Chat-scoped todos for the active session. */
  chatTodos?: ChatTodoState | null;
  /** Project plan document (plan.md) — null until disk-read resolves. */
  projectPlanDoc?: { path: string; markdown: string; title?: string } | null;
```

Pass `chatTodos` to `TasksPanel`, `projectPlanDoc` existence to `EnvironmentPanel` (just a boolean `hasProjectPlan`).

In `EnvironmentPanel`:
- "View agent plan" row → relabel to "Project plan" and show `hasProjectPlan ? 'md' : undefined` badge.
- "View tasks" row → badge from `chatTodos?.steps` instead of `plan?.steps`.

**Step 2: Update AgentTab to pass both** (see Task 5 for full wiring)

**Step 3: Verify build**

Run: `npx tsc --noEmit`
Expected: 0 errors.

**Step 4: Commit**

```bash
git add src/components/AgentTab/AgentInspector.tsx
git commit -m "refactor(agent): inspector takes chatTodos + projectPlanDoc as separate props"
```

---

## Task 5: AgentTab — split livePlan, clear chat state on switch, stop auto-pinning reads

**Objective:** AgentTab owns `chatTodos` (from `onChatTodosChange` callback) and a `projectPlanRefreshKey` (bumped when plan.md changes). On session/project switch, clear `chatTodos`, `commandHistory`, and `pendingEdits` (chat-scoped state). Stop auto-pinning `read_file`/`file` tool events into project sources.

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx`

**Step 5a: Split state**

Replace:
```tsx
const [livePlan, setLivePlan] = useState<PlanState | null>(null);
```
with:
```tsx
const [chatTodos, setChatTodos] = useState<ChatTodoState | null>(null);
// projectPlanRefreshKey replaces planRefreshKey's plan.md role; chat todo updates
// no longer bump it.
const [projectPlanRefreshKey, setProjectPlanRefreshKey] = useState(0);
```

In `handleToolEvent`, the `plan` branch:
```ts
} else if (event.type === 'plan') {
  // Agent wrote/edited plan.md — bump the PROJECT plan refresh, not chat todos.
  setProjectPlanRefreshKey((k) => k + 1);
  openInspector({ type: 'plan' });
}
```
The `edit` branch plan-file detection:
```ts
if (lower && planFiles.some((p) => lower.endsWith(p.toLowerCase()))) {
  setProjectPlanRefreshKey((k) => k + 1);
}
```

**Step 5b: Clear chat-scoped state on session/project switch**

In `handleSelectSession` (around line 650) and `handleSelectProject` (line 615), after `useAppStore.getState().clearAgentTurnChanges();`, add:
```ts
setChatTodos(null);
setCommandHistory([]);
setPendingEdits([]);
setCommandBadgeCount(0);
```

**Step 5c: Stop auto-pinning tool reads into project sources**

In `handleToolEvent`, the `contextFile` and `file` branches currently call `persistContextFor(workspaceRoot, [...contextFilesRef.current, event.path])` — that writes tool-read paths into the PROJECT sources map. Change these to track chat-scoped auto-context instead:

Add a new state:
```tsx
const [chatAutoContext, setChatAutoContext] = useState<string[]>([]);
const chatAutoContextRef = useRef<string[]>([]);
useEffect(() => { chatAutoContextRef.current = chatAutoContext; }, [chatAutoContext]);
```

In `contextFile` / `file` branches, replace `persistContextFor(...)` with:
```ts
if (event.path && isPinableContextFilePath(event.path) && !chatAutoContextRef.current.includes(event.path)) {
  setChatAutoContext((prev) => [...prev, event.path]);
}
```

Clear `chatAutoContext` on session switch too (Step 5b block).

**Note:** The Sources panel (project pins) is now ONLY populated by the user's explicit "Add file" action (`handleAddContextFile`), which still calls `persistContextFor`. Tool reads no longer pollute it.

**Step 5d: Wire AgentChatPanel callbacks**

In the `chatPanel` JSX (line 1109-1146), replace `onPlanUpdate={handlePlanUpdate}` with:
```tsx
onChatTodosChange={setChatTodos}
onProjectPlanChange={(doc) => { if (doc) setProjectPlanRefreshKey((k) => k + 1); }}
```

**Step 5e: Pass split props to AgentInspector** (line 1395-1424)

Replace `plan={livePlan}` with:
```tsx
chatTodos={chatTodos}
projectPlanDoc={null /* PlanPanel reads disk itself; inspector doesn't need to pass content */}
```
And `planRefreshKey={planRefreshKey}` → `planRefreshKey={projectPlanRefreshKey}`.

**Step 5f: Verify build + tests**

Run: `npx tsc --noEmit && npm run test -- --run`
Expected: existing tests may need updates (AgentTab.test.tsx references `livePlan`-adjacent behavior). Fix any breakage.

**Step 5g: Commit**

```bash
git add src/components/AgentTab/AgentTab.tsx
git commit -m "refactor(agent): split livePlan, clear chat state on switch, stop auto-pinning reads"
```

---

## Task 6: AgentChatPanel — emit separate chat-todos + project-plan signals

**Objective:** Stop fusing document markdown into `livePlanState`. Emit `onChatTodosChange` (transcript todos only) and `onProjectPlanChange` (only when THIS chat writes plan.md explicitly).

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx`

**Step 6a: Split callbacks**

Replace `onPlanUpdate?: (plan: PlanState | null) => void;` (line 227) with:
```ts
onChatTodosChange?: (todos: ChatTodoState | null) => void;
onProjectPlanChange?: (doc: { path: string; markdown: string; title?: string } | null) => void;
```

**Step 6b: Stop putting documentContent into livePlanState**

In the session-switch effect (line 1872-1878), change the `setLivePlanState((prev) => ({ ... documentContent: content ... }))` block to NOT merge document content into the chat-todo state. Instead, emit `onProjectPlanChange`:

```ts
if (chatMentionsPlan) {
  const content = await readWorkspaceFile('plan.md', workspaceRoot);
  if (cancelled || !content) return;
  const titleMatch = content.match(/^#\s+(.+)$/m);
  onProjectPlanChange?.({ path: 'plan.md', markdown: content, title: titleMatch?.[1]?.trim() });
}
```

Remove `currentPlanRef.current = generatePlan(...)` and `setLatestPlan(content)` from this path (they fused plan.md into chat state).

**Step 6c: Runner onPlanChange handler** (line 2768-2785)

The runner's `onPlanChange` callback receives a `PlanState` that may contain both `steps` (todos) and `documentContent` (plan.md). Split it:

```ts
onPlanChange: (plan) => {
  // Chat todos only — never carry documentContent into the chat-todo signal.
  setLivePlanState(plan ? { goal: plan.goal, steps: plan.steps, status: plan.status } : null);
  onChatTodosChange?.(plan ? { goal: plan.goal, steps: plan.steps, status: plan.status } : null);
  if (plan?.documentContent) {
    // Plan.md was written this turn — bump project plan refresh.
    onProjectPlanChange?.({ path: 'plan.md', markdown: plan.documentContent });
  }
}
```

**Step 6d: Update the effect at line 1165-1182**

This effect currently calls `onPlanUpdate` with either `livePlanState` or `parsePlanFromMarkdown(latestPlan)`. Replace with two emissions:

```ts
useEffect(() => {
  onChatTodosChange?.(livePlanState ? { goal: livePlanState.goal, steps: livePlanState.steps, status: livePlanState.status } : null);
}, [livePlanState, onChatTodosChange]);
```

Drop the `latestPlan` fallback that parsed plan.md into a PlanState (that was the fusion).

**Step 6e: Verify build + tests**

Run: `npx tsc --noEmit && npm run test -- --run`
Expected: fix any test breakage from the prop rename.

**Step 6f: Commit**

```bash
git add src/components/CodingWindow/AgentChatPanel.tsx
git commit -m "refactor(agent): emit chat-todos and project-plan as separate signals"
```

---

## Task 7: Plan mode default — chat-local plan, explicit "Save as project plan"

**Objective:** In plan mode, the agent writes a plan card in the transcript by default. Overwriting project `plan.md` requires an explicit user action ("Save as project plan" button on the PlanMarkdownCard).

**Files:**
- Modify: `src/lib/coding/agentConstants.ts` (`PLAN_PROMPT`)
- Modify: `src/components/CodingWindow/PlanMarkdownCard.tsx`

**Step 7a: Update PLAN_PROMPT**

In `src/lib/coding/agentConstants.ts`, update `PLAN_PROMPT` so the default is to present the plan in the chat (via `attempt_completion` summary or a `generate_plan` tool card), NOT `write_file "plan.md"`. Change:

```
3. Use write_file to save your plan to "plan.md" in the workspace root.
```
to:
```
3. Present the plan to the user via attempt_completion (the plan renders as a card
   in the chat). Do NOT write plan.md unless the user explicitly asks you to save
   it as a project plan document.
```

Keep the `## plan.md Format` section but relabel it "## Plan format (when user asks to save to plan.md)".

**Step 7b: Add "Save as project plan" button to PlanMarkdownCard**

In `src/components/CodingWindow/PlanMarkdownCard.tsx`, add a footer button:

```tsx
interface PlanMarkdownCardProps {
  content: string;
  status?: 'active' | 'completed';
  onClick?: () => void;
  onSaveAsProjectPlan?: () => void;  // NEW
}

// In render, add a small button row:
{onSaveAsProjectPlan && (
  <button
    onClick={(e) => { e.stopPropagation(); onSaveAsProjectPlan(); }}
    className="text-[11px] px-2 py-1 rounded-md bg-[rgba(193,95,60,0.12)] text-[#C15F3C] hover:bg-[rgba(193,95,60,0.20)]"
  >
    Save as project plan
  </button>
)}
```

Wire `onSaveAsProjectPlan` in AgentChatPanel where `PlanMarkdownCard` is rendered (line 4279-4296) to call `writeWorkspaceFile('plan.md', content, workspaceRoot)` then bump `onProjectPlanChange`.

**Step 7c: Verify build**

Run: `npx tsc --noEmit && npm run build`
Expected: 0 errors.

**Step 7d: Commit**

```bash
git add src/lib/coding/agentConstants.ts src/components/CodingWindow/PlanMarkdownCard.tsx src/components/CodingWindow/AgentChatPanel.tsx
git commit -m "feat(agent): plan mode writes chat-local plan by default; explicit save-to-plan.md"
```

---

## Task 8: Cap command history per chat (last 20)

**Objective:** Even after clearing on switch (Task 5b), cap the command history to the last 20 entries per chat to prevent unbounded growth during long sessions.

**Files:**
- Modify: `src/components/AgentTab/AgentTab.tsx` (handleToolEvent command branch)

**Step 8a: Cap in handleToolEvent**

In the `command` branch of `handleToolEvent` (line 510):

```ts
setCommandHistory((prev) => {
  const next = [...prev, newItem];
  return next.length > 20 ? next.slice(next.length - 20) : next;
});
```

**Step 8b: Verify**

Run: `npx tsc --noEmit && npm run test -- --run`
Expected: pass.

**Step 8c: Commit**

```bash
git add src/components/AgentTab/AgentTab.tsx
git commit -m "feat(agent): cap command history to last 20 per chat"
```

---

## Task 9: Update existing tests for new prop names

**Objective:** Fix any test breakage from the prop renames (`plan` → `chatTodos`/`projectPlanDoc`, `onPlanUpdate` → `onChatTodosChange`/`onProjectPlanChange`).

**Files:**
- Modify: `src/components/AgentTab/AgentTab.test.tsx`
- Modify: `src/components/AgentTab/AgentTab.projectDelete.test.tsx`
- Modify: `src/components/CodingWindow/AgentChatPanel.test.tsx`
- Modify: `src/components/AgentTab/PlanUpdateLoop.test.tsx`

**Step 9a: Run tests, fix breakage**

Run: `npm run test -- --run`
Fix every test that references the old `plan`/`onPlanUpdate` props. The store mocks in `AgentTab.test.tsx:33-45` already mock `setAgentCommandHistory` etc. — those don't change. The breakage will be in tests that render `<AgentInspector plan={...} />` or pass `onPlanUpdate`.

**Step 9b: Add new tests**

- `PlanPanel.test.tsx`: assert it reads `plan.md` from disk and does NOT accept a `plan` prop with `documentContent`.
- `TasksPanel.test.tsx`: assert it renders `chatTodos.steps` and shows empty state when null.
- Session-switch test in `AgentTab.test.tsx`: assert `commandHistory` and `pendingEdits` are cleared on `handleSelectSession`.

**Step 9c: Verify all tests pass**

Run: `npm run test -- --run`
Expected: all green.

**Step 9d: Commit**

```bash
git add src/components/AgentTab/ src/components/CodingWindow/AgentChatPanel.test.tsx
git commit -m "test(agent): update tests for plan/tasks split + chat-scoped state clearing"
```

---

## Verification (whole refactor)

1. `npx tsc --noEmit` — 0 errors
2. `npm run build` — succeeds
3. `npm run test -- --run` — all green
4. Manual (if possible): switch chats → command output + pending edits clear; Plan panel shows project plan.md; Tasks panel shows this chat's todos only; Sources panel only has user-pinned files.

## Risks / tradeoffs

- **Backward compat:** `PlanState` is kept as an alias so the runner internals don't break. New code uses `ChatTodoState`/`ProjectPlanDoc`.
- **Session-keyed command history (deferred):** Task 5b clears-on-switch instead of full session-keying. This is the minimal blast-radius fix. A future task can promote to `Record<sessionId, CommandHistoryItem[]>` if the user wants to switch back-and-forth without losing history.
- **Plan mode prompt change:** Changing `PLAN_PROMPT` affects agent behavior. If local models regress, the `generate_plan`/`update_plan` tool cards still render the plan in-chat — the only change is not auto-writing `plan.md`.
- **Auto-context (chat-scoped):** Task 5c tracks `chatAutoContext` in component state, not persisted. If the user switches chats and back, auto-context is lost. Acceptable per the spec ("turn/runtime UI").
