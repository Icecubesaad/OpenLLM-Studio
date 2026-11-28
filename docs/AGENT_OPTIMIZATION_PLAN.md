# Coding Agent Optimization Plan

**Goal:** Fix critical hangs, crashes, and performance issues in the coding agent to match the reliability of Cursor/Windsurf's agent loops.

---

## Current State

The agent is feature-rich (18+ tools, 8-format tool-call parser, subagents, permissions, LSP, MCP, streaming writes, diff review) but has several bugs that can cause hangs, crashes, or infinite loops.

---

## Plan (5 Phases)

### Phase 1 — Critical Bug Fixes (agent safety)

#### 1a. Approval resolver deadlock (`AgentChatPanel.tsx:1989-1996`)

**Problem:** `approvalResolveRef` is a single shared promise. If two sequential tool calls both need approval, the second `await new Promise(...)` overwrites the first resolver. The first promise never resolves → loop hangs forever.

**Fix:** Queue approval resolvers instead of using a single ref. Before showing a new approval, ensure no prior approval is pending.

```typescript
// Before: single ref
const approvalResolveRef = useRef<((value: boolean) => void) | null>(null);

// After: queue
const approvalQueueRef = useRef<{ resolve: (value: boolean) => void; tool: ToolCall }[]>([]);
```

#### 1b. Error boundary (`AgentChatPanel.tsx`)

**Problem:** No React Error Boundary. A render crash (null pointer, bad JSON parse in `.map()`) unmounts the entire coding window with a white screen.

**Fix:** Create an `AgentErrorBoundary` component that catches errors and shows a "Something went wrong — reload" UI with a retry button.

**New file:** `src/components/CodingWindow/AgentErrorBoundary.tsx`

#### 1c. Subagent mutex deadlock (`subagents.ts:10-40`)

**Problem:** The global model mutex is non-reentrant. If a subagent's tool execution calls `runSubagent` again (via `task` tool), it tries to acquire the already-held mutex → deadlock.

**Fix:** Track the owning context ID. If the current context already holds the mutex, allow re-entry.

```typescript
let currentOwner: string | null = null;
async function callWithMutex<T>(contextId: string, fn: () => Promise<T>): Promise<T> {
  if (currentOwner === contextId) return fn(); // re-entrant
  // ... existing acquire logic
}
```

---

### Phase 2 — Infinite Loop Prevention

#### 2a. Text-only oscillation with malformed tool calls (`AgentChatPanel.tsx:2391-2413`)

**Problem:** Small models that alternate between text and malformed tool calls reset the text-only retry counter on every malformed call. They can oscillate up to 50 steps.

**Fix:** Track a combined `consecutiveNonUsefulTurns` counter that increments on both text-only responses AND malformed tool calls. Apply the max retry cap to this combined counter.

#### 2b. Subagent loop detection (`subagents.ts:119-245`)

**Problem:** Subagents have no oscillation detection, no saturation override, no consecutive-error detection. Can spin up to 25 steps doing the same read/write repeatedly.

**Fix:** Port the main loop's detection utilities into `subagents.ts`:
- `recentReads` tracking
- `detectExactRepeat()` 
- `detectOscillation()`
- `detectConsecutiveErrors()`

#### 2c. Completion pattern false positive (`agentConstants.ts:113`)

**Problem:** Pattern `let me know if you (need|want|have)` matches conversational "Let me know if you have any questions" — causes premature agent exit.

**Fix:** Remove this pattern or require it to appear alongside another completion signal.

---

### Phase 3 — UX & Reliability Fixes

#### 3a. Stop button aborts in-flight HTTP request (`AgentChatPanel.tsx:2798-2834`)

**Problem:** Stop button doesn't abort the pending HTTP request. User sees 10+ second delay before stop takes effect.

**Fix:** Pass an `AbortController` to `stream_openai_compatible` and call `.abort()` on stop. Check `stopRequestedRef` inside the retry loop.

#### 3b. Long command output freezes browser (`AgentChatPanel.tsx:641-652`)

**Problem:** `CommandRunCard` renders the full output. A 10k-line command output will freeze the browser.

**Fix:** Truncate displayed output to last 100 lines with "Show all N lines" expand button. Keep full output in model-visible tool results.

#### 3c. Diff viewer no Esc key (`AgentChatPanel.tsx:2972-2991`)

**Problem:** Diff viewer overlay has no keyboard dismiss. No Escape handler.

**Fix:** Add `onKeyDown` handler for Escape to close the diff viewer.

#### 3d. `apiKey` not forwarded to subagents (`AgentChatPanel.tsx:1091`)

**Problem:** `ToolExecutor` never receives the OpenRouter/cloud API key. Subagent `task` tool fails when using cloud models.

**Fix:** In `getToolExecutor`, call `executor.setApiKey(openRouterApiKey)` alongside the existing key setup.

