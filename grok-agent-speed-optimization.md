# Grok plan: Coding agent speed & streaming

**Date:** 2026-07-09  
**Status:** P0–P2 implemented (2026-07-09)  
**Scope:** Root worktree (`src/`, `src-tauri/`). Exclude `zcode/`.  
**Symptoms:** 2–3s delay before “Thinking”; responses feel non-streaming (appear all at once), even with cloud models.

### Implementation landed

| Item | Status |
|------|--------|
| Immediate streaming UI on Send + “Preparing context…” | Done |
| Parallel prep + 30s caches (`agentPrepCache.ts`) | Done |
| Cold codebase index off critical path (bg build) | Done |
| Fast skill patterns (`.openllm/skills` only on hot path) | Done |
| Pinned file caps | Done |
| Shared MCP tools list cache (no double list); 400ms timeout | Done |
| `emitStreaming(true)` before `getToolsForModel` | Done |
| Throttled stream paint; early-token accept | Done |
| `listenAgentToken` wired in `runAgentLoop` | Done |
| Tool-delta clears prep label | Done |

**Related:** `grok-identified-gaps.md`, `grok-mcp-skills-plan.md`, `grok-multiplatform-audit.md`

---

## 1. Executive summary

Two separate problems:

| Symptom | Primary cause |
|---------|----------------|
| **2–3s before “Thinking”** | Frontend does heavy **serial prep** *before* `AgentRunner` sets streaming |
| **Reply appears all at once** | Tokens may stream on the backend, but UI often **doesn’t paint early** (or the turn is **tool-call-only** with little text) |

The agent is **not** slow only because of the cloud model. A large share of lag is **local prep + MCP listing + cold index** before the HTTP request starts, plus streaming UX wiring.

**Target (cloud, warm cache):**

| Phase | Budget |
|-------|--------|
| UI “Thinking” / “Preparing…” | **&lt; 50ms** after Send |
| Prep (warm) | **&lt; 200–400ms** |
| First token after request | **&lt; 1s** typical |
| Visible stream | Continuous, not one dump |

---

## 2. Symptoms (user-reported)

1. Good **2–3 seconds** before the UI shows **“Thinking”**.
2. Response **does not stream** character-by-character; it **appears all at once**.
3. Happens with **cloud models** (so not only local llama cold-start).

---

## 3. Root cause analysis

### 3.1 When does “Thinking” appear?

UI shows activity when `isStreaming` and/or `agentStep` are set (`AgentChatPanel`).

Those flags are driven by `AgentRunner` callbacks (`onStreaming`, `onStep`) inside `runAgentLoop` — **only after** `handleSend` finishes building the prompt.

So any work **before** `runAgentLoop(...)` is **invisible dead time**.

### 3.2 Pre-send hot path (serial work before streaming)

Approximate order in `src/components/CodingWindow/AgentChatPanel.tsx` → `handleSend`:

| # | Work | Typical cost | Notes |
|---|------|--------------|--------|
| 1 | `resolveMentions` | Low–med | FS / search |
| 2 | Session create / DB | Low–med | IPC |
| 3 | `detectProjectContext` | Low–med | FS |
| 4 | `loadMemory` | Low | FS |
| 5 | `resolveProjectRules` | Med | Multiple file reads |
| 6 | Read all **pinned context files** fully | Med–high | Unbounded size |
| 7 | `discoverSkills` (workspace globs) | **High on big repos** | Full-tree patterns |
| 8 | `getOrBuildCodebaseIndex` | **High on first message** | Many globs + LSP on ≤40 files |
| 9 | `captureEnvironment` | Med | **2× git shell** commands every turn |
| 10 | `buildMcpToolsSystemMessage` | Up to **~1s** | `mcpListTools` + timeout |
| 11 | Enter `runAgentLoop` | — | |
| 12 | **`await getToolsForModel`** | Up to **~1s again** | MCP list **a second time** |
| 13 | `emitStreaming(true)` | — | **UI finally shows Thinking** |
| 14 | `codingAgentChat` + network TTFT | Variable | Cloud time-to-first-token |

**Conclusion:** 2–3s before Thinking is **very plausible** on a large workspace, cold index, and MCP listing — without counting model latency.

