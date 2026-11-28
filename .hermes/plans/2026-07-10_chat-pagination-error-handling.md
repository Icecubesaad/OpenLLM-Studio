# Chat pagination + robust loading / error handling

## Problem
1. Loading spinner sometimes stuck forever on chat switch.
   Root cause: load effect early-returns at
   `if (fetchedSessionIdsRef.current.has(resolvedId)) return;` WITHOUT clearing
   `isLoadingSession`. `fetchedSessionIdsRef.add()` runs BEFORE the await, so a
   cancelled (mid-flight) fetch poisons the set; the next effect run hits the guard,
   never clears → stuck. The `finally { if (!cancelled) reportSessionLoad(false) }`
   also skips clearing when cancelled.
2. Feature: fetch only the LAST 10 messages, then load older batches on scroll-up.
3. DB read errors are silently swallowed (`catch { /* ignore */ }`) → empty chat, no retry.

## Plan
### Backend (src-tauri/src/coding_commands.rs)
- `get_agent_messages` gains optional `limit: Option<i64>` and `before_id: Option<String>`.
  - When `before_id` set: fetch rows `WHERE session_id=?1 AND id < ?2 ORDER BY created_at DESC, id DESC LIMIT ?3` then reverse to ASC (older page).
  - Else: `... ORDER BY created_at ASC, id ASC LIMIT ?2` (last N when limit set).
- Return `Vec<AgentMessageRow>` (unchanged shape).

### Frontend wrapper (src/lib/coding/tauri.ts)
- `getAgentMessages(sessionId, opts?: { limit?: number; beforeId?: string })`.

### AgentChatPanel.tsx
A. **Fix stuck loading** (load effect ~1088-1194):
   - Add `loadTokenRef = useRef(0)`.
   - Move `fetchedSessionIdsRef.current.add(resolvedId)` to AFTER a successful fetch
     (so cancelled fetches don't poison the set).
   - Early returns (incl. the `has()` guard) call `reportSessionLoad(false)`.
   - `finally` clears only if `token === loadTokenRef.current`.
B. **Paginate**:
   - `PAGE_SIZE = 10`. First load uses `getAgentMessages(id, { limit: PAGE_SIZE })`.
   - Track `hasMoreRef` (true while a fetch returns a full page) + `oldestIdRef`.
   - `loadOlder()` fetches `getAgentMessages(id, { limit: PAGE_SIZE, beforeId: oldestIdRef.current })`
     and prepends to `session.messages` (keyed by id), preserving scroll position.
C. **Error handling**:
   - New state `sessionLoadError: string | null`. On catch set it (real message), stop spinner.
   - Render: when `sessionLoadError`, show centered card with the message + a "Retry" button (re-runs load).
   - Keep `onDbError` notification for persistence failures.
D. **Scroll-up trigger**: in `onScroll` (~1891), if `scrollTop < 80` && `hasMoreRef.current` && !loading && !sessionLoadError → `loadOlder()`.

## Verify
- `npx tsc --noEmit -p tsconfig.json` → clean ✓
- `cargo check` (src-tauri) → compiles (fixed closure-type E0308 by extracting a single `map_row` closure) ✓
- `npm run build` → passes ✓
- `npx vitest run --no-file-parallelism src/components/CodingWindow/AgentChatPanel.test.tsx -t "message loading"` →
  2/2 pass (last-10 fetch + scroll-up pagination; error card + Retry on failure) ✓
- Full AgentChatPanel.test.tsx: 4 pass / 1 fail. The 1 failure
  (`build-mode run_command approval`) is a PRE-EXISTING mock gap
  (`getCachedCodebaseIndex` missing from the `codebaseIndex` mock) — unrelated to
  this change (reproduces with AgentChatPanel.tsx stashed). Also fixed the
  `agentConstants` mock (`EFFECTIVE_CTX`) which unblocked 2 previously-failing tests.
- AgentTab/Composer/SessionSidebar suite: 29/29 pass ✓
- ⚠️ User must rebuild before testing the running app.
