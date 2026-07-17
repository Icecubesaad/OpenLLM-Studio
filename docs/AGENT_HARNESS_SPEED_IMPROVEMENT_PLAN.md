# Agent Harness Speed Improvement Plan

**Status:** Deferred — ship current agent as-is; implement later  
**Date:** 2026-07-17  
**Scope:** Root worktree agent loop (`agentRunner`, `toolExecutor`, chat panel). Not `zcode/`.  
**Goal:** Reduce perceived and real latency between agent steps without regressing correctness.

---

## 1. Why it feels slow today (baseline)

From the current OPENLLM harness:

| Bottleneck | What happens | User experience |
|------------|--------------|-----------------|
| **Full model round-trip every step** | After tools finish → rebuild messages → `codingAgentChat` → wait for next completion | Dead air labeled “Thinking” even on fast models |
| **Growing prefill** | Full history + tool results + system + working-memory pack + tool schemas every call | Step 8 much slower than step 1 |
| **Mostly serial writes** | Non-read tools run one-by-one; **180ms stagger** between sequential tools | Multi-file edits feel sticky |
| **Per-step disk / prep work** | Re-read `.openllm/plan.md`, inject working memory, large tool list (incl. MCP) | Extra ms–seconds before the model is even called |
| **Lint on write path** | `getLintDiagnostics` still awaited after write/edit (when LSP on) | File done, loop still busy |
| **First-send prep** | Project/rules/skills/env/MCP/pinned files before step 1 | Cold start feels heavy |
| **UI lag (partially fixed)** | Cards used to stay “Creating…” until next step; completion paint improved | Still feels idle while next model call prefill runs |

**Important:** Parallel tools alone do not fix step latency. Industry harnesses win by combining **safe parallel tool dispatch**, **aggressive context control**, and **not re-sending the world every turn**.

---

## 2. What other harnesses do (research summary)

Sources: public Claude Code / harness-engineering writeups (2026), Hermes Agent docs & tool architecture comparisons, Pi coding agent, OpenCode docs/deep dives, Command Code positioning, general agent-loop literature.

### 2.1 Claude Code (Anthropic-class harness)

Patterns consistently attributed to Claude Code–style harnesses:

1. **Single master ReAct loop** — model → tools → context → repeat until terminal state.
2. **Tool contract with concurrency flags** — tools declare:
   - `isConcurrencySafe` (default **false** → serial by default)
   - `isReadOnly` / `isDestructive`
   - Harness batches concurrent-safe tools; never guesses for unknown tools.
3. **Context management as a product feature** — multi-stage compaction (snip → microcompact → collapse → auto-compact); compress around ~high context pressure so long sessions stay cheap to prefill.
4. **Tool result caps** — large outputs spill to disk; model gets preview + path (avoid context bombs).
5. **Subagents with context firewalls** — explore/research in **fresh windows**; parent only gets summaries (protects main context and enables real parallelism).
6. **Persistent project memory** (`CLAUDE.md`-style) loaded every call, not the entire transcript forever.
7. **Recent evolution** — dynamic parallel subagent orchestration (plan as executable workflow, fan-out to many workers).

**Takeaway for us:** Parallelism is **declared on the tool**, not “parallel everything.” Context size is the silent tax on “fast” models.

### 2.2 Hermes Agent (Nous Research)

1. **Explicit parallel-safe sets** — e.g. `read_file`, `search_*`, `web_*` in `_PARALLEL_SAFE_TOOLS`; interactive tools in `_NEVER_PARALLEL`.
2. **Path-scoped concurrency** — file tools can parallelize when **paths don’t conflict** (two reads different files OK; two writes same file serial).
3. **Batch decision function** — if any tool in the batch is unsafe, run the **whole batch serial**.
4. **Subagents + programatic tool calling** — spawn isolated workers; optionally collapse multi-step tool pipelines into fewer inference calls via code/RPC.
5. **Hard read-size guards** — cap chars returned from `read_file` (~100k class limits) so one tool can’t blow the window.
6. **60+ tools but gated by availability** — only register tools that pass env checks (smaller schemas when possible).

