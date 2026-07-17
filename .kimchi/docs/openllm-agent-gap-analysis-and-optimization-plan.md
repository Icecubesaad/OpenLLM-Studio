# OpenLLM Studio Coding Agent — Gap Analysis & Optimization Plan

**Date:** 2026-07-02  
**Scope:** Desktop coding agent (React + Tauri + local/cloud LLMs)  
**Competitors reviewed:** OpenCode, OpenAI Codex CLI, Anthropic Claude Code

---

## 1. Executive Summary

OpenLLM Studio already has a surprisingly complete agent harness for a v0.1.x product: multi-model support, model-tiered tool allowlists, subagents, stuck-detection, codebase indexing, MCP marketplace, plan/build/auto modes, pending-edit review, and provider-specific prompts. However, compared with the leading open/closed agents shipping in 2026, it is missing the **project-knowledge layer**, **loop-engineering primitives**, **sandbox/approval depth**, **git/CI workflow integration**, and **multi-agent orchestration** that separate a "chat with tools" from a reliable autonomous engineer.

The biggest leverage is not adding more tools, but upgrading the *harness*: how context is managed, how the agent remembers project rules, how it verifies work, and how it recovers from failure.

---

## 2. Current OpenLLM Agent (Strengths)

| Area | What exists |
|------|-------------|
| **UI** | Desktop IDE: file explorer, Monaco editor, terminal, diff viewer, pending edits bar |
| **Models** | Local GGUF via llama.cpp, cloud via OpenRouter; model-tier inference (limited/standard/full/cloud) |
| **Agent modes** | `plan` (read-only), `build` (full tools), `auto` (skip approvals) |
| **Tools** | 18+ tools: read/write/edit/patch, grep/glob/search, run_command/tests, webfetch/websearch, LSP, process tools, MCP tools |
| **Subagents** | `task` tool with mutex isolation, context seed, custom agents from `.openllm/agents/*.md` |
| **Loop safety** | Stuck detection, oscillation/repeat detection, output limits, binary-file guards, plan-mode guards |
| **Context** | Codebase index, project-context detection, provider-specific system prompts, context packer |
| **Verification** | Inferred verification commands per edited-file extension, post-edit LSP diagnostics |
| **MCP** | Marketplace with 20+ servers, live tool discovery, namespaced tool calls |

---

## 3. Competitor Snapshot (2026)

### Claude Code (Anthropic)
- **Project knowledge:** `CLAUDE.md` (root + subdirectory), user/global rules, auto-memory under `~/.claude/projects/MEMORY.md`.
- **Skills:** `SKILL.md` files — loadable, invocable workflows (`/deploy`, `/code-review`).
- **Subagents & teams:** Built-in Explore/Plan agents, custom subagents, **agent teams** (peer sessions with shared tasks + messaging), **dynamic workflows** (scripted orchestration of 10s–100s of subagents).
- **Execution modes:** Read-only, auto (classifier-gated), `--dangerously-skip-permissions`, worktree isolation, background agents (`/bg`).
- **Verification/CI:** GitHub/GitLab CI monitoring, native `gh` integration, test loops until green.
- **Extensibility:** Hooks (pre/post-tool, lifecycle), MCP, plugins/marketplace.
- **Context management:** Compaction at ~92%, memoized CLAUDE.md, skill budget system.

### Codex CLI / App / Cloud (OpenAI)
- **Sandboxing:** OS-enforced boundaries — Seatbelt (macOS), bubblewrap (Linux/WSL), Windows sandbox.
- **Approval policies:** `--sandbox read-only | workspace-write | danger-full-access` × `--ask-for-approval untrusted | on-request | never`.
- **Subagents:** Parallel agent threads (`/agent`), custom agents, inherits sandbox/approvals.
- **Surfaces:** CLI TUI, desktop app, IDE extension, Codex Cloud (managed containers), Slack integration.
- **Programmability:** Codex SDK (`@openai/codex-sdk`), `codex exec`, GitHub Action, MCP server mode.
- **Workflows:** `/plan`, image inputs, local review agent, web search, resume/fork threads.