#### 3e. Auto Mode — skip approval prompts (`AgentChatPanel.tsx`, `toolExecutor.ts`)

**Problem:** In Build mode, every `write_file`, `edit_file`, `delete_path`, and `run_command` shows an approval dialog. For trusted/experienced users, this friction slows down iteration.

**Fix:** Add a third mode `'auto'` next to Plan and Build:
- `agentMode` becomes `'plan' | 'build' | 'auto'`
- In auto mode, the agent uses full write tools (same as build) but **skips all approval prompts** — file changes and commands execute immediately
- Edits still appear in the pending edits bar for review/rollback after the fact
- Stop button still works at any time
- Red accent color for the auto toggle to make it unmistakably a "let the AI drive" mode
- **One-time confirmation dialog** when first switching to auto: "Auto mode lets the AI modify files without asking for permission. Are you sure?"
- In the tool execution path, add `if (currentAgentMode === 'auto') { resolve(true); return; }` before the approval prompt

---

### Phase 4 — Performance

#### 4a. Streaming re-parsing on every token (`AgentChatPanel.tsx:240-302, 1170`)

**Problem:** `splitContentSegments` and `parseToolCallsFromResponse` re-parse the **entire accumulated text** on every token. For a 10k-token response, this is 10k full parses of ever-growing text.

**Fix:** Cache the last parsed length. Only parse the incremental portion of the text. Throttle `parseToolCallsFromResponse` to run every N tokens or every 100ms.

#### 4b. `.map()` on every step re-serializes 500+ messages (`AgentChatPanel.tsx:2484-2493`)

**Problem:** On every agent step, the entire messages array is mapped for the API call. With 500+ messages, this re-serializes everything on each step.

**Fix:** Use a message pool that accumulates incrementally. Only serialize when sending.

#### 4c. `fileTreeCacheRef` rebuilt lazily (`AgentChatPanel.tsx:1076-1079`)

**Problem:** File tree cache is set to null on refresh but only rebuilt on next send. If user refreshes but doesn't send, cache stays null.

**Fix:** Rebuild cache eagerly when file explorer refreshes.

---

### Phase 5 — Robustness Improvements

#### 5a. Error boundary for tool executor (CRIT-1 companion)

**New file:** `AgentErrorBoundary.tsx`

#### 5b. Binary file guard in `read_file` (`toolExecutor.ts:413-449`)

**Problem:** `read_file` on binary files (.png, .ico, etc.) crashes with encoding error.

**Fix:** Check file extension against a known binary set. Return "Binary file — cannot display" instead of crashing.

#### 5c. Workspace root deletion guard (`toolExecutor.ts:715-729`)

**Problem:** `delete_path(".")` or `delete_path("")` could delete the workspace root itself.

**Fix:** Before requesting approval, check if resolved path equals normalized `workspaceRoot`. Return error if so.

#### 5d. Unknown tool permission fallback (`permissions.ts:58-63`)

**Problem:** Unknown tools silently return `'allow'` — dangerous for newly added tools.

**Fix:** Change fallback from `'allow'` to `'ask'`. Add a compile-time test that every `CODING_TOOLS` entry has a corresponding `DEFAULT_PERMISSIONS` entry.

---

## Files Summary

| File | Phase | Changes |
|---|---|---|
| `src/components/CodingWindow/AgentChatPanel.tsx` | 1a, 2a, 3a, 3b, 3c, 3d, 3e, 4a, 4b, 4c | Approval queue, oscillation fix, abort controller, output truncation, Esc key, apiKey forwarding, **auto mode toggle**, incremental parsing, message pool, eager cache |
| `src/components/CodingWindow/AgentErrorBoundary.tsx` | 1b, 5a | **New file** — Error boundary component |
| `src/lib/coding/subagents.ts` | 1c, 2b | Re-entrant mutex, loop detection, completion patterns |
| `src/lib/coding/toolExecutor.ts` | 5b, 5c, 5d | Binary guard, root delete guard, permission test |
| `src/lib/coding/permissions.ts` | 5d | Unknown tool fallback to `'ask'` |
| `src/lib/coding/agentConstants.ts` | 2c | Remove false-positive completion pattern |
| `src/lib/coding/toolCallParser.ts` | 4a (if incremental parsing is implemented here) | Limit full re-parses |

---

## Order of Implementation

1. **Phase 1** (critical hangs/crashes) — approval deadlock → error boundary → subagent mutex
2. **Phase 2** (infinite loops) — oscillation fix → subagent loop detection → completion patterns
3. **Phase 3** (UX) — stop abort → output truncation → Esc key → apiKey forwarding → auto mode
4. **Phase 4** (performance) — incremental parsing → message pool → eager cache
5. **Phase 5** (robustness) — error boundary polish → binary guard → root delete guard → permissions