**Takeaway for us:** Copy Hermes’ **path-aware file parallelization** and **all-or-nothing unsafe batch rule** — simple, debuggable, production-safe.

### 2.3 Pi (minimal coding harness)

1. **Tiny default tool surface** — `read` / `write` / `edit` / `bash` (+ find/grep/ls variants); everything else via extensions.
2. **Own the harness** — extension hooks, event bus, steer mid-run.
3. **Teams / chains / pipelines** (community extensions) — sequential vs parallel dispatch as **workflow**, not only single-loop tool batches.
4. **Benchmark culture** — local harness comparisons emphasize multi-session parallel agents on same project.

**Takeaway for us:** Smaller tool schemas + lean system prompts beat clever micro-optimizations. Progressive discovery (search tools when catalog is huge) matches what we partly do for MCP.

### 2.4 OpenCode

1. **Prompt-level parallel guidance** — “execute independent tools in parallel (e.g. search).”
2. **Subagents as first-class** — general subagent for multi-step work; run multiple units in parallel to avoid main-context bloat.
3. **Hidden compaction agent** — dedicated path to shrink context when needed.
4. **Read-parallel / write-serial** (common in open coding-agent designs) — e.g. read-only pool (cap concurrency ~5), writes sequential.
5. **Agent teams / inbox patterns** — multi-agent coordination without stuffing all work into one transcript.

**Takeaway for us:** We already parallelize some read-only tools; the gap is **writes that don’t conflict**, **subagent fan-out for explore**, and **smarter compaction**.

### 2.5 Command Code

Public positioning: **harness quality over model brand** — make open models tool-call reliably; learn “taste.” Fewer deep architecture docs, same industry thesis: loop + tools + context policy = product.

**Takeaway for us:** Reliability of tool loop and context hygiene matter more than chasing one more model.

### 2.6 Cross-harness consensus (2026)

| Pattern | Why it speeds things up |
|---------|-------------------------|
| Parallel **independent** tools | Cut wall-clock of multi-read / multi-search steps |
| Serial **conflicting** mutators | Avoid races; still faster than false parallel + retries |
| Subagents for explore | Fresh context + true parallelism without poisoning parent |
| Aggressive result truncation | Smaller prefill next step |
| Staged compaction | Keep prefill flat as session grows |
| Minimal always-on tools | Less schema tokens, less model confusion |
| Prompt cache-friendly message shape | Cloud: reuse system prefix when possible |
| No artificial staggers | Remove fixed sleeps unless rate-limiting |

---

## 3. Gap analysis: OPENLLM vs leaders

| Capability | Leaders | OPENLLM today | Gap |
|------------|---------|---------------|-----|
| Parallel reads | Yes (default) | Partial (`READ_ONLY_TOOLS` + `Promise.all`) | Medium — expand set, cap concurrency |
| Parallel independent writes | Path-scoped (Hermes) / concurrency-safe flag (Claude) | Writes generally sequential + **180ms stagger** | **High** |
| Tool concurrency metadata | First-class | Implicit read-only set only | High |
| Subagent fan-out for explore | Yes | Exists (`task` / subagents) but not default path for speed | Medium |
| Progressive compaction | Multi-stage | Sliding window + char truncate | High |
| Tool result → disk overflow | Yes (Claude-style) | Partial truncate in places | Medium |
| Per-step context injection | Lean reminders | Full working-memory + re-read plan.md every step | **High** |
| Tool schema size | Minimal / progressive MCP | Large base + MCP each call | Medium |
| Lint / verify off hot path | Separate verify phase | Lint still on write path | Medium |
| UI: tool done before next model | Immediate | Improved; model wait still opaque | Low–Medium |

---

## 4. Improvement plan (phased, ship-later)

### Phase 0 — Measure (1–2 days)

Before optimizing, instrument one “step interval” dashboard (dev-only is fine):

| Metric | Definition |
|--------|------------|
| `T_model` | Time in `codingAgentChat` (prefill + generation) |
| `T_tools` | Sum / wall-clock of tool batch |
| `T_prep` | Time assembling messages before model (plan read, pack, compact) |
| `T_post` | Message persist + UI commit after tools |
| `prompt_tokens_est` | chars/4 or provider usage |
| `tools_parallel_count` | How many tools ran concurrent |

