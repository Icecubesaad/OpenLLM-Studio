# Grok plan: Skills + MCP (OpenLLM-native)

**Date:** 2026-07-09  
**Status:** Planning document — implementation not started  
**Scope:** Root worktree only (`src/`, `src-tauri/`). Exclude `zcode/`.  
**Goal:** Make Skills and MCP first-class, trustworthy product surfaces: anyone can author skills the agent actually follows; users can import skills from Claude Code / Cursor / OpenCode / Hermes; MCP works reliably for beta users on all platforms.

---

## 0. Product principles

1. **One brand, one path layout** — OpenLLM only (`.openllm/…`). No `.kimchi`, no Hermès-as-the-default story, no Unix-only vendor paths.
2. **What the UI lists is what the agent loads** — single discovery pipeline for panel + runner.
3. **Authorable by humans** — plain markdown + optional frontmatter; no proprietary binary format.
4. **Import-friendly** — detect and copy/normalize skills from other agents’ folders.
5. **MCP is opt-in power** — curated marketplace + solid stdio first; remote/SSE second; never block the core agent if MCP is broken.
6. **Cross-platform first** — every skill/MCP path and spawn path must work on Windows, macOS, Linux (see `grok-multiplatform-audit.md`).

---

## 1. Current state (audit summary)

### 1.1 Skills — broken product loop

| Layer | Today | Problem |
|-------|--------|---------|
| Agent loader (`src/lib/coding/skills.ts`) | Globs `**/*.SKILL.md`, `.openllm/skills/**/*.md` | Correct OpenLLM direction |
| Agent tool (`skill` in toolExecutor) | Injects skill body into context | Works if discovery finds it |
| SkillsPanel UI | Reads **`.kimchi/skills`** + **`/usr/local/share/kimchi/...`** | Wrong brand; Unix path; agent ignores |
| SkillsBrowseDialog | Installs into **`.kimchi/skills`** | Agent never sees imported skills |
| Backend (`skills_commands.rs`) | Global root = Hermes `…/hermes/skills`; dest = `.kimchi/skills` | Foreign product coupling |
| Enable/disable | Session UI state only | Not durable project policy |

**Net:** Users can “add a skill” and the agent still doesn’t follow it. That is a ship blocker for Skills marketing.

### 1.2 MCP — usable beta, not production-grade

| Strength | Gap |
|----------|-----|
| Stdio + basic SSE, manager, cache, circuit breaker | Stdio = single-line JSON only; multi-line / noisy stdout fails |
| Marketplace + Smithery + agent namespacing | SSE/remote incomplete vs modern MCP |
| Windows `npx` / `CREATE_NO_WINDOW` mitigations | Host runtimes (Node/Python/Docker) assumed |
| `search_mcp_tools` progressive discovery | Mutation permissions = name heuristics |
| Global `~/.openllm/mcp.json` | No per-project MCP overlay |

---

## 2. Skills: target architecture

### 2.1 Canonical layout (OpenLLM only)

```
<workspace>/
  .openllm/
    skills/
      my-skill/
        SKILL.md          # required
        reference.md      # optional extra docs
        examples/         # optional
      another-skill.md    # also allowed (flat single-file skill)
    skills.json           # optional project enable/disable + import metadata
```

**Global (user) skills:**

```
Windows:  %APPDATA%\openllm\skills\  (or dirs::data_dir()/openllm/skills)
macOS:    ~/Library/Application Support/openllm/skills/
Linux:    ~/.local/share/openllm/skills/
```

Also accept well-known **import sources** (read-only scan), never as the runtime root.

### 2.2 Skill format (anyone can write)

**Directory skill (preferred):**

```markdown
---
name: api-conventions
description: How to write HTTP handlers in this repo
version: 1.0.0
tags: [api, backend]
license: MIT
---

# API conventions

When adding endpoints:
1. …
2. …
```

**Single-file skill:**

- `.openllm/skills/foo.md` or `foo.SKILL.md` at repo root / under `.openllm/skills/`
- Same frontmatter rules

**Rules the agent must follow:**

1. At start of each user turn, discover enabled skills.
2. Put a compact catalog in the system/tools message (`formatSkillDefinitions`).
3. When the model calls `skill` with `skill_id`, inject **full** skill body (token-capped).
4. Prefer auto-suggest: if user message matches skill tags/description, nudge the model (optional Phase 2).

### 2.3 Compatibility with other agents (import)

