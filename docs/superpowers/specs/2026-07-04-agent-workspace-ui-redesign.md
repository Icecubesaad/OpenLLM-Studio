# Agent Workspace UI Redesign

## Goal
Redesign the agentic workspace so it feels like a first-class part of the application: a cleaner sidebar, app-level tab switching in the title bar, richer tool cards, and an in-app right-side inspector that shows diffs/file contents instead of redirecting to the editor tab.

## Acceptance Criteria

1. **Sidebar is chat-history only.** The model selector and agent mode are removed from `SessionSidebar`.
2. **Title bar hosts Editor/Agent tabs.** `CustomTitleBar` renders the tab switch inside the coding workspace only; other pages keep the existing title bar.
3. **Model and mode live in the composer.** `AgentComposer` contains the model selector and `plan/build/auto` mode pills.
4. **Persistent right inspector panel.** Agent workspace uses a three-column layout with a fixed-width right panel.
5. **Default inspector state is a git card.** When no tool/file is selected, the right panel shows branch, changed files, commit message input, and Commit/Push actions.
6. **Tool cards open the inspector.** Clicking a tool card (read/write/edit/search/command) shows file contents, diff, or command output in the right panel instead of switching to the editor tab.
7. **Chat switching works.** Creating a new chat or selecting a different session correctly updates the active chat view.
8. **Tool cards are visually improved.** Each card shows a clear icon, action verb, filename, status badge, and relevant metadata (line counts, command preview).
9. **`AgentTopBar` is removed.** Its responsibilities move to the title bar and the chat-area header.
10. **TypeScript compiles.** `node ./node_modules/typescript/bin/tsc --noEmit` passes after all changes.

## Design

### Layout

```
┌──────────────────────────────────────────────────────────────────────┐
│  OpenLLM Studio    [Editor] [Agent]                        ─ □ ✕    │  CustomTitleBar (coding workspace only)
├──────────┬──────────────────────────────────────────┬────────────────┤
│          │                                          │                │
│ Sidebar  │   Chat messages                          │  Inspector     │
│          │                                          │  Panel         │
│ - project│                                          │                │
│ - new    │   Thinking...                            │  Git /         │
│ - chats  │   User: ...                              │  File /        │
│          │   Assistant: ...                         │  Diff /        │
│          │   [tool cards]                           │  Command       │
│          │                                          │                │
│          │                                          │                │
├──────────┴──────────────────────────────────────────┴────────────────┤
│  [Model ▼]  [plan] [build] [auto]   [input]                [Send/Stop]│  AgentComposer
└──────────────────────────────────────────────────────────────────────┘
```

### Components

#### `CustomTitleBar`
- Add an optional `center`/`children` prop for contextual center content.
- In `CodingWindow`, render the Editor/Agent tab switch as the center content.
- Keep `data-tauri-drag-region` only on the non-interactive outer areas so tabs remain clickable.
- Other pages pass nothing and keep the current logo + update badge + window controls.

#### `CodingWindow` tab switch
- Move the existing Editor/Agent pill switch from inside `CodingWindow` body into the title bar.
- Remove the inline tab chrome that currently sits below the title bar.

#### `AgentTab`
- Layout changes to three columns:
  1. `SessionSidebar` (left, 260px).
  2. Chat column: `AgentWorkspace` (center, fluid).
  3. New `AgentInspector` panel (right, 340px, persistent).
- Remove the embedded `AgentTopBar`.
- Pass `activeSessionId` and an `onSelectSession`-style callback into `AgentChatPanel` so the panel reflects external session changes.
- Lift the tool/diff selection state: `selectedToolId` / `selectedFilePath` managed in `AgentTab`, passed to `AgentInspector`.

#### `SessionSidebar`
- Remove the mode selector section.
- Remove the model selector section.
- Keep project header, Open/New project buttons, New chat button, and session list.

#### `AgentComposer`
- Add a model selector dropdown to the left of the input.
- Keep the existing `plan/build/auto` mode pills.
- Ensure the input still auto-resizes and Send/Stop work as before.

