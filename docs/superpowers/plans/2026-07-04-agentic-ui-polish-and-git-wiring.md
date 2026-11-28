# Agentic UI Polish + Git Wiring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the agentic screen redesign so it matches the spec, remove all dummy/mock chrome, and make git status/commit/push/branch controls actually call the backend.

**Architecture:** Keep the current `AgentTab` three-column layout but strip it down to the spec: a clean left sidebar, a chrome-less chat canvas, a right inspector panel whose cards share the sidebar background color, and a title bar that only shows useful, contextual controls. Wire git through the existing `runGitCommand` Tauri command (already added to `zcode/src-tauri/src/coding_commands.rs`).

**Tech Stack:** React 18, Tailwind CSS, Tauri v2 (`zcode/src-tauri`), TypeScript 5.8.

---

## Constraints & Blockers

1. **Cargo build is blocked.** The Windows drive is ~98% full; `cargo` fails with `no space on device`. Rust changes cannot be verified until disk space is freed.
2. **Active Tauri root is `zcode/src-tauri`.** The `run_git_command` command was added there. Frontend git calls must target this backend.
3. **No payment/profile system.** The UI must not show "Get Plus", "Free", user avatars, or names.
4. **No dummy buttons.** Every visible button must either do something or be removed/hidden.

---

## File Map

| File | Responsibility |
|------|----------------|
| `src/components/CustomTitleBar.tsx` | Top window chrome. Must be minimal and contextual. |
| `src/pages/CodingPage.tsx` | Renders `CustomTitleBar` with `MainTabSwitch` center. |
| `src/pages/LandingPage.tsx` | Landing/onboarding; uses plain `CustomTitleBar`. |
| `src/pages/ChatPage.tsx` | Legacy chat; uses plain `CustomTitleBar`. |
| `src/pages/SettingsPage.tsx` | Settings; uses plain `CustomTitleBar`. |
| `src/pages/ModelLibraryPage.tsx` | Model library; uses plain `CustomTitleBar`. |
| `src/pages/TeamAdminPage.tsx` | Team admin; uses plain `CustomTitleBar`. |
| `src/components/AgentTab/AgentTab.tsx` | Orchestrates sidebar, composer, chat panel, inspector, terminal, MCP overlay. |
| `src/components/AgentTab/SessionSidebar.tsx` | Left sidebar: actions, project groups, threads, add-project button. |
| `src/components/AgentTab/AgentComposer.tsx` | Input box + context pills. |
| `src/components/AgentTab/AgentInspector.tsx` | Right panel: Environment / Review / git / file / diff / command views. |
| `src/components/AgentTab/GitStatusCard.tsx` | Git status + commit/push UI. |
| `src/components/CodingWindow/AgentChatPanel.tsx` | Chat canvas; must not show its own header/path bar in minimal mode. |
| `zcode/src-tauri/src/coding_commands.rs` | Rust backend; `run_git_command` already added here. |
| `zcode/src-tauri/src/lib.rs` | Command registration; `run_git_command` already registered here. |

---

## Task 1: Clean Compile

**Files:** `src/components/AgentTab/AgentTab.tsx`, `src/components/CodingWindow/AgentChatPanel.tsx`

- [ ] **Step 1: Remove the dead `onToggleRightPanel` prop**
  - In `AgentChatPanel.tsx`: delete the prop from the interface and destructuring (already done).
  - In `AgentTab.tsx`: delete `onToggleRightPanel={handleToggleRightPanel}` from the `<AgentChatPanel ... />` call.
  - Also delete the now-unused `handleToggleRightPanel` callback in `AgentTab.tsx`.

- [ ] **Step 2: Type-check**
  - Run: `node ./node_modules/typescript/bin/tsc --noEmit`
  - Expected: no output, exit 0.

---

## Task 2: Title Bar — Remove Dummy Menus, Keep Contextual Center Only

**Files:** `src/components/CustomTitleBar.tsx`, `src/pages/CodingPage.tsx`, others

- [ ] **Step 1: Strip dead menu buttons from `CustomTitleBar.tsx`**
  - Remove the `File`, `Edit`, `View`, `Help` text buttons.
  - Remove the non-functional back/forward arrow buttons.
  - Keep: app icon, optional `center` slot, window controls.
  - Keep the optional `releaseUpdate` pill on the right when present.