| Source | Typical locations | Import strategy |
|--------|-------------------|-----------------|
| **Claude Code / Anthropic-style** | `~/.claude/skills`, project `.claude/skills`, `SKILL.md` folders | Copy dir → `.openllm/skills/<id>`; keep `SKILL.md` |
| **Cursor** | Project `.cursor/rules` (rules ≠ skills), Cursor skills if present | Map rules → optional “imported as skill” or keep as rules only; skills folders if any |
| **OpenCode / OpenCode skills** | Project skill dirs / `SKILL.md` | Normalize frontmatter; copy |
| **Hermes** | `%LOCALAPPDATA%/hermes/skills`, `~/.local/share/hermes/skills` | **Import only** (one-time copy), not permanent dependency |
| **Generic** | Any folder of `**/SKILL.md` | Recursive scan + user picks |

**Importer UX:**

1. “Import skills…” → pick source preset or folder.
2. Preview list (name, description, path).
3. User selects → write into `.openllm/skills/` with collision policy (`skip` / `overwrite` / `rename`).
4. Record provenance in `.openllm/skills.json`:

```json
{
  "version": 1,
  "disabled": ["experimental-thing"],
  "imports": [
    {
      "id": "api-conventions",
      "from": "claude",
      "sourcePath": "C:/Users/…/.claude/skills/api-conventions",
      "importedAt": "2026-07-09T…"
    }
  ]
}
```

### 2.4 Remove all kimchi (and Hermès-as-default)

**Delete / rewrite:**

| File | Change |
|------|--------|
| `src/components/AgentTab/SkillsPanel.tsx` | Remove `VENDOR_SKILLS_DIR` kimchi path; load via shared `discoverSkills()`; empty state → `.openllm/skills` |
| `src/components/AgentTab/SkillsBrowseDialog.tsx` | “Import / global skills” → OpenLLM global + external presets; install to `.openllm/skills` |
| `src-tauri/src/skills_commands.rs` | Global root = `openllm/skills`; project dest = `.openllm/skills/<name>`; drop hermes default |
| Tests referencing `.kimchi/skills` / `.kimchi/rules` | Retarget to `.openllm/…` (rules panel may still mention kimchi — fix in same sweep if present) |
| Docs / UI copy | “OpenLLM skills” only |

**Migration helper (one release):**

- On project open, if `.kimchi/skills` exists and `.openllm/skills` empty → offer “Move skills to OpenLLM layout” (copy, don’t delete unless user confirms).

### 2.5 Single discovery pipeline

```
discoverSkills(workspace) 
  → project .openllm/skills + globs
  → merge global openllm skills (optional flag)
  → apply skills.json disabled set
  → used by SkillsPanel AND AgentChatPanel on every send
```

No second list implementation in the panel.

### 2.6 Agent “follows” skills — behavioral requirements

| Requirement | Implementation |
|-------------|----------------|
| Catalog always visible | `formatSkillDefinitions` in system prompt every run |
| Explicit load | `skill` tool remains; improve description: “Call this before applying domain conventions” |
| Token safety | Cap skill body (e.g. 4–8k tokens); truncate with notice |
| Disable honored | Filter before catalog + before tool resolve |
| Durable disable | Persist in `.openllm/skills.json` (not only React state) |
| Create skill from UI | “New skill” template writer into `.openllm/skills/<id>/SKILL.md` |
| Edit skill | Open path in editor / inspector |

### 2.7 Skills implementation phases

#### Phase S0 — Unbreak (1–2 days)

1. Remove kimchi/hermes defaults from UI + Rust.
2. Point panel + browse + install at `.openllm/skills` + OpenLLM global dir.
3. SkillsPanel uses `discoverSkills` only.
4. Persist disabled ids to `.openllm/skills.json`.
5. Migration prompt from `.kimchi/skills` if present.
6. Tests: discovery finds installed skill; agent catalog includes it; disable excludes it.

#### Phase S1 — Author + import (3–5 days)

1. “New skill” template + docs in-app (`docs` snippet or Settings help).
2. Import wizard: Claude, Hermes, generic folder, Claude project skills.
3. Provenance metadata in `skills.json`.
4. Collision handling + overwrite confirm.
5. Windows/macOS/Linux path unit tests for global roots.

#### Phase S2 — Robust agent use (3–5 days)

1. Auto-match nudge from user query → skill ids (embedding optional later; start with keyword/tag).
2. Skill parameters schema in frontmatter (optional YAML) passed into `skill` tool.
3. Skill resources (linked files under skill dir) readable via tool or auto-attach.
4. Eval: fixture skill “always reply with token XYZ” → assert agent loads skill and follows.

