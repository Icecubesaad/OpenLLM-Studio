# Agent QA Fixes

## Goal
Fix critical issues from QA: compaction removing history, stop execution killing command UI, tab sync broken, auto-approve not working, missing end statements/edit summaries, @file tagging stale, and agent re-reading files excessively.

---

## Fix 1: `/compact` Actually Works + Context Window Management

### Problem
`/compact` is sent as plain text to the model with zero special handling. Automatic compaction (`shouldCompact` + `slidingWindowCompactMessages`) preserves ALL system messages including stale `[WORKING MEMORY]` blocks, wasting context budget.

### Changes

#### [MODIFY] src/components/AgentTab/AgentComposer.tsx
- In `handleSend`, intercept messages starting with `/compact` — trigger actual compaction via `agentPanelRef.current?.compactContext()` instead of sending as user message
- Clear input text after intercept

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Add `compactContext` method to `AgentChatPanelHandle`:
  - Fetch current session messages from local state
  - Run `compactMessages()` from `src/lib/coding/subagents.ts` on the message array
  - Replace local messages with compacted result (system prompts + first user + compacted summary + last 2 turns)
  - Re-render chat, persist to DB

#### [MODIFY] src/lib/coding/agentRunner.ts
- **Deduplicate stale `[WORKING MEMORY]` blocks**: Before each step, keep only the LATEST `[WORKING MEMORY]` system message, remove all older ones
- This frees significant context budget consumed by stale step data

#### [MODIFY] src/lib/coding/subagents.ts
- In `slidingWindowCompactMessages`: change from preserving ALL system messages to preserving only:
  - The main system prompt (first non-`[WORKING MEMORY]` system message)
  - The latest `[WORKING MEMORY]` system message

---

## Fix 2: Stop Execution Preserves Command Output Box

### Problem
`handleStop()` simultaneously calls `setExecutingTools([])` and `setRunningSessionId(null)`. Both `showLiveRunUi` guard and the render condition fail in the same re-render, causing `CommandRunCard` to vanish instantly.

### Changes

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- In `handleStop`: instead of clearing `executingTools`, mark running tools with `status: 'failed'` and append `[Stopped by user]` to output
- Update `showLiveRunUi` to also return true when there are recently stopped/failed tools visible
- Clear `executingTools` only on next send/run (not on stop)

---

## Fix 3: Tab Sync — Editor & Agentic Tabs Show Same Messages

### Problem
Two `AgentChatPanel` instances each have their own `fetchedSessionIdsRef` hydration cache. On tab switch, the non-active panel needs to re-fetch from DB but can show stale data briefly.

### Changes

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- When refreshing, also trust the store's `sessions` array if it has more messages than local state
- In the `activeSessionId` hydration effect: check `storeSession.messages` against `localMessages`, use whichever is fresher

#### [MODIFY] src/stores/appStore.ts
- Add `agentSessionMessagesVersion: number` — bumped whenever messages are updated in the store
- Both panels watch this version and re-hydrate when it changes

---

## Fix 4: Remove Approval Dropdown + Auto-Approve by Default

### Problem
The approval dropdown (Ask/Auto/Read-only) still exists in AgentComposer. Auto-approve doesn't work reliably — edits still prompt for accept/reject. `sessionAutoApproveCommands` defaults to `false`.

### Changes

#### [MODIFY] src/components/AgentTab/AgentComposer.tsx
- **Remove the approval mode dropdown** (🛡/⚡/👁 selector) entirely
- Remove `approvalMode` prop

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Change `sessionAutoApproveCommands` default to `true`
- Remove the `approvalMode → sessionAutoApproveCommands` sync effect
- Fix `handleAcceptAllEdits` / `handleAcceptEdit` to use `toolExecutorRef` (ref-based) to avoid stale closures
- Ensure `PendingEditsPanel` in CodingWindow properly delegates to `agentPanelRef.current?.acceptAllEdits()`

---

## Fix 5: End Statement + Edit Summary After Agent Run

### Problem
Agent doesn't produce a graceful end statement. `editSummary` on `AgentMessage` is defined but never populated. `FileEditSummaryCard` for `editSummary` is dead code.

### Changes

#### [MODIFY] src/lib/coding/agentRunner.ts
- After loop completes, compute edit summary from all pending edits:
  ```
  { path, added, removed } for each edit
  ```
- Attach as `editSummary` on the final assistant message
- If agent finishes without `attempt_completion`, auto-generate: `"Finished. I made N edit(s) across X file(s)."`

#### [MODIFY] src/lib/coding/types.ts
- Update `editSummary` from single object to array: `editSummary?: Array<{ path: string; added: number; removed: number }>`

#### [MODIFY] src/lib/coding/agentConstants.ts
- Strengthen system prompt to require `attempt_completion` after every task: "After completing your work, you MUST call attempt_completion with a summary. Never end without it."

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Update `FileEditSummaryCard` rendering for array format
- Show after agent finishes: "✅ Completed — edited N files" with per-file breakdown, "Review changes" and "Undo all" buttons

---

## Fix 6: @File Tagging Picks Up Newly Added Files

### Problem
Sometimes newly added files don't appear in `@` autocomplete. The globSearch should work immediately but there may be client-side caching.

### Changes

#### [MODIFY] src/components/AgentTab/AgentComposer.tsx
- Clear mention suggestion cache when `workspace-changed` watcher event fires
- Remove any stale cache that could prevent new files from appearing

#### [MODIFY] src/lib/coding/mentions.ts
- Ensure `fetchMentionSuggestions` has no internal cache, or add invalidation
- If caching exists, add `invalidateCache()` and call it from file watcher events

---

## Fix 7: Prevent Agent from Re-Reading Codebase Excessively

### Problem
Three conspiring factors:
1. Stale `[WORKING MEMORY]` blocks accumulate (fixed by Fix 1b)
2. Re-read cooldown (8 steps) > sliding window (6 turns) → file content falls out before cooldown expires
3. System prompt explicitly commands re-reading before edits

### Changes

#### [MODIFY] src/lib/coding/agentConstants.ts
- **Reduce `REREAD_COOLDOWN_STEPS` from 8 to 4** so cooldown expires before sliding window drops content

#### [MODIFY] src/lib/coding/subagents.ts
- **Increase `turnWindow` from 6 to 10** so file contents stay visible longer

#### [MODIFY] src/lib/coding/contextPacker.ts
- Add recently-read files tracking to context pack: include list of files already read so model knows what it has
- Show as `## Recently Read` section in the `[WORKING MEMORY]` block

---

## Verification

1. Type `/compact` in a long chat → messages compacted with `[CONTEXT COMPACTION]` summary, not deleted
2. Run `sleep 30`, stop execution → command card persists with "[Stopped by user]" status
3. Send message in Agent tab, switch to Editor tab → latest message visible immediately
4. No approval dropdown visible anywhere; edits auto-applied without prompts
5. Agent generates files → "Accept all" button works and writes to disk
6. After agent run → completion summary with file edit summary shown ("Edited N files")
7. Create new file in workspace, type `@` → new file appears in autocomplete
8. Multi-step agent task → agent doesn't re-read same files repeatedly