- [ ] **Step 2: Keep center slot only where it is meaningful**
  - `CodingPage.tsx` keeps `<CustomTitleBar center={<MainTabSwitch ... />} />`.
  - `LandingPage.tsx`, `ChatPage.tsx`, `SettingsPage.tsx`, `ModelLibraryPage.tsx`, `TeamAdminPage.tsx` continue using `<CustomTitleBar />` with no center.

- [ ] **Step 3: Update test snapshot**
  - `src/test/components/CustomTitleBar.test.tsx`: remove assertions about `File`, `Edit`, `View`, `Help` menu text if they still exist.
  - Run targeted test: `npm run test -- --run src/test/components/CustomTitleBar.test.tsx`

---

## Task 3: Agent Chat Canvas — No Header, No Path, No Branding

**Files:** `src/components/CodingWindow/AgentChatPanel.tsx`

- [ ] **Step 1: Ensure the minimal header is gone**
  - The block starting with `{/* Header bar for minimal AgentTab mode */}` should already be removed. If any remnant exists, delete it.

- [ ] **Step 2: Remove the branded empty state**
  - Replace the empty-state GIF, "Coding Agent" heading, and hint chips with the minimal placeholder already introduced, or remove them entirely if `AgentTab` handles empty state.

- [ ] **Step 3: Hide the non-minimal input chrome**
  - The input area at the bottom is hidden when `minimal` is true. Ensure `minimal` is always passed from `AgentTab`.

---

## Task 4: Composer — Remove Weird Borders

**Files:** `src/components/AgentTab/AgentComposer.tsx`

- [ ] **Step 1: Flatten the main input container**
  - Remove `border`, `shadow-[...]`, `focus-within:border-...`, and `focus-within:ring-...` classes from the input wrapper.
  - Keep `bg-[#232323] rounded-2xl p-4`.

- [ ] **Step 2: Remove borders from context pills**
  - `ContextPill` should not have a `border` class; keep `bg-[#1a1a18]` only.

---

## Task 5: Right Inspector — Real Card Color + Clickability

**Files:** `src/components/AgentTab/AgentInspector.tsx`, `src/components/AgentTab/GitStatusCard.tsx`

- [ ] **Step 1: Make Environment/Review panels match the sidebar card color**
  - Wrap `EnvironmentPanel` and `ReviewPanel` in a container with `bg-[#1a1a18] rounded-xl h-full`.
  - Ensure the outer inspector root stays `bg-[#141413]` so the card contrasts against the background.

- [ ] **Step 2: Remove any leftover borders from the git card**
  - `GitStatusCard.tsx` root should be `bg-[#1a1a18]` with no `border-l` or other border classes.

- [ ] **Step 3: Ensure clicks reach the inspector**
  - Add `pointer-events-auto` to the inspector root.
  - Verify the pending-edit overlay (`selectedEditId && activePendingEdit`) is the only fixed overlay and only renders when an edit is explicitly selected.

---

## Task 6: Sidebar — MCP Label, Add Project, Grouping

