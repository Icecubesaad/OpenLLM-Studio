# OpenLLM Studio — Two-Tab Coding Window Redesign

**Goal:** Replace the current side-by-side "editor + agent panel" layout with a clean two-tab workspace that switches the **entire screen**:
- **Editor tab** — the existing OpenLLM coding IDE (file explorer + Monaco + tabs + terminal).
- **Agent tab** — a new Codex-inspired, chat-first agent workspace.

**Motivation:** The current layout splits attention horizontally. Codex app treats the agent as a first-class, full-screen mode: a thread list on the left, the conversation in the center, and a minimal composer anchored at the bottom. This is the pattern we’re matching.

---

## 1. Codex App Visual Reference

From OpenAI’s Codex app (introduced Feb 2026):

- **Full-screen chat mode.** The agent is not a side panel; it is the main workspace.
- **Left sidebar:** projects → threads → tasks. Active thread highlighted with subtle contrast.
- **Center:** conversation feed, clean typography, generous padding, code blocks with syntax highlighting.
- **Bottom:** a large, rounded composer input bar with attachment, mode, and send controls.
- **Top bar:** project name / thread title, plus action buttons (terminal, browser, settings, pop-out).
- **Minimal chrome:** no breadcrumbs, no file tabs, no activity bar in chat mode.
- **Drawer surfaces:** diff review, terminal, and artifacts slide in from the bottom or right when needed.
- **Color palette:** very dark background (`#0d0d0d`–`#111111`), near-white text, subtle grays, small accent color for active states.

---

## 2. Proposed Layout

### Global Tab Switcher

A persistent tab bar sits at the very top of the app window (or just below the custom title bar). It switches the **entire screen** between Editor and Agent.

```
┌──────────────────────────────────────────────────────────────────┐
│  OpenLLM Studio                                 [ Editor | Agent ]│
└──────────────────────────────────────────────────────────────────┘
```

- **Editor** — active by default when a file is being edited.
- **Agent** — active by default when the user starts/resumes a chat session.
- Keyboard shortcuts: `Ctrl+1` (Editor), `Ctrl+2` (Agent).
- Persist last active tab per project in `localStorage`.

### Editor Tab (existing behavior)

The current `CodingWindow` becomes the Editor tab unchanged:

```
┌──────────────────────────────────────────────────────────────────┐
│ Activity │ File Explorer │ Editor tabs + Monaco + terminal       │
│ Bar      │ (resizable)   │ (main area)                           │
└──────────────────────────────────────────────────────────────────┘
```

### Agent Tab (new)

A new full-screen Codex-style chat workspace:

```
┌──────────────────────────────────────────────────────────────────┐
│ Project: my-app                       [term] [browser] [settings]│
├──────────┬───────────────────────────────────────────────────────┤
│          │                                                       │
│ Sessions │  Chat message feed (scrollable)                       │
│ (left)   │                                                       │
│          │  ┌─────────────────────────────────────────────────┐  │
│ • sess 1 │  │ User: add a login page                            │  │
│ • sess 2 │  │ Agent: I'll create the components...              │  │
│          │  │ [code block]                                      │  │
│          │  └─────────────────────────────────────────────────┘  │
│          │                                                       │
│          ├───────────────────────────────────────────────────────┤
│          │  [Plan] [Build] [Auto]  ┌─────────────────────────┐   │
│          │  model: qwen2.5-3b      │ Type a task...          │   │
│          │                         └─────────────────────────┘   │
└──────────┴───────────────────────────────────────────────────────┘
```

---

## 3. Agent Tab Specification

### 3.1 Top Bar

- **Left:** project name + folder path (truncated).
- **Center:** current thread title (editable).
- **Right:** icon buttons for Terminal, MCP, Settings, Pop-out thread.
- No file tabs, no breadcrumbs.

### 3.2 Left Sidebar — Session List

Width: ~260 px, resizable/collapsible.

Sections:
1. **Project header** — name + "New chat" button.
2. **Mode selector** — Plan / Build / Auto pills.
3. **Model selector** — current model badge, click to open model picker.
4. **Session list** — scrollable list of agent sessions for this project.
   - Active session highlighted.
   - Each item shows session title + last message preview + timestamp.
   - Context menu: rename, delete, archive.

### 3.3 Main Chat Area

- Full-width message feed with max-width container (~900 px) centered for readability.
- Warm dark background (`#141413`) consistent with editor.
- User messages right-aligned, agent messages left-aligned.
- Code blocks rendered with syntax highlighting (reuse existing `MarkdownMessage`).
- Inline tool cards (read/write/edit/run_command) from existing `AgentChatPanel`.
- Pending edits shown as a compact bottom sheet or inline review card.

### 3.4 Composer (Input Bar)

Fixed at bottom, full width, with generous padding.