**Success criterion for later phases:** reduce `T_tools` wall-clock and `T_prep`; reduce median `prompt_tokens_est` after step 5+.

---

### Phase 1 — Quick wins (high ROI, low risk) — ~1 week

Do these first when speed work resumes.

#### 1.1 Remove artificial sequential stagger
- Drop or gate the **180ms** delay between sequential tools (`agentRunner`).
- Only keep delay if a specific provider rate-limit requires it.

#### 1.2 Hermes-style path-scoped parallel file tools
- Allow concurrent `read_file` / `grep` / `glob` / `list_directory` / `search_*` (already close).
- Allow concurrent `write_file` / `edit_file` / `apply_patch` **only when absolute paths are disjoint**.
- Same-path or overlapping rename/delete → serial.
- Cap concurrency (e.g. 4–8) to avoid thrashing disk/LSP.

#### 1.3 Tool concurrency metadata (Claude-style light)
- Add `concurrencySafe` / `mutatesPaths(args)` on tool definitions (or a central table).
- Default: **not safe** (fail closed).

#### 1.4 Async / optional lint
- Do not await `getLintDiagnostics` on write hot path; attach lint as follow-up or only on verify step.
- Default LSP off for agent writes, or timeout hard (e.g. 200ms).

#### 1.5 Stop re-reading plan every step
- Cache `.openllm/plan.md` content; invalidate on plan write tools only.
- Inject plan into working memory only when changed or every N steps.

#### 1.6 Trim always-injected working memory
- Don’t rebuild full pack every step; send **delta** (new todos, new edited files, last tool summary).
- Cap `lastResults` / verification strings aggressively.

**Expected impact:** Noticeable wall-clock drop on multi-tool steps; less “idle after Created”.

---

### Phase 2 — Context & prefill (largest multi-step win) — ~2 weeks

This is how Claude Code stays fast late in a session.

#### 2.1 Staged compaction pipeline
Inspired by progressive compaction literature:

1. **Snip** — drop old tool bodies, keep one-line summaries  
2. **Microcompact** — collapse consecutive read/search noise  
3. **Summary compact** — dedicated compact model/call when >X% of budget  
4. **Hard window** — existing sliding window as last resort  

#### 2.2 Tool-result overflow to disk
- If tool output > N chars, write to `.openllm/tool-results/<id>.txt` (or temp).
- Return preview + path to model (Claude `maxResultSizeChars` pattern; Hermes read cap).

#### 2.3 Prompt-cache-friendly assembly (cloud)
- Keep **stable prefix**: system + tools + static project rules.
- Append **mutable suffix**: recent turns only.
- Avoid reshuffling system messages every step (today: strip/re-push `[WORKING MEMORY]`).

#### 2.4 Smaller tool list per mode
- Plan mode: already restricted — keep strict.
- Build: core file/search/shell only; MCP via search (progressive discovery — we have a start).
- Pi-like “minimal core” option for local models.

#### 2.5 Prompt the model for parallel tool use
- OpenCode-style system line: *“Batch independent reads/searches in one turn; don’t serial-think file-by-file when independent.”*
- Reduces number of model round-trips (often bigger than tool runtime).

**Expected impact:** Step 10 feels closer to step 2; fewer tokens; faster TTFT.

---

### Phase 3 — True parallelism via subagents — ~2–3 weeks

What Hermes / Claude / OpenCode use when one loop isn’t enough.

#### 3.1 Default “explore” subagent
- Parent: “find X” → spawn explore subagent with read-only tools.
- Parent waits for **summary only**, not full file dumps.

#### 3.2 Parallel subagents for independent tasks
- Fan-out: tests + grep + doc search in parallel (Promise.all of isolated runners).
- Merge summaries into parent context.

#### 3.3 Worktree isolation (later / optional)
- Claude-style isolated worktrees for parallel code edits that might conflict.
- Heavier; only for multi-feature agent teams.

#### 3.4 Programmatic multi-tool collapse (Hermes-like, optional)
- For trusted local models: allow a short script to call tools via RPC without a model hop each time.
- High power, higher safety bar — phase later.