#### `AgentChatPanel`
- Accept `activeSessionId` as a prop and sync internal state with it (fix chat-switch bug).
- On external session change, load messages for that session and reset streaming/executing-tools state.
- Add `onToolSelect` callback prop invoked when a user clicks a tool card.
- Stop calling `onFileSelect` on tool-card clicks (this currently switches to the editor tab).
- Keep rendering `UnifiedToolCard` and `CommandRunCard`; their `onOpenFile` prop becomes `onSelect`.

#### `UnifiedToolCard` / `CommandRunCard`
- Make the whole card clickable with hover and active states.
- Show a status icon/color consistent with the action.
- Display concise metadata: `+n -m` for edits, `n lines` for reads, command preview for `run_command`.
- Active/selected state matches the inspector selection.

#### `AgentInspector` (new)
- Fixed-width panel on the right side of `AgentTab`.
- Receives a `view` prop:
  - `'git'`: render `GitStatusCard`.
  - `'file'`: render file path + read-only code viewer.
  - `'diff'`: render `DiffViewer` with Accept/Reject for pending edits.
  - `'command'`: render command + scrollable output.
- Includes a close/reset button to return to the git card.

#### `GitStatusCard` (new)
- Rounded card matching the panel background.
- Shows current branch, number of changed files, commit message input, **Commit** and **Push** buttons.
- Uses existing git Tauri commands if available; otherwise shows placeholder state.

### Data Flow

1. User clicks a tool card in `AgentChatPanel`.
2. `AgentChatPanel` calls `onToolSelect({ type, path, editId, args })`.
3. `AgentTab` sets the inspector view and passes it to `AgentInspector`.
4. `AgentInspector` loads the file content or diff via existing Tauri helpers.
5. For pending edits, Accept/Reject call the existing `onAcceptEdit`/`onRejectEdit` handlers from `AgentTab`.

### State Fixes

- `AgentChatPanel` currently owns `activeSessionId` independently. This causes new/switched chats to appear stale.
- Solution: `AgentTab` owns `activeSessionId` and passes it down as a prop. `AgentChatPanel` uses it in a controlled fashion:
  - When the prop changes, reset `activeSessionId` internally, load messages, and clear `executingTools` / `showDiff`.
  - Keep `createNewSession`, `deleteSession`, `renameSession` callbacks but notify the parent via `onSessionChange` after creation so `AgentTab` can update its own list.

### Files to Modify

- `src/components/CustomTitleBar.tsx`
- `src/components/CodingWindow/CodingWindow.tsx`
- `src/components/AgentTab/AgentTab.tsx`
- `src/components/AgentTab/SessionSidebar.tsx`
- `src/components/AgentTab/AgentComposer.tsx`
- `src/components/AgentTab/AgentTopBar.tsx` (remove or deprecate)
- `src/components/CodingWindow/AgentChatPanel.tsx`
- `src/components/CodingWindow/UnifiedToolCard.tsx` (or inline tool-card component)
- `src/components/CodingWindow/CommandRunCard.tsx` (or inline)
- `src/components/AgentTab/AgentInspector.tsx` (new)
- `src/components/AgentTab/GitStatusCard.tsx` (new)

### Verification

- `node ./node_modules/typescript/bin/tsc --noEmit` exits 0.
- `npm run tauri dev` (once disk space allows) compiles and the agent workspace renders with the new layout.
- Manual checks:
  - Sidebar no longer shows model/mode.
  - Title bar shows Editor/Agent tabs in the coding workspace.
  - Composer shows model selector and mode pills.
  - Right panel shows git card by default.
  - Clicking a tool card opens the right panel without switching to the editor tab.
  - Creating and switching chats updates the active chat content.

## Out of Scope

- Drag-to-resize the inspector panel.
- Full git commit/push implementation if backend helpers are not already available.
- Redesign of the editor tab itself.
- OS-level title bar changes outside the React `CustomTitleBar` component.