### 3.3 Runner starts streaming *after* tools load

In `src/lib/coding/agentRunner.ts`:

```text
const tools = await getToolsForModel(modelName, agentMode);  // MCP list, may wait
// only THEN:
while (...) {
  emitStreaming(true, '');
  await codingAgentChat(...);
}
```

Streaming UI **cannot** start until tools are resolved.

### 3.4 Why responses look non-streaming

**Backend does stream.** `coding_agent_chat` (`src-tauri/src/coding_commands.rs`) emits `agent-token` while OpenRouter / OpenAI / Claude / local SSE runs.

**Frontend listener** (`AgentChatPanel`):

```ts
listen('agent-token', (event) => {
  if (!isStreamingRef.current) return; // drops tokens if flag still false
  setStreamingContent(...);
});
```

| Cause | What the user sees |
|--------|---------------------|
| Long prep, then fast stream | Long freeze, then text pops in |
| **Tool-call-heavy turns** | Little/no `content` stream; cards + final text when turn completes |
| Early tokens dropped (`isStreamingRef` false) | Missing start; bursty rest |
| **`listenAgentToken` not wired** into `AgentRunner` | Relies only on panel listener |
| Huge system prompt | Slow TTFT after request starts |
| Provider buffers | Chunks arrive in large batches |

Also: many cloud agent turns are **tool_calls first** (read/edit). Empty assistant text + late tool UI = “nothing then everything.”

---

## 4. Architecture of the latency path

```text
User hits Send
    │
    ├─ resolveMentions, session/DB
    ├─ project context, memory, rules
    ├─ pinned files (full read)
    ├─ discoverSkills (globs)
    ├─ getOrBuildCodebaseIndex (cold = expensive)
    ├─ captureEnvironment (git × 2)
    ├─ buildMcpToolsSystemMessage (mcpListTools)
    │
    ▼
runAgentLoop / AgentRunner.run
    │
    ├─ await getToolsForModel (mcpListTools AGAIN)
    │
    ├─ emitStreaming(true)  ← first “Thinking” possible here
    │
    ├─ codingAgentChat (Tauri invoke, long-lived)
    │     └─ SSE → emit("agent-token") / chat-tool-delta
    │
    └─ onMessage final assistant / tools
```

**Healthy target flow:**

```text
Send
  → setStreaming(true) immediately     // 0–16ms UI
  → Promise.all(cached prep) ≤ 200–500ms
  → coding_agent_chat + live tokens + tool deltas
```

---

## 5. Optimization plan (priority order)

### Phase P0 — Perceived latency (half day)

| Task | Change | Impact |
|------|--------|--------|
| P0.1 | On Send: set `isStreamingRef` + `setIsStreaming(true)` **before** prep | UI never feels dead |
| P0.2 | Label phases: “Preparing context…” → “Thinking…” → tool name | Clear feedback |
| P0.3 | Don’t drop early `agent-token`s (buffer until streaming flag, or set flag first) | Fixes partial all-at-once |

### Phase P1 — Real prep speed (1–2 days)

| Task | Change | Impact |
|------|--------|--------|
| P1.1 | **Parallelize** prep with `Promise.all` (rules, memory, skills, env, mcp message) | Cuts serial wait |
| P1.2 | **Cache** skills / rules / project context / env per workspace (TTL or invalidate on change) | Warm turns &lt; 200ms |
| P1.3 | **Codebase index off critical path** — use cache only; build in background | Removes multi-second first-hit |
| P1.4 | Narrow skill discovery (e.g. only `.openllm/skills/**`, not full-repo `**/*.SKILL.md`) | Monorepo wins |
| P1.5 | Cap pinned context (max files × max bytes) | Avoid huge reads |
| P1.6 | **Single MCP tools cache** shared by system message + `getToolsForModel` | Saves up to ~1–2s |
| P1.7 | `emitStreaming(true)` **before** or while tools resolve; don’t block UI on MCP list | Earlier Thinking |

### Phase P2 — Streaming reliability (half–1 day)