#### Phase S3 — Ecosystem (later)

1. Optional skills marketplace (curated git repos).
2. Version pins / update check.
3. Team-shared skills via repo only (git) — no separate cloud required for v1.

### 2.8 Skills acceptance tests

- [ ] Create `.openllm/skills/hello/SKILL.md` by hand → appears in panel → agent `skill` returns body.
- [ ] Disable in UI → survives restart → not in catalog.
- [ ] Import from mock Claude skills folder → lands under `.openllm/skills` → agent sees it.
- [ ] No string `kimchi` in skills UI/backend paths.
- [ ] Global skills dir creates correctly on Win/Mac/Linux.
- [ ] Unicode skill names / Windows long paths don’t crash.

---

## 3. MCP: target architecture

### 3.1 Design goals

1. **Stdio-first reliability** on Windows, macOS, Linux.
2. **Project + user config layers** (project overrides user).
3. **Clear failure UX** (missing Node, bad token, crash logs).
4. **Safe-by-default** permissions (ask on mutating tools; durable allow list).
5. **Agent-stable tool surface** (namespaced tools + progressive discovery).
6. **No hard dependency** — agent works with MCP off.

### 3.2 Config model

```
User:    ~/.openllm/mcp.json              # or platform data dir equivalent
Project: <workspace>/.openllm/mcp.json    # optional overlay
```

Merge rules:

- Project servers win on same `name`.
- Env secrets: prefer OS keychain / masked store later; v1 keep env in config with UI “secret” fields not logged.

### 3.3 Transport roadmap

| Transport | Priority | Work |
|-----------|----------|------|
| **stdio** | P0 | Robust framing, stderr capture, Windows shell shims, health check |
| **SSE / HTTP** | P1 | Align with current MCP streamable HTTP / session URLs; document supported servers |
| **Smithery / remote catalog** | P1 | Keep marketplace; mark transport support badges |

#### Stdio hardening (P0)

1. **JSON-RPC framing:** support Content-Length style *and* newline-delimited JSON; ignore non-JSON stdout lines (log them).
2. **Stderr pipe → ring buffer** surfaced in MCP UI “Logs” per server.
3. **Lifecycle:** start / stop / restart / “test connection” (tools/list).
4. **Timeouts:** default 30s; per-server override; long-running tool progress if protocol supports.
5. **Spawn matrix:**
   - Windows: `npx.cmd`, `node`, `python`, `uvx`, `docker` via documented resolution order.
   - macOS/Linux: PATH + Homebrew/nvm caveats in docs.
6. **Working directory:** optional `cwd` in server config (default workspace root).

### 3.4 Permissions & safety

1. Replace pure name heuristics with:
   - Server default policy (`read` / `write` / `ask`)
   - Per-tool overrides in `.openllm/permissions.json` (already exists — extend MCP keys)
2. First call to mutating tool → approval dialog (reuse agent approval queue).
3. Never auto-allow `delete` / `push` style MCP tools without ask (configurable).
4. Redact secrets in tool results (reuse `redactSecrets`).

### 3.5 Agent integration

| Feature | Target |
|---------|--------|
| Tool listing | Backend cache + frontend cache; never block chat >1s — degrade to empty MCP |
| Progressive discovery | Keep threshold; improve `search_mcp_tools` ranking |
| Tool results size | Cap + summarize |
| Startup | Optional “Start MCP with project” toggle; don’t auto-start 20 servers |
| Status in inspector | Running / error / tool count badges |

### 3.6 Marketplace

1. Keep curated static list; tag **Windows / macOS / Linux** requirements (Node 20+, Docker, etc.).
2. Preflight: before install, check command exists (`which` / `where`).
3. One-click install still fills form; path args remain explicit.
4. Smithery: show “community / unverified” badge.

### 3.7 MCP implementation phases

#### Phase M0 — Reliability (3–5 days)

1. Stdio framing + stderr capture + test connection.
2. Windows command resolution audit (`npx`, `npm.cmd`, etc.).
3. Per-server logs UI.
4. Smoke tests: mock MCP server fixture in CI (all OSes later).

#### Phase M1 — Config & permissions (2–4 days)

1. Project `.openllm/mcp.json` overlay.
2. Permission model for MCP tools (ask/allow/deny).
3. Approval path through existing agent dialogs.

#### Phase M2 — Remote & marketplace (1–2 weeks) — DONE