**Files:** `src/components/AgentTab/SessionSidebar.tsx`, `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Rename Plugins → MCP**
  - Change the row label from `"Plugins"` to `"MCP"`.
  - Keep `onClick={onOpenPlugins}`.

- [ ] **Step 2: Add an "Add project" button**
  - Next to the "Projects" section header, render a plus icon button that calls `onOpenProject` (folder dialog).
  - Use `title="Add project"` for accessibility.

- [ ] **Step 3: Wire `onOpenProject` into `AgentTab`**
  - `AgentTab.tsx` already passes `onOpenProject={handleOpenProject}`. Verify the prop is accepted by `SessionSidebar`.

- [ ] **Step 4: Verify one-empty-session rule**
  - In `AgentTab.tsx`, `handleNewSession` already reuses an unused "New Chat" session. Verify logic:
    - If active session is unused, do nothing.
    - Else if an unused "New Chat" session exists, select it.
    - Else create one.

---

## Task 7: Git — Make Every Button Real

**Files:** `src/components/AgentTab/GitStatusCard.tsx`, `src/components/AgentTab/AgentTab.tsx`, `src/components/AgentTab/AgentInspector.tsx`, `zcode/src-tauri/src/coding_commands.rs`

- [ ] **Step 1: Confirm backend command exists**
  - `zcode/src-tauri/src/coding_commands.rs` must define `run_git_command(workspace_root: String, args: Vec<String>) -> Result<String, String>`.
  - `zcode/src-tauri/src/lib.rs` must register it in `invoke_handler`.
  - Already added; verify no typos.

- [ ] **Step 2: Surface git errors to the UI**
  - In `GitStatusCard.tsx`, replace `console.error`/`console.warn` for user-facing failures with toast notifications using `useAppStore.addToast` or window `alert` if toast is not wired.
  - Display the backend error message in the existing `error` banner.

- [ ] **Step 3: Wire Commit and Push buttons**
  - `handleCommit`: `runGitCommand(['add', '-A'])` then `runGitCommand(['commit', '-m', message])` then `refreshStatus()`.
  - `handlePush`: `runGitCommand(['push'])` then `refreshStatus()`.
  - Both already call these; ensure loading states disable buttons and errors are shown.

- [ ] **Step 4: Display real branch name**
  - `AgentTab.tsx` already fetches branch via `runGitCommand(workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])`.
  - Pass `branchName` down to `AgentInspector` and `AgentComposer`.
  - `AgentInspector.tsx` `EnvironmentPanel` should display `branchName` in the branch row.

- [ ] **Step 5: Build and test git commands**
  - Free disk space on the Windows drive.
  - Run: `cmd.exe /c "cd zcode\src-tauri && cargo check"`
  - Run: `npm run tauri dev` (from `zcode/` or root as appropriate).
  - Open a workspace that is a git repo, make a change, type a commit message, click Commit, verify the change is committed via external `git log`.

---

## Task 8: Terminal — Keep Hidden in Agentic Tab

**Files:** `src/components/AgentTab/AgentTab.tsx`

- [ ] **Step 1: Keep terminal collapsed**
  - `showTerminal` is already initialized to `false`. Verify the terminal container only renders when `showTerminal` is true.

---

## Task 9: Final Verification

- [ ] **Step 1: TypeScript**
  - `node ./node_modules/typescript/bin/tsc --noEmit` must pass.

- [ ] **Step 2: Unit tests for changed components**
  - `npm run test -- --run src/test/components/CustomTitleBar.test.tsx src/components/AgentTab/AgentInspector.test.tsx src/components/AgentTab/GitStatusCard.test.tsx`

- [ ] **Step 3: Manual UI smoke test (after cargo build)**
  - No project-path text in the chat canvas.
  - No "Get Plus", rate-limit banner, or user profile row.
  - Composer has no border ring.
  - Right inspector cards are `#1a1a18` and clickable.
  - Sidebar row says "MCP" and opens the MCP UI.
  - "Add project" button opens a folder dialog.
  - Only one empty "New Chat" can exist at a time.
  - Git status loads, Commit/Push work on a real repo, branch name matches `git branch`.

---

## Spec Coverage Checklist

| Requirement | Task |
|-------------|------|
| Remove project path top bar | Task 3 |
| Right card matches sidebar color | Task 5 |
| Right card clickable | Task 5 |
| Input field has no weird border | Task 4 |
| Plugins opens MCP UI | Task 6 |
| Remove dummy title-bar menus | Task 2 |
| Title bar contextual per page | Task 2 |
| Sidebar project grouping + add project | Task 6 |
| Git buttons work end-to-end | Task 7 |
| One unused chat at a time | Task 6 |
| Terminal hidden | Task 8 |
| Remove Plus/banner/profile | Already done; verify in Task 9 |

---

## Open Questions for User

1. **Disk space / build:** Cargo cannot run until space is freed on the Windows drive. Should I proceed with all TypeScript/Rust code changes now and defer the actual build test until you free space, or do you want to free space first?
2. **Title bar menus:** Do you want any actual menus (e.g., File → Open Project, Edit → Undo) implemented, or should the title bar be purely chrome (app icon, optional center slot, window controls) with no menu labels at all?