| Task | Change | Impact |
|------|--------|--------|
| P2.1 | Wire `listenAgentToken` into `AgentRunner` options from `runAgentLoop` | Runner-driven live text |
| P2.2 | Subscribe to `chat-tool-delta` and show live tool cards | Tool-only turns feel live |
| P2.3 | Throttle React `setStreamingContent` (~30–50ms) but update ref every token | Smooth paint, correct Stop |
| P2.4 | Ensure Stop still reads full `streamingContentRef` | Partial save correctness |

### Phase P3 — Model TTFT / prompt weight (ongoing)

| Task | Change | Impact |
|------|--------|--------|
| P3.1 | Slim tools system message for cloud (native `tools` field is enough) | Faster TTFT |
| P3.2 | Don’t re-send full tree + codebase map every turn | Smaller prompts |
| P3.3 | Better multi-turn compaction | Less context tax |
| P3.4 | Route explore steps to faster models when router exists | Latency product feature |

---

## 6. Quick diagnostics (no code)

Use these to confirm which bucket you’re in:

1. **Second message in same project** much faster than first? → cold **codebase index** / cold caches.  
2. **Disable all MCP servers** → Thinking much sooner? → **MCP list** latency.  
3. **Huge monorepo** only? → **skills globs** / index.  
4. Thinking appears, then long wait with empty stream, then full tool + text? → **tool-first turn** + missing tool-delta UI.  
5. DevTools: mark **Send → first `agent-token` → first paint**.

---

## 7. Key file references

| Area | Path |
|------|------|
| Pre-send prep + stream listener | `src/components/CodingWindow/AgentChatPanel.tsx` |
| Loop, `getToolsForModel`, `emitStreaming` | `src/lib/coding/agentRunner.ts` |
| MCP list (×2 call sites) | `src/lib/coding/tools.ts` (`getToolsForModel`, `buildMcpToolsSystemMessage`) |
| Codebase index | `src/lib/coding/codebaseIndex.ts` |
| Skills discovery | `src/lib/coding/skills.ts` |
| Env / git | `src/lib/coding/environment.ts` |
| Stream emit backend | `src-tauri/src/coding_commands.rs` → `coding_agent_chat` |
| SSE client | `src-tauri/src/local_runtime.rs` → `stream_openai_compatible` etc. |

---

## 8. Suggested implementation order

```text
Day 1:  P0 (immediate Thinking + no dropped tokens)
Day 1–2: P1.1–P1.3, P1.6–P1.7 (parallel prep, cache, index off path, MCP once)
Day 2:  P2 (listenAgentToken + tool-delta UI)
Later:  P3 (prompt slim / model routing)
```

---

## 9. Acceptance criteria

- [ ] Send → “Preparing/Thinking” within **50ms** (UI).
- [ ] Warm project, no MCP: prep **&lt; 400ms** before network (instrumented).
- [ ] Cold project: first message may still index in **background**; must **not** block Thinking &gt; 500ms.
- [ ] Cloud text reply: tokens paint incrementally (visible within ~100ms of first `agent-token`).
- [ ] Tool-only turn: tool card appears **during** the request, not only at end.
- [ ] MCP list called **at most once** per warm session window (or cached &lt; 30s).
- [ ] Stop mid-stream still persists partial text correctly.

---

## 10. Instrumentation (recommended while implementing)

Add lightweight timings (dev-only or `agentLog`):

```text
[agent-timing] send_click
[agent-timing] prep_start / prep_done (breakdown: rules, skills, index, mcp, env)
[agent-timing] tools_ready
[agent-timing] streaming_on
[agent-timing] first_token
[agent-timing] first_paint
[agent-timing] turn_done
```

Use these numbers in PR descriptions; don’t guess.

---

## 11. Non-goals (this plan)

- Making local 7B models as fast as Claude (hardware-bound).
- Changing cloud provider SLAs.
- Full redesign of the agent UI (only streaming/prep path).

---

## 12. Bottom line

| Issue | Fix class |
|-------|-----------|
| 2–3s before Thinking | **Prep before streaming flag** + MCP×2 + cold index + serial awaits |
| All-at-once reply | **Stream paint / flag timing** + tool-only turns + optional provider buffering |

Highest ROI: **(1)** flip streaming UI immediately on Send, **(2)** parallelize + cache prep and pull index off the hot path, **(3)** cache MCP tools once, **(4)** wire live tokens + tool deltas end-to-end.
