# Grok audit: Implementation gaps vs plan docs

**Date:** 2026-07-09  
**Status:** Post-implementation review of work claimed against the grok plan files  
**Scope:** Root worktree only. **Does not** cover DGX Spark / NVIDIA workstation hardware targets (see `grok-nvidia-workstations-local-llm.md`).

**Plan sources reviewed:**

| File | Intent |
|------|--------|
| `grok-identified-gaps.md` | Agent tab / agent correctness for production |
| `grok-agent-speed-optimization.md` | Agent TTFT / streaming / prep latency |
| `grok-local-inference-optimization.md` | llama.cpp flags, KV, L0–L3 inference |
| `grok-mcp-skills-plan.md` | Skills + MCP product architecture |
| `grok-multiplatform-audit.md` | Win / Mac / Linux release readiness |

**Verification notes (this audit):**
- Recent git history includes commits for L0/L1 inference, MCP M0–M3, Skills S0/S1, agent speed, multi-OS PR compile gate.
- Sample checks: `tsc --noEmit` clean; vitest `chatHistory` / `skills` / `agentRunner` green (39 tests).
- This is a **gap list**, not a full re-test of every acceptance criterion on hardware.

---

## 1. Executive summary

| Plan | Overall | One-line |
|------|---------|----------|
| Agent production gaps | **~85%** | Core P0s largely done; polish/P2 remain |
| Agent speed | **~90% P0–P2** | Prep/stream largely done; P3 ongoing |
| Local inference | **~70%** | L0/L1 largely done; L2 backends missing |
| MCP + Skills | **~75–80%** | OpenLLM skills + MCP hardening landed; brand leftovers + remote MCP incomplete |
| Multiplatform | **~40%** | CI compile gate yes; signed/notarized ship + manual QA no |

**Bottom line:** The low-level implementation pass was **directionally correct and substantial**. It is **not** “all plans fully complete.” Remaining work is listed below by priority.

---

## 2. Gaps by plan document

### 2.1 `grok-identified-gaps.md` (agent correctness)

#### Done (verified in code)

| Item | Evidence |
|------|----------|
| Idempotent message save (client id + upsert) | `save_agent_message` `ON CONFLICT`; `persistedMessageIdsRef` |
| Multi-turn tool transcript rebuild | `buildApiChatHistory` + tests |
| Approval modes / readonly deny | `READONLY_DENIED_TOOLS`, approval wiring |
| Tool events / streaming path | Runner callbacks + panel listeners |
| Editor context from store | Agent tab omits null path props |

#### Still open

| Gap | Severity | Notes |
|-----|----------|--------|
| Split `AgentChatPanel` (~3k LOC) | High maintainability | Still a god component |
| Durable pending-edit review across restart | Medium | Keep/revert list not durable |
| Safer git checkpoints (no blind `git add -A`) | Medium | Product risk in dirty repos |
| Session lifecycle mid-run isolation | Medium | Switch/delete while running |
| Multi-turn / multi-model eval matrix in CI | High confidence | Thin real eval coverage |
| Observability: export redacted run logs | Medium | Support/debug |
| True OS sandbox for agent shell | Low (documented policy-only) | Marketing constraint |

#### Definition of “plan complete” for this doc

- [ ] God-component split or hard module boundaries
- [ ] Durable edit review store
- [ ] Eval gate for multi-turn agent
- [ ] Run-log export

---

### 2.2 `grok-agent-speed-optimization.md`

#### Done

| Item | Evidence |
|------|----------|
| Immediate streaming + “Preparing context…” | `prepStatus` in `AgentChatPanel` |
| Parallel prep + 30s caches | `agentPrepCache.ts`, `Promise.all` in send path |
| Cold codebase index off hot path | Cache-first + background build |
| Fast skill patterns on hot path | `FAST_SKILL_PATTERNS` → `.openllm/skills/**` |
| Pinned file caps | `MAX_PINNED_*` |
| Shared MCP tools list cache | `tools.ts` `fetchMcpToolsList` |
| Stream before tools; `listenAgentToken` | `agentRunner` + `runAgentLoop` |
| Throttled stream paint / early tokens | Panel listener |

#### Still open (mostly P3)

| Gap | Severity | Notes |
|-----|----------|--------|
| Slim cloud tools system message | Medium | Native `tools` field enough for many cloud models |
| Dynamic prompt compaction vs model window | Medium | Still coarse |
| Instrument `[agent-timing]` markers | Low | For measured budgets in PRs |
| Avoid double work if both panel + runner listen to `agent-token` | Low | Works but redundant |
| Model router: fast model for explore | Medium | Product feature |

#### Definition of complete