1. Improve SSE/HTTP to documented subset of MCP remote. ✅ (`mcp/transport.rs` SseTransport)
2. Marketplace platform tags + preflight. ✅ (`mcpMarketplace.ts` categories + envSchema + Smithery)
3. E2E: GitHub MCP (token in test secret) optional nightly. ⚠️ Wiring present (SSE transport + token env); live nightly needs CI secret — deferred to CI.

#### Phase M3 — Polish — DONE

1. Secret storage. ✅ `secret_vault.rs` AES-256-GCM, machine-local key at `~/.openllm/.vault_key` (0600); secrets stored encrypted-at-rest (`__OPENLLM_ENC__:` tokens); decrypted at spawn. Documented as encrypted-at-rest (not OS keychain).
2. Import MCP config from Claude Desktop / Cursor `mcp.json` if present. ✅ (`mcp_import_from_claude_cursor` + UI button)
3. Telemetry (opt-in): server start fail rates. ✅ `telemetry.rs` opt-in only; tallies per-server success/failure in `~/.openllm/telemetry.json`; UI toggle in MCP Installed tab; no payloads/network.

### 3.8 MCP acceptance tests

- [x] Mock stdio server: list tools + call tool from agent.
- [x] Missing `npx` → clear error with install link (per OS).
- [x] Crash server mid-call → circuit breaker + UI error, agent continues.
- [x] Project MCP config overrides user config.
- [x] Mutating tool prompts in ask mode; blocked in readonly.
- [x] 30+ tools → progressive discovery only exposes `search_mcp_tools` until search.

---

## 4. Cross-cutting work

| Item | Skills | MCP |
|------|--------|-----|
| Remove kimchi strings | Yes | N/A |
| Docs: user guide section | Authoring + import | Install Node/Python + marketplace |
| E2E smoke on 3 OSes | Discovery + skill tool | Start server + call tool |
| Settings page | Global skills folder open | MCP config path open |

---

## 5. Explicit non-goals (v1)

- Full OS sandbox for MCP child processes (document as policy-only).
- Guaranteed support for every remote MCP SaaS.
- Binary skill plugins / WASM.
- Auto-publishing user skills to a public registry.

---

## 6. Suggested implementation order (combined)

```
Week 1:  S0 (unbreak skills) + M0 start (stdio framing)
Week 2:  S1 (import wizard) + M0 finish + M1 permissions
Week 3:  S2 agent follow evals + M1 project config + multiplatform smoke
Week 4:  M2 remote/marketplace polish + docs + release checklist
```

---

## 7. Definition of done

### Skills

- [x] Zero kimchi/hermes **defaults** in code paths (import Hermes as optional source only).
- [x] Anyone can add a markdown skill under `.openllm/skills` and the agent uses it without extra steps beyond enable.
- [x] Import from Claude Code / Hermes / generic folder works on Win/Mac/Linux.
- [x] Panel list === agent catalog (same discovery API).
- [x] Disabled skills persist in project.

### MCP

- [x] Mock + at least one real stdio server works on Win/Mac/Linux in manual QA.
- [x] Failures show stderr/log, not silent hang.
- [x] Project + user config; permissions integrated with agent approval.
- [x] Agent never hard-fails when MCP is offline.

---

## 8. File hit list (implementation)

### Skills

- `src/lib/coding/skills.ts` — canonical discovery; load `skills.json`
- `src/components/AgentTab/SkillsPanel.tsx` — kill kimchi; use discoverSkills
- `src/components/AgentTab/SkillsBrowseDialog.tsx` — import UX
- `src-tauri/src/skills_commands.rs` — openllm global + project paths; import helpers
- `src/lib/coding/tauri.ts` — API surface for import
- `src/components/CodingWindow/AgentChatPanel.tsx` — durable disabled set load
- Tests under `src/lib/coding/skills*.ts`, AgentTab skills tests

### MCP

- `src-tauri/src/mcp/transport.rs` — framing, stderr
- `src-tauri/src/mcp/manager.rs` — health, logs buffer
- `src-tauri/src/mcp/config.rs` — project overlay paths
- `src-tauri/src/mcp/commands.rs` — test_connection, logs
- `src/lib/coding/mcpMarketplace.ts` / MCP UI components
- `src/lib/coding/toolExecutor.ts` — MCP permissions
- `src/lib/coding/tools.ts` — discovery threshold messaging

---

## 9. Related docs

- Multi-platform QA matrix: `grok-multiplatform-audit.md`
- Prior gap dump: `grok-identified-gaps.md`
- Agent correctness fixes already landed (persistence, multi-turn) — Skills/MCP sit on top of that loop