**Expected impact:** Explore-heavy sessions much faster; parent context stays thin.

---

### Phase 4 — UX of speed (cheap, high perceived value) — ~3–5 days

Even when `T_model` dominates:

1. **Step timeline** — show “Tools 0.4s · Waiting for model…” vs fake “stuck Creating”.
2. **Prefill indicator** — “Sending context (~42k est. tokens)” so users know wait is network/prefill.
3. **Streaming tool args** — already partial; ensure completed state is instant (done).
4. **Don’t clear live cards until next tool batch starts** — avoid flash between steps.

---

### Phase 5 — Hardening & evals (ongoing)

| Eval | Measure |
|------|---------|
| Multi-file edit task | Wall time, steps, token cost |
| “Read 8 files then summarize” | Wall time with parallel vs serial |
| Long session (20 steps) | Prefill growth curve |
| Conflict writes same path | Correctness (no races) |
| Local vs cloud | Separate baselines |

Gate merges: no phase ships if same-path write races or plan corruption.

---

## 5. Recommended priority order (when we resume)

```
P0  Measure step intervals (T_model / T_tools / T_prep)
P1  Remove 180ms stagger
P2  Path-scoped parallel writes + concurrency table
P3  Cache plan.md; slim working-memory deltas
P4  Lint off hot path / timeout
P5  Tool result overflow + staged compaction
P6  Prompt for multi-tool batches (fewer model steps)
P7  Explore subagent by default for broad search
P8  Prompt-cache-stable message layout
P9  Teams / worktrees (only if product needs multi-agent UX)
```

---

## 6. Explicit non-goals (for first speed pass)

- OS-level sandbox rewrites  
- Full rewrite of `AgentChatPanel` god component (unless it blocks instrumentation)  
- Approval-gate product changes  
- Matching Claude Code subagent scale (10s–100s workers) day one  
- Optimizing model choice (user-controlled)

---

## 7. Design sketch: parallel batching (future)

```
on tool_calls from model:
  group = partition(tool_calls):
    - never_parallel  → each alone, serial
    - parallel_safe   → Promise.all (cap N)
    - path_scoped     → graph by path; concurrent components in parallel, serial within path
  for group in schedule:
    run group
    emit per-tool UI completion immediately
  then: assemble truncated results → next model call
```

Conflict rule (Hermes-like):

- Same path write/edit/delete → same serial chain  
- write A + read B → parallel OK  
- write A + read A → serial (read after write) or reject concurrent read of dirty path  

---

## 8. Expected outcomes (rough)

| Change set | Rough wall-clock effect on typical multi-file task |
|------------|-----------------------------------------------------|
| Phase 1 only | −15–35% on tool-heavy steps; less “dead air” after writes |
| Phase 1 + 2 | −30–50% mid-session (prefill dominates late) |
| Phase 1–3 | Explore tasks can drop dramatically; edit tasks more modest |
| Phase 4 | Higher perceived speed even if model TTFT unchanged |

Numbers are order-of-magnitude; validate with Phase 0 metrics.

---

## 9. References (external patterns)

- Claude Code / harness engineering: single loop, tool dispatch, multi-tier context compression, subagent firewalls (public analyses 2026).  
- Hermes Agent: `_PARALLEL_SAFE_TOOLS`, `_PATH_SCOPED_TOOLS`, subagent parallelization, read size guards ([docs](https://hermes-agent.nousresearch.com/docs/), architecture comparisons).  
- Pi: minimal tools, extensibility, multi-agent extensions ([pi.dev](https://pi.dev/)).  
- OpenCode: parallel tool guidance, subagents, compaction agent ([opencode.ai/docs/agents](https://opencode.ai/docs/agents/)).  
- Command Code: harness-first product thesis ([commandcode.ai](https://commandcode.ai/)).  
- Industry framing: *Agent = Model + Harness* (Addy Osmani / harness-engineering discourse 2026).

---

## 10. Decision for now

**Ship current harness as-is.**  
This document is the backlog for a dedicated “agent speed” workstream after launch. Do not block release on Phase 1–5.

When ready to implement, start at **Phase 0 + Phase 1** only; land metrics before larger context rewrites.