- [ ] Optional timing instrumentation behind a flag
- [ ] Cloud prompt slim path
- [ ] Documented before/after TTFT numbers on one machine

---

### 2.3 `grok-local-inference-optimization.md`

#### Done (L0 / L1 core)

| Item | Evidence |
|------|----------|
| Speculative default **off** | `use_speculative_decoding: false` in `compute_spawn_params` |
| `--parallel 1` | `parallel_slots` spawn |
| `--no-mmap` for dedicated GPU | `use_no_mmap: true` GPU path |
| Flash attn on dedicated GPU | Existing + retained |
| Prompt cache | Existing + retained |
| Adaptive / configurable KV types | `cache_type_k/v` in settings/spawn |
| `--fit` opt-in field | `use_fit` spawn |
| `n_cpu_moe` / `ubatch` fields | Models/DB/spawn |
| Draft allowlist / runtime version bits | Commits L2 “verifiable subset” |

#### Still open

| Gap | Severity | Notes |
|-----|----------|--------|
| **MLX backend (Mac)** | High if “fastest Mac” | L2 not done |
| **exllama CUDA turbo path** | High if “fastest NVIDIA desktop” | L2 not done |
| Speculative only after per-model bench UX | Medium | Flag exists; product guidance weak |
| Live **PP/TG/TTFT** in Settings/Diagnostics UI | Medium | Metrics may parse; product surface unclear |
| Built-in **llama-bench** widget fully productized | Medium | Commit mentions bench; verify UX completeness |
| `EFFECTIVE_CTX` true dynamic from live `-c` | Medium | Still constant `20480` in `agentConstants.ts` |
| iGPU partial offload experimental | Low–Med | Still CPU-only for shared |
| Binary update channel / freshness UX | Medium | Version bits ≠ continuous update product |
| Real MTP / draft-model pairs | High eng | Only ngram path when enabled |
| A/B `GGML_CUDA_GRAPH_OPT` | Low | Optional |

#### Definition of complete for “local speed product”

- [ ] L0+L1 verified with filled bench table on Win CUDA
- [ ] Diagnostics show last PP/TG/TTFT
- [ ] EFFECTIVE_CTX derived from active spawn `num_ctx`
- [ ] L2 only if product commits to MLX and/or exllama

---

### 2.4 `grok-mcp-skills-plan.md`

#### Skills — done

| Item | Evidence |
|------|----------|
| OpenLLM global skills root | `skills_commands.rs` → `…/openllm/skills` |
| Project `.openllm/skills` | Panel + discover + new skill dialog |
| Panel uses `discoverSkills` | `SkillsPanel.tsx` |
| Durable disable `skills.json` | `skillsConfig.ts` + AgentTab |
| Import / migrate legacy | Browse dialog migrate + import |
| Fast hot-path patterns | `FAST_SKILL_PATTERNS` |

#### Skills — still open

| Gap | Severity | Notes |
|-----|----------|--------|
| **Rules still `.kimchi/rules`** | High brand/consistency | `RulesPanel.tsx` — not OpenLLM-first |
| Full Claude Code / multi-preset import wizard polish | Medium | Import exists; preset UX may be incomplete |
| S2 auto-match skill nudge from user query | Low–Med | Not required for S0 |
| Skills marketplace | Low | Explicit non-goal v1 |
| Zero kimchi in **all** user-facing copy | Medium | Legacy migration UI OK; rules still primary kimchi |

#### MCP — done

| Item | Evidence |
|------|----------|
| Stdio framing (newline + Content-Length) | `mcp/transport.rs` |
| stderr capture + test_connection | manager/commands |
| Project + user `mcp.json` overlay | `mcp/config.rs` |
| Claude/Cursor import | config import path |
| Secret vault / telemetry commits | M3 commits (verify product toggles) |

#### MCP — still open

| Gap | Severity | Notes |
|-----|----------|--------|
| Full modern streamable-HTTP remote MCP | High for “Cursor parity” | SSE still thin |
| Marketplace preflight (Node/Python missing) | Medium | Clear install errors per OS |
| Per-server timeout overrides | Low–Med | Fixed timeouts |
| Real multi-OS smoke (GitHub MCP etc.) | High confidence | Not proven by this audit |
| Permission model fully productized in UI | Medium | Backend/heuristics vs polished UX |

#### Definition of complete

- [ ] Rules under `.openllm/rules` + migrate kimchi
- [ ] MCP remote transport documented + subset tested
- [ ] One marketplace server smoke on Win + Mac + Linux

---

### 2.5 `grok-multiplatform-audit.md`

#### Done