### OpenCode (open source)
- **Project rules:** `AGENTS.md` (project + global) with `/init` generator; Claude-compatible `CLAUDE.md` fallback.
- **Skills:** `SKILL.md` with YAML frontmatter, loaded on-demand via native `skill` tool.
- **Agents:** Build/Plan primary agents, General/Explore subagents, custom agents via `@` mention.
- **Multi-session:** Multiple parallel agents on the same project, share links for sessions.
- **Model flexibility:** 75+ providers via Models.dev, local models, Copilot/ChatGPT auth.
- **Surfaces:** Terminal, desktop beta, IDE extension.

---

## 4. Gap Analysis — Where OpenLLM Falls Short

### 4.1 Project Knowledge Layer (HIGH IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| No auto-loaded project rules file | `AGENTS.md` / `CLAUDE.md` | None; only hard-coded system prompt |
| No user/global rules | `~/.config/opencode/AGENTS.md`, `~/.claude/CLAUDE.md` | None |
| No skills system | `.claude/skills/*/SKILL.md`, `.opencode/skills/*/SKILL.md` | Custom agents via `.openllm/agents/*.md`, but no on-demand skill tool |
| No auto-memory of corrections/preferences | `~/.claude/projects/<repo>/MEMORY.md` | None; each session starts blank |

**Effect:** The agent repeats mistakes every session, ignores repo conventions, and cannot run reusable workflows.

### 4.2 Loop Engineering & Context Management (HIGH IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| Basic compaction | Claude Code compacts at ~92% preserving key facts | Has `compaction` subagent but no deterministic trigger/budget |
| No context-quality scoring | Token bar only (~chars/4) | `ContextToken` component exists, but no proactive summarization |
| No explicit plan-execute-verify loop | Plan → act → verify gates | Phases are cosmetic UI labels; agent decides freely |
| No verification gate enforcement | `run_tests`/`tsc` is suggested, not required | Verification commands inferred but not auto-run after edits |
| No failure-diagnosis loop | On test failure, agent reads errors and retries | Depends on model initiative; no structured repair loop |
| No checkpointing/rollback per step | Rollback current-step edits exists | Good, but no git checkpoint before risky ops |

### 4.3 Multi-Agent Orchestration (MEDIUM-HIGH IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| Subagents serialized by mutex | Claude/Codex run parallel subagents | Mutex prevents concurrent model calls in same session |
| No agent teams / peer sessions | Agent teams with shared task list + messaging | Not present |
| No dynamic workflows | Claude writes JS orchestration scripts | Not present |
| No background tasks | `claude --bg`, `/bg` | Not present |

### 4.4 Sandboxing, Approvals & Security (HIGH IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| No OS-level command sandbox | Codex Seatbelt/bubblewrap/Windows sandbox | Commands run directly in workspace terminal |
| Approval is per-tool, not tiered | Read-only / workspace-write / full-access presets | `ask/allow` per tool only |
| No destructive-op classifier | Claude auto mode uses classifier for risky ops | Auto mode skips all approvals (dangerous) |
| No workspace trust model | Codex asks "Trust this directory?" on first open | None |
| Secrets in localStorage | Secure keychain planned in roadmap | Still localStorage (per V2 roadmap) |

### 4.5 Git, CI & Collaboration Workflow (MEDIUM-HIGH IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| No git tools | `git status`, `git diff`, `git commit`, branch tools | `run_command` only; no semantic git tools |
| No PR/code review flow | Codex review agent, Claude `/code-review` skill | Not present |
| No CI integration | Claude monitors GitHub/GitLab checks | Not present |
| No session share links | OpenCode share links, Claude artifacts | Not present |
| No conversation export | Markdown/JSON export | Not present |

### 4.6 Surfaces, SDK & Ecosystem (MEDIUM IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| Desktop only | Terminal + desktop + IDE extension | Desktop only |
| No SDK / programmatic API | `@openai/codex-sdk` | None |
| No MCP-as-client embeddability | Codex MCP server mode | Agent consumes MCP, not exposed as MCP server |
| No Slack/team integration | Codex Slack, Claude teams | None |

### 4.7 Model & Evaluation Infrastructure (MEDIUM IMPACT)

| Gap | Competitor pattern | OpenLLM status |
|-----|-------------------|----------------|
| No built-in benchmark harness | SWE-bench style eval, regression tests | Has `tests/agent-performance/` but no systematic suite |
| No model capability database | OpenCode Zen, Codex validated models | Tier system is heuristic by parameter count |
| No task-aware model routing | Small model for search, large for architecture | Same model for whole session |
| No token/cost tracking | Cost dashboard per message | Token bar only, no cost |

