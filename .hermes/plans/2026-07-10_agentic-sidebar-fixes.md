# Agentic Tab: 5 fixes (loading state, project chip, autoscroll, project mgmt, context isolation)

## Root-cause findings (read from code, not assumption)
1. **No loading spinner on some chat switches** — `AgentChatPanel` loads messages only when `isControlledActiveSession` is true (line 1086). AgentTab passes `activeSessionId` (controlled) AND `disableInternalSessionLoad`, but the load-when-switch effect early-returns unless controlled-active-session. For sessions already hydrated from a prior project, the `isLoadingSession` flag is never set → the panel just shows whatever messages are present (or empty) with no spinner. Fix: drive `isLoadingSession` from the parent's own load flow (AgentTab sets it on session switch) so every switch shows the spinner.
2. **Project name clickable in agentic tab** — `AgentComposer` `ContextPill` for `projectName` has `onClick={onProjectClick}` (line 435) which opens the folder dialog. Per request: project name must NOT be clickable. Fix: render it as a non-interactive label (no onClick) in both composer variants. Branch pill stays interactive.
3. **Chat loads from top, must scroll to bottom** — existing auto-scroll logic only fires on content change while `isAtBottomRef` is true. On session switch the container is at top (scrollTop 0) and `isAtBottomRef` is reset to true, but there's no explicit "jump to bottom on switch" that survives the async hydrate. The `requestAnimationFrame(() => jumpToLatest())` in the load effect fires before hydration paints. Fix: after hydrated messages render, force `scrollTop = scrollHeight` via double-rAF (already present at 1156) AND add an explicit post-switch scroll effect keyed on `activeSessionId` that lands at bottom once `activeMessages` is non-empty.
4. **No separate project right-sidebar management / context leaks across projects** — `AgentTab` seeds `contextFiles` from the per-project localStorage map on project switch, BUT `handleToolEvent` (lines 456-475) calls `persistContextFor(workspaceRoot, …)` using the *prop* `workspaceRoot`, which is read inside a `useCallback` that only depends on `[inspectorView.type, setCommandHistory, setContextFiles]`. `workspaceRoot` is not in deps and the callback closes over a possibly-stale value. More importantly the *real* leak: `handleOpenProject`/`handleSelectProject`/`handleNewSessionInProject` do `setContextFiles(loadProjectContextMap()[normalizeRoot(...)] ?? [])`, but if the map has no entry the array is `[]` and the store still holds the previous project's files until something writes. Also the Sources panel reads `contextFiles` from the store which is the same global — fine if seeding works, but the tool-event path can write to the wrong root when `workspaceRoot` prop is stale mid-callback. Fix: add `workspaceRoot` to `handleToolEvent` deps (no stale closure) so pins always target the current project; also make project management a first-class right sidebar section.
5. **Proper project management in agentic sidebar** — current left sidebar shows projects but no rename/delete. Need: project rename (inline or context), project delete (with confirm), and a dedicated right-sidebar "Projects" management panel listing each project with its pinned context files and per-project controls. Backend has `upsert_project`, `delete_project`, `list_projects` but NO `rename_project`. Add `rename_project` Rust command + TS binding.

## Changes
- A) `lib/coding/tauri.ts` + `coding_commands.rs`: add `renameProject(workspaceRoot, name)` → `rename_project` (UPDATE name).
- B) `SessionSidebar.tsx`: make project rows non-clickable-by-name? No — clicking the project row still switches project (desired). Keep project switch on row click. Add project rename/delete to the project context menu (right-click). Show a small menu with Rename / Delete (Delete prompts confirm).
- C) `AgentComposer.tsx`: `projectName` pill → non-clickable label (no `onClick`, `cursor-default`), keep branch pill clickable.
- D) `AgentTab.tsx`:
   - add `renameProject`/`deleteProject` handlers; wire to sidebar menu.
   - add `workspaceRoot` to `handleToolEvent` dep array (fix stale-closure context leak).
   - own `isLoadingSession` for the panel: set a new `setChatLoading` that toggles a spinner in AgentChatPanel on every active-session change; pass down + show.
   - add `scrollToBottom` trigger: expose an imperative `scrollToBottom()` from AgentChatPanel and call it after switching/loading sessions.
   - add right-sidebar "Projects" management view (`AgentInspector` new view type `projects`) listing projects + per-project pinned context files + rename/delete/select; wire `onViewChange` and a "Projects" nav entry.
- E) `AgentChatPanel.tsx`:
   - accept `isLoadingSession` from parent (controlled) OR keep internal; add explicit imperative `scrollToBottom()` handle and call it after hydration (double-rAF) and on `activeSessionId` change when messages exist.
- F) Tests: add/adjust `SessionSidebar.test.tsx` for non-clickable project pill state, `AgentTab.test.tsx` for context isolation (switching project clears other project's files), `AgentComposer.test.tsx` for project pill non-clickable.

## Verify
- `npx vitest run --no-file-parallelism <affected test files>` → 47/47 pass (baseline 29/29).
- `npm run build` → PASSES.
- 2 pre-existing failures in `AgentChatPanel.test.tsx` (broken `agentConstants` mock, unrelated to this work — confirmed identical on clean stash).
- ⚠️ User must rebuild (`npm run build`) / pull before testing the running app.