| Item | Evidence |
|------|----------|
| Release matrix exists | `.github/workflows/release.yml` |
| PR 3-OS compile gate | Commit “fast PR compile gate” |
| Skills/MCP openllm paths help cross-OS | Code |

#### Still open

| Gap | Severity | Notes |
|-----|----------|--------|
| **macOS notarization** | Critical for consumer Mac | Still ad-hoc / Gatekeeper docs |
| **Windows code signing** | High for consumers | SmartScreen |
| Manual QA checklist filled per release | High | §6 of multiplatform audit not a living sign-off |
| Linux distro matrix beyond Ubuntu CI | Medium | |
| Frameless window QA (traffic lights, Wayland) | Medium | |
| Local GGUF binary path verified per OS/arch | High | Especially Metal + CUDA variants |
| First-run prerequisites UX (Node for MCP, Git) | Medium | |

#### Definition of complete for multi-OS beta

- [ ] §6 checklist signed for Win + Mac + Linux once
- [ ] Mac: notarize **or** explicit “power user only” in installer UI
- [ ] Windows: signing plan or documented SmartScreen

---

## 3. Cross-cutting gaps (appear in multiple plans)

| Gap | Plans affected | Priority |
|-----|----------------|----------|
| Brand cleanup: **kimchi rules** remain | Skills, multiplatform | P0 product consistency |
| Dynamic context budget (UI + agent + server `-c`) | Speed, inference, agent | P1 |
| Eval / smoke automation for agent + MCP | Gaps, MCP, multiplatform | P1 |
| Observability (timings, PP/TG, run export) | Speed, inference, gaps | P1 |
| Signed/notarized distribution | Multiplatform | P0 for public Mac/Win consumers |
| God-component / architecture debt | Gaps | P2 eng |

---

## 4. Priority backlog (recommended order)

### P0 — Do before calling “plans complete” for beta

1. Migrate **Rules** to `.openllm/rules` (keep read of `.kimchi/rules` as legacy only).
2. Fill **multiplatform manual QA** once (Win primary).
3. Confirm **runtime diagnostics** (PP/TG/TTFT or bench) visible to power users.
4. Document **what is experimental** (fit, speculative, iGPU).

### P1 — Quality / confidence

5. `EFFECTIVE_CTX` / compaction budget from **live** `num_ctx`.
6. MCP marketplace **preflight** + one real server smoke per OS.
7. Agent multi-turn **eval** smoke in CI or nightly.
8. Agent-timing instrumentation flag.

### P2 — Stretch (not required for beta)

9. MLX backend (Mac).
10. exllama turbo (CUDA dense).
11. Split AgentChatPanel.
12. Durable pending edits + safer checkpoints.
13. Full remote MCP streamable HTTP.
14. Notarization + code signing.

---

## 5. “Done” matrix for stakeholders

| Claim | Safe to say today? |
|-------|-------------------|
| “Agent P0 correctness fixed” | **Mostly yes** |
| “Agent feels faster (prep/stream)” | **Yes, for warm projects** |
| “Local inference fully optimized L0–L3” | **No** — L0/L1 yes; L2 no |
| “Skills OpenLLM-native” | **Mostly yes** — rules still kimchi |
| “MCP production-grade like Cursor” | **No** — solid beta stdio |
| “Multi-OS public 1.0 ready” | **No** — compile ≠ ship trust |

---

## 6. Suggested next PR titles

```text
fix(rules): migrate RulesPanel to .openllm/rules + legacy kimchi read
fix(runtime): derive EFFECTIVE_CTX from active spawn num_ctx
feat(runtime): surface PP/TG/TTFT in Settings diagnostics
test(mcp): mock stdio server smoke + marketplace preflight
docs(release): fill multiplatform QA sign-off for vX.Y.Z
```

---

## 7. Appendix — quick evidence pointers

| Area | Paths |
|------|--------|
| Inference spawn | `src-tauri/src/local_runtime.rs`, `optimization.rs`, `models.rs` |
| Agent prep/stream | `src/components/CodingWindow/AgentChatPanel.tsx`, `agentPrepCache.ts` |
| Skills | `skills_commands.rs`, `SkillsPanel.tsx`, `skills.ts`, `skillsConfig.ts` |
| Rules (gap) | `src/components/AgentTab/RulesPanel.tsx` (`.kimchi/rules`) |
| MCP | `src-tauri/src/mcp/{transport,manager,config,commands}.rs` |
| Message upsert | `coding_commands.rs` `save_agent_message` |
| Multi-turn history | `src/lib/coding/chatHistory.ts` |

---

## 8. Related file (hardware targets)

NVIDIA DGX Spark and other NVIDIA workstations marketed for local LLMs: **`grok-nvidia-workstations-local-llm.md`** (out of scope for this gaps list).
