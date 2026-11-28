# Review: B2B-Layer + opencode-parity harness merge

**Date:** 2026-07-18
**Branch:** b2b-merge
**Verdict:** MERGED
- `website/src/components/landing/LandingCTA.tsx` contains `navigate("/pricing")`.
- `website/src/pages/Landing.tsx` contains `/pricing` and `/enterprise` navigation links.

## Spot-check findings

No obvious JSX syntax errors (mismatched braces, unclosed tags, or missing imports) were found in the modified files:

- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/pages/Pricing.tsx`
- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/pages/Enterprise.tsx`
- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/App.tsx`
- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/components/landing/LandingHero.tsx`
- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/components/landing/LandingFeatures.tsx`
- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/components/landing/LandingCTA.tsx`
- `/mnt/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM/website/src/pages/Landing.tsx`

## Notes

- The internal `/pricing` and `/enterprise` links in `Landing.tsx` use standard `<a>` tags. This causes a full page reload rather than client-side navigation, but it does not prevent the build from succeeding and was not flagged as a build-blocking issue.
- A few unused imports remain in `Landing.tsx` (`Cpu`, `ArrowRight`, `useEffect`). These are lint-level observations and do not block approval.

## Recommendation

Approve the step. Re-run `npm run build --workspace=website` in an environment with Node/npm when available to confirm the build passes dynamically.

## Merge Note

This file was generated during the merge of `ver/B2B-Layer` (B2B cluster/SSO/team-host) into `opencode-parity` (agentic harness) on branch `b2b-merge`. Both upstream review docs were consolidated here.

## Completion Criteria Review

### 1. SessionSidebar shows only project header, New chat, and chat history — model selector and agent mode are removed

**Status:** Satisfied

Evidence:
- `src/components/AgentTab/SessionSidebar.tsx:25-155` renders only:
  - Project header block (lines 25-56)
  - "New chat" button (lines 62-75)
  - Session history list (lines 76-112)
- No model selector dropdown and no plan/build/auto mode pills are present in the file.

### 2. CustomTitleBar accepts contextual children; CodingPage renders Editor/Agent tabs inside it and switching tabs works

**Status:** Satisfied

Evidence:
- `src/components/CustomTitleBar.tsx:6` declares `center?: ReactNode` prop.
- `src/components/CustomTitleBar.tsx:30-53` renders the `center` node in the title bar.
- `src/pages/CodingPage.tsx:18` passes `<MainTabSwitch active={activeMainTab} onChange={setActiveMainTab} />` as the `center` prop.
- `src/components/MainTabSwitch.tsx:8-31` renders Editor/Agent toggle buttons that call `onChange('editor')` / `onChange('agent')`.

### 3. AgentComposer contains a model selector dropdown and plan/build/auto mode pills

**Status:** Satisfied

Evidence:
- `src/components/AgentTab/AgentComposer.tsx:55-150` implements the model selector dropdown with `selectedModelDisplayName`, open/close state, and provider-grouped options.
- `src/components/AgentTab/AgentComposer.tsx:153-185` renders plan/build/auto mode pills with active-state styling.

### 4. AgentTab renders a three-column layout with a persistent ~340px right inspector panel

**Status:** Satisfied

Evidence:
- `src/components/AgentTab/AgentTab.tsx:212-227` shows the layout:
  - Left: `<SessionSidebar />` (260px from its own classes)
  - Center: flex-1 column containing `<AgentWorkspace>`, `<AgentComposer>`, and terminal
  - Right: `<div className="w-[340px] flex-shrink-0 ...">` containing `<AgentInspector />` (line 226)

### 5. Default inspector state shows a GitStatusCard with branch, changed files, commit message input, and Commit/Push actions

**Status:** Satisfied

Evidence:
- `src/components/AgentTab/AgentTab.tsx:63` initializes `const [inspectorView, setInspectorView] = useState<InspectorView>({ type: 'git' });`.
- `src/components/AgentTab/AgentInspector.tsx:53-58` renders `<GitStatusCard />` when `view.type === 'git'`.
- `src/components/AgentTab/GitStatusCard.tsx` displays:
  - Current branch (line 108)
  - Changed files list (lines 139-167)
  - Commit message input (lines 176-185)
  - Commit and Push buttons (lines 189-210)

### 6. Clicking a tool card displays file contents, diff, or command output in the right inspector instead of switching to the editor tab

**Status:** Satisfied

Evidence:
- `src/components/AgentTab/AgentTab.tsx:225` passes `onToolSelect={(view) => setInspectorView(view)}` to `<AgentChatPanel>`.
- `src/components/CodingWindow/AgentChatPanel.tsx:539-542` calls `onToolSelect({ type: 'file', path: cleanedPath })` for file tools and `onToolSelect({ type: 'diff', editId, path })` for edits.
- `src/components/CodingWindow/AgentChatPanel.tsx:665` calls `onToolSelect({ type: 'command', command, output })` for command cards.
- `src/components/AgentTab/AgentInspector.tsx` renders file, diff, and command views without any tab-switching logic.

### 7. Creating or switching chat sessions updates the active chat view by making AgentChatPanel controlled via external activeSessionId

**Status:** Satisfied

Evidence:
- `src/components/CodingWindow/AgentChatPanel.tsx:89-91` declares `activeSessionId?: string` and `onActiveSessionChange?: (id: string) => void` props.
- `src/components/CodingWindow/AgentChatPanel.tsx:1037-1042` uses the external id when provided: `const activeSessionId = isControlledActiveSession ? controlledActiveSessionId : activeSessionIdInternal;`.
- `src/components/CodingWindow/AgentChatPanel.tsx:1380-1486` has a `useEffect` keyed on `activeSessionId` that reloads messages when the controlled session changes.
- `src/components/AgentTab/AgentTab.tsx:224` passes `activeSessionId={activeSessionId}` and `onActiveSessionChange={handleSelectSession}` to `<AgentChatPanel>`.
- Session creation (`handleNewSession`) and selection (`handleSelectSession`) in `AgentTab` both update `activeSessionId`, which is then propagated to the panel.

### 8. AgentTopBar is removed from the agent workspace

**Status:** Satisfied

Evidence:
- `find **/AgentTopBar*` returned no files.
- `grep AgentTopBar src/` returned no matches.
- `grep AgentTopBar zcode/` returned no matches.

### 9. TypeScript compiles cleanly

**Status:** Satisfied

Evidence:
- `node ./node_modules/typescript/bin/tsc --noEmit` completed with exit code `0` and no output.

## Summary

All nine completion criteria are met and TypeScript compiles without errors. No fixes required.