---

## 5. Optimization Plan

**Theme:** Turn OpenLLM from a "chat-driven tool executor" into a "project-aware, self-correcting agent harness."

### Phase A — Agent Harness Foundations (4–6 weeks)

**Goal:** Close the biggest reliability and context gaps.

| Initiative | What to build | Files likely touched |
|------------|---------------|----------------------|
| **A1. Project rules (`AGENTS.md`)** | Load `AGENTS.md` from workspace root and `~/.config/openllm/AGENTS.md` at session start; fallback to `CLAUDE.md` for Claude Code migrants. Inject into system prompt with a budget (first N lines / chars). | `src/lib/coding/rules.ts`, `AgentChatPanel.tsx`, new prompt section |
| **A2. Skill system (`SKILL.md`)** | Discover `.openllm/skills/<name>/SKILL.md` and `~/.config/openllm/skills/<name>/SKILL.md`; expose a `skill` tool that loads the full body on demand. Frontmatter: name, description, audience. | `src/lib/coding/skills.ts`, `tools.ts`, `toolExecutor.ts` |
| **A3. Auto-memory** | After user corrections / rejections, append concise notes to `.openllm/memory.md` (or `~/.openllm/projects/<hash>/memory.md`). Load first 200 lines at session start. | `src/lib/coding/memory.ts`, `AgentChatPanel.tsx` |
| **A4. Structured verification gate** | After every write/edit/patch, run inferred verification commands automatically (or prompt if `ask`). If verification fails, enter a `repair` phase with last errors injected. | `src/lib/coding/verification.ts`, agent loop, `AgentChatPanel.tsx` |
| **A5. Git-aware harness** | Add git tools: `git_status`, `git_diff`, `git_commit`, `git_branch`, `git_checkout`. Auto-stage changes before verification, suggest commit when task completes. | `src/lib/coding/gitTools.ts`, `tools.ts`, `toolExecutor.ts`, Tauri commands |
| **A6. Tiered approval / sandbox design** | Define trust levels: `read-only`, `workspace-write`, `full-access`. Block destructive commands outside workspace. Long-term add OS sandbox; short-term add path validation + command denylist. | `permissions.ts`, `toolExecutor.ts`, UI trust toggle |

### Phase B — Loop Engineering & Reliability (3–4 weeks)

**Goal:** Reduce infinite loops, context rot, and agent abandonment.

| Initiative | What to build | Files likely touched |
|------------|---------------|----------------------|
| **B1. Deterministic compaction** | Trigger compaction when context > 70% budget. Preserve: file paths, decisions, todo state, last verification results, errors. Use small/cheap model for summary. | `subagents.ts`, `agentConstants.ts`, `AgentChatPanel.tsx` |
| **B2. Plan-execute-verify state machine** | Reintroduce lightweight phases: `explore → plan → edit → verify → repair → complete`. Gate only the *verification* step (must run after writes). | `agentState.ts`, agent loop |
| **B3. Failure diagnosis loop** | On test/build failure, capture output, rank likely files, inject concise error context, and retry up to N times with cooldown. | `verification.ts`, `stuckDetection.ts`, agent loop |
| **B4. Loop-health telemetry** | Track per-task metrics: steps, token use, stuck-score peaks, verification failures, user interventions. Surface in UI. | New `src/lib/coding/telemetry.ts`, UI panel |
| **B5. Resume / fork sessions** | Persist full message + edit state to SQLite; allow "resume last session" and "fork from message N". | Tauri DB commands, `AgentChatPanel.tsx` |

### Phase C — Multi-Agent & Advanced Execution (4–6 weeks)

**Goal:** Parallelize work and support longer, unattended tasks.

| Initiative | What to build | Files likely touched |
|------------|---------------|----------------------|
| **C1. Parallel subagents** | Remove per-session model mutex for read-only subagents; allow concurrent `explore`/`plan` tasks. Use work-queue for write subagents. | `subagents.ts`, mutex logic |
| **C2. Agent teams / background tasks** | Spawn independent coding sessions in the app; show dashboard with status. Support `/bg`-style background runs with notifications. | New components, session manager |
| **C3. Dynamic workflows (v1)** | Let agent write a JSON orchestration plan and execute N parallel `explore`/`general` subagents, then summarize. Keep simple: no JS runtime yet. | New workflow parser + executor |
| **C4. Code-review skill** | Built-in `code-review` skill that reads diff and checks security/quality/tests/bugs in parallel subagents. | `skills.ts`, subagent prompts |