```
┌─────────────────────────────────────────────────────────────────┐
│  [Plan] [Build] [Auto]  ┌────────────────────────────────────┐ │
│  model badge            │  Add a task or ask a question...   │ │
│                         │  [attach] [send]                   │ │
│                         └────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

- Rounded input container (`rounded-2xl`), subtle border, focus ring in accent color.
- Placeholder: "What should the agent do?"
- Left of input: mode pills (Plan / Build / Auto).
- Right of input: attach button (files/images), send button.
- Below input: context bar (token usage, active file @ mention, selection size) — reuse existing `ContextStatusBar`.

### 3.5 Drawers / Overlays

- **Terminal drawer** — slides up from bottom, same as Editor tab.
- **Diff review panel** — slides in from right when a pending edit is selected.
- **MCP / Settings** — can reuse existing `McpPage` / `ConfigPanel` as full-page overlays.

---

## 4. Component Changes

### New Components

| File | Responsibility |
|------|----------------|
| `src/components/AgentTab/AgentTab.tsx` | Top-level container for Agent tab. |
| `src/components/AgentTab/AgentTopBar.tsx` | Project title, thread title, action icons. |
| `src/components/AgentTab/SessionSidebar.tsx` | Session list + mode/model selectors. |
| `src/components/AgentTab/AgentComposer.tsx` | Bottom input bar with mode pills. |
| `src/components/AgentTab/AgentWorkspace.tsx` | Chat feed wrapper. |

### Modified Components

| File | Change |
|------|--------|
| `src/components/CodingWindow/CodingWindow.tsx` | Wrap current content as Editor tab; add global tab switcher; render `AgentTab` when active tab is agent. |
| `src/components/CodingWindow/AgentChatPanel.tsx` | Extract chat feed + composer into reusable pieces; add `minimal` prop to hide internal project/session chrome. |
| `src/components/CodingWindow/ChatSessionTabs.tsx` | Move session tab logic into `SessionSidebar`. |
| `src/store/appStore.ts` | Persist `lastActiveTab` per workspace root. |

### Reused Components

- `MarkdownMessage`, `MessageBubble`, `MessageList` for chat rendering.
- `PendingEditsList`, `DiffViewer` for review.
- `TerminalPanel` for terminal drawer.
- `ContextStatusBar` for token/context info.

---

## 5. Visual Design Tokens

Keep OpenLLM’s existing warm dark theme but make the Agent tab feel more spacious:

- Background: `#141413` (same as editor).
- Sidebar background: `#1a1a18`.
- Composer background: `#1a1a18` with border `rgba(250,249,245,0.08)`.
- Accent: `#C15F3C`.
- Text primary: `#faf9f5`.
- Text secondary: `#a09d96`.
- Message bubble user: `#C15F3C` / `#a84e2f`.
- Message bubble agent: `#1f1e1b`.
- Border radius: `rounded-2xl` for composer, `rounded-xl` for cards.
- Shadows: very subtle, `shadow-[0_4px_24px_-8px_rgba(0,0,0,0.4)]`.

---

## 6. Implementation Plan

### Task 1: Add global tab state

**Files:**
- `src/components/CodingWindow/CodingWindow.tsx`
- `src/store/appStore.ts`

Steps:
1. Add `activeMainTab: 'editor' | 'agent'` to store + persistence.
2. Render a top tab bar with `Editor` / `Agent` pills.
3. Branch render: Editor tab = existing content; Agent tab = `<AgentTab />`.

### Task 2: Build Agent tab shell

**Files:**
- `src/components/AgentTab/AgentTab.tsx`
- `src/components/AgentTab/AgentTopBar.tsx`
- `src/components/AgentTab/SessionSidebar.tsx`
- `src/components/AgentTab/AgentWorkspace.tsx`

Steps:
1. Create vertical flex layout: top bar, sidebar + chat, composer.
2. Top bar: project title, thread title, action icons.
3. Sidebar: project header, new-chat button, mode pills, model selector, session list.
4. Workspace: scrollable chat feed container.

### Task 3: Build Codex-style composer

**Files:**
- `src/components/AgentTab/AgentComposer.tsx`

Steps:
1. Rounded multi-line textarea.
2. Mode pills to the left of input.
3. Attach + send buttons inside/right of input.
4. Context bar below input.

### Task 4: Refactor AgentChatPanel for reuse

**Files:**
- `src/components/CodingWindow/AgentChatPanel.tsx`

Steps:
1. Extract message list + composer into reusable subcomponents.
2. Add `minimal` prop: when true, hide the existing session tabs and project/model selectors.
3. Expose imperative handle methods (`acceptEdit`, `rejectEdit`) unchanged.

### Task 5: Wire Agent tab into state

**Files:**
- `src/components/AgentTab/AgentTab.tsx`
- `src/components/CodingWindow/CodingWindow.tsx`

Steps:
1. Pass `workspaceRoot` and `categorizedModels` into `AgentTab`.
2. Use existing agent session store methods (`createAgentSession`, `listAgentSessions`, etc.).
3. Ensure pending edits and diff review work inside Agent tab.

### Task 6: Add keyboard shortcuts

**Files:**
- `src/components/CodingWindow/CodingWindow.tsx`

Steps:
1. `Ctrl+1` → Editor tab.
2. `Ctrl+2` → Agent tab.
3. Update shortcuts modal.

---

## 7. Open Questions

1. **Session sidebar width:** Fixed 260 px or resizable like the editor sidebar? (Recommendation: resizable to match editor conventions.)
2. **Pending edits placement:** Bottom sheet inside chat or right-side review panel? (Recommendation: right-side panel like Codex diff review.)
3. **Terminal in Agent tab:** Full bottom drawer or floating? (Recommendation: same bottom drawer as Editor tab.)
4. **Activity bar in Agent tab:** Keep the left activity bar or remove it entirely? (Recommendation: remove it; Agent tab has its own left sidebar.)
5. **Pop-out thread:** Should Agent tab support popping the current thread into a separate floating window? (Recommendation: out of scope for v1.)