### Phase D — Ecosystem & Platform Expansion (6–8 weeks)

**Goal:** Expand addressable surface and enterprise appeal.

| Initiative | What to build |
|------------|---------------|
| **D1. Terminal interface** | Lightweight TUI version of the agent for keyboard-first users |
| **D2. Evaluation harness** | Run a fixed suite of tasks (create component, fix bug, refactor) against each supported model; score pass-rate + token-use + time |
| **D3. Token/cost dashboard** | Per-message and per-session token/cost estimates; model speed metrics |
| **D4. Conversation export/share** | Markdown/JSON export; optional encrypted share link |
| **D5. Secure keychain storage** | Migrate API keys from localStorage to OS keychain |
| **D6. Air-gapped mode** | Toggle blocking all outbound network; visual indicator |

---

## 6. Prioritization Matrix

| Initiative | User Impact | Competitive Parity | Implementation Risk | Recommended Phase |
|------------|-------------|-------------------|---------------------|-------------------|
| `AGENTS.md` / rules | High | Must-have | Low | A |
| Skills system | High | Must-have | Low-Medium | A |
| Auto-memory | High | High differentiation | Low | A |
| Verification gate | High | Must-have | Medium | A |
| Tiered approvals | High | Must-have | Medium | A |
| Git tools | High | High parity | Medium | A |
| Compaction | High | Must-have | Medium | B |
| Plan-execute-verify | High | Must-have | Medium | B |
| Parallel subagents | Medium-High | Catching up | Medium-High | C |
| Background tasks | Medium | Differentiation | High | C |
| Terminal interface | Medium | Ecosystem | Medium | D |
| Evaluation harness | High for product | Validation | Medium | D |

---

## 7. Success Metrics

| Metric | Current target (V2 roadmap) | Optimized target |
|--------|----------------------------|------------------|
| Agent task completion rate | > 80% | > 90% on benchmark suite |
| Crash-free session rate | > 99% | > 99.5% |
| User interventions per task | unmeasured | < 1.5 for routine tasks |
| Loop iterations to completion | unmeasured | -30% median |
| Repeat-error loops | occasional | < 2% of tasks |
| Time to first token (local) | < 3s | keep < 3s |

---

## 8. Risks & Dependencies

1. **Tauri/Rust surface area grows** — git tools, sandbox, keychain all need Rust commands. Consider scoping Rust work carefully or leveraging existing crates.
2. **Local model constraints** — Large context budgets for rules/skills may hurt 3B-7B models; need aggressive tiering and truncation.
3. **Auto mode safety** — Skipping approvals is already implemented; adding classifier gating or OS sandbox is non-trivial.
4. **UI complexity** — Multi-session/background tasks require new panels; keep v1 minimal.
5. **Maintenance burden** — Each new primitive (skills, hooks, memory) needs docs and tests.

---

## 9. Recommended First 30 Days

1. **Week 1:** Implement `AGENTS.md` loading + rules injection; add skill discovery and `skill` tool.
2. **Week 2:** Add auto-memory write on rejection/correction; load memory at session start.
3. **Week 3:** Build structured verification gate (auto-run after writes; repair loop on failure).
4. **Week 4:** Add git tools + basic tiered approval model (read-only / workspace-write / full-access).

This delivers the **highest-leverage harness upgrades** before moving to parallel agents or new surfaces.

---

## 10. Open Questions for You

Before implementation, I'd like to confirm:

1. **Scope priority:** Should Phase A (harness/rules/skills/memory/verification/git) be the first milestone, or do you want a different ordering?
2. **Surface expansion:** Is a terminal/CLI interface valuable for OpenLLM, or should we stay desktop-only for now?
3. **Safety model:** How important is OS-level sandboxing vs. path validation + approval prompts? OS sandbox requires significant Rust work.
4. **Memory location:** Should auto-memory live inside the workspace (`.openllm/memory.md`, shareable with team) or outside (`~/.openllm/projects/...`, private)?
5. **Open source alignment:** OpenCode is open-source and has 180K+ stars; should we align with its `AGENTS.md` / `SKILL.md` conventions for ecosystem compatibility?
