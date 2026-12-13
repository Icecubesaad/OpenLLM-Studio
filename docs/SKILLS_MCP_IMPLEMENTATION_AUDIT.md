# OpenLLM — Skills & MCP Implementation Audit

**Date:** 2026-08-16
**Scope:** Is the SKILLS and MCP implementation properly done? Can you import a folder containing multiple skills (do they all get imported)? Can all skill names be shown as slash commands so you can pick from there?

Sources cited inline as `path:line`. Primary sources only: the app's own code and specs (`src/lib/coding/…`, `src/components/…`, `src-tauri/src/…`, `archive/OPENLLM_AGENT_SPEC.md`).

---

## 1. Verdict up front

| Question | Answer |
|---|---|
| Is the SKILLS implementation properly done? | **Largely yes** — solid discovery/merge/injection pipeline, with two weak spots: folder import is single-skill-only, and `.openllm/skills.json`'s `imports` field is dead code. |
| Is the MCP implementation properly done? | **Yes** — config layering, transports, permissions, and progressive tool discovery are all present and coherent. Two small rough edges (see §4). |
| Can I import a folder that has different skills? Will all be imported? | **No.** `import_skill_from_path` imports exactly **one** skill per folder — the folder must itself contain a `SKILL.md`. A parent folder holding several skill subfolders is rejected with "No SKILL.md found in: …". No recursive/bulk import exists. |
| Will all skill names show in slash commands? | **Partially.** Typing `/skills` opens a picker that lists **every** discovered skill (name + description, filterable). But skills are **not** listed in the main `/` command menu — that menu is a fixed list of meta-commands (`/mcp`, `/skills`, `/compact`, …). See §5. |

---

## 2. Skills — what's implemented (and where)

### Discovery (TS, project + global merged)
- Project discovery scans `**/*.SKILL.md` and `.openllm/skills/**/*.md` via glob, plus direct listing of the known skill dirs `.agents/skills`, `.openllm/skills`, `.kimchi/skills` so gitignore can't hide them — `src/lib/coding/skills.ts:13,126`.
- Skill ids come from the path: `<dir>/SKILL.md` → the dir name; `<dir>/python.md` → `python` — `src/lib/coding/skills.ts:96-124` (the `deriveSkillId` tests at `src/lib/coding/skills.test.ts:122-128`).
- `loadAgentSkills` merges **global** skills (Rust `list_global_skills`) with **project** skills; project wins on id collision; disabled ids excluded — `src/lib/coding/skills.ts:401-455`.
- Agent-facing: `formatSkillDefinitions` builds the `<skills>` block injected into the model's system prompt, and `setAvailableSkills` registers them on the `ToolExecutor` so the `skill` tool resolves `skill_id` → full content — `src/components/CodingWindow/AgentChatPanel.tsx:3933-3935`, `src/lib/coding/toolExecutor.ts:577,1508-1540`.

### Global skills (Rust)
- Root is `<data_dir>/openllm/skills` — `src-tauri/src/skills_commands.rs:62-64`.
- `list_global_skills` treats a top-level dir with `SKILL.md` as a skill, or as a **category** whose direct children are skills (one level of recursion) — `src-tauri/src/skills_commands.rs:162-204`.
- Path-traversal guard on skill ids (`resolve_global_skill_dir` canonicalizes + checks the prefix) — `src-tauri/src/skills_commands.rs:208-229`.
- Legacy `~/.kimchi/skills` one-shot migration — `src-tauri/src/skills_commands.rs:300-330`.

### What's notably done well
- Dedupe by id across discovery paths (`skills.ts` `seenIds`).
- Disabled-skill persistence in `.openllm/skills.json` (`skillsConfig.ts`), seeded on project open and written on change — `src/components/AgentTab/AgentTab.tsx:176-180,523-528`.
- Frontend caches skill loads (30 s TTL) and has a fast project-only pattern list for the hot path — `src/lib/coding/agentPrepCache.ts:96-109`.

---

## 3. Skills — the folder-import answer (your Q2)

UI: Skills → **Import** opens a folder picker, then calls `importSkillFromPath(dir)` — `src/components/AgentTab/SkillsBrowseDialog.tsx:85-98` → `src/lib/coding/tauri.ts:155`.

Backend: `import_skill_from_path` — `src-tauri/src/skills_commands.rs:333-353`:

```rust
if !src.is_dir() { return Err("Not a directory: …"); }
if !is_skill_dir(&src) { return Err("No SKILL.md found in: …"); }   // is_skill_dir = dir contains SKILL.md
… copy_dir_all(&src, &dest)   // recursive copy into global root
if dest.exists() { return Err("Skill '…' already exists in OpenLLM skills"); }
```

Consequences for your exact scenario — **a folder containing different skills**:

1. **Only works for a single-skill folder.** The folder you point at must itself contain `SKILL.md`. If it's a parent folder with several skill subfolders, import **fails** — you get `No SKILL.md found in: <path>`. You would have to import each skill folder individually.
2. **No bulk import.** There is no code path that walks a tree and imports every `SKILL.md` it finds. `copy_dir_all` copies files, but discovery (`list_global_skills`) only recognizes directories that directly contain `SKILL.md`, so nested skill dirs copied inside another skill are silently invisible — `src-tauri/src/skills_commands.rs:162-204`.
3. **It's a copy, not a link.** Later edits to the source folder never sync; re-importing the same folder errors ("already exists"). To update, you must delete the installed copy first.
4. **Exact-case `SKILL.md` only.** Import/global listing accept uppercase `SKILL.md` only (`is_skill_dir`). The project-level loader is more lenient — it also accepts `skill.md` and `*.SKILL.md` — so a lowercase-only skill imports nowhere but works if you drop it directly under `.openllm/skills/` — `src/lib/coding/skills.ts:144-148` vs `src-tauri/src/skills_commands.rs:158`.
5. Minor: `.openllm/skills.json` declares an `imports` array, but nothing ever writes it (save always passes `imports: []`) — `src/components/AgentTab/AgentTab.tsx:528`. The "where did this skill come from" bookkeeping is unimplemented.

**If you want folder-with-many-skills import:** the change belongs in `import_skill_from_path` (or a sibling command): when the picked folder has no `SKILL.md`, walk it recursively, import every directory containing `SKILL.md`, and return the list of installed ids (the existing `list_global_skills` + `is_skill_dir` helpers already give you the pieces).

---

## 4. MCP — implementation review

### Architecture (mature)
- **Config layering:** user config `~/.openllm/mcp.json` + optional per-project overlay `<workspace>/.openllm/mcp.json`; project servers override user servers on the same name — `src-tauri/src/mcp/config.rs:24-64`.
- **Imports:** Claude Desktop / Cursor `mcp.json` (`mcpServers` map, stdio vs sse inferred from `url`) — `src-tauri/src/mcp/config.rs:196-280`.
- **Runtime manager:** lazy start, 60 s tools-cache TTL, circuit breaker (3 failures → 30 s open), per-server captured stderr surfaced in UI, telemetry tallies — `src-tauri/src/mcp/manager.rs:16-35,130-160`.
- **Transport + protocol:** stdio and SSE transports, JSON-RPC (in `src-tauri/src/mcp/transport.rs` / `protocol.rs`).
- **Progressive discovery:** when a server set exposes >30 tools the model gets the `search_mcp_tools` meta-tool instead of the full catalog; below the threshold, all tools are enumerated in the system message — `src/lib/coding/tools.ts:10,1337-1358`.
- **Tool surface + permissioning:** tools are namespaced `mcp_<server>__<tool>`; the executor parses them, applies mutating-tool permission checks, and the Rust `mcp_call_tool` re-checks the workspace scope and a mutating-name policy before invoking — `src/lib/coding/toolExecutor.ts:2632-2668`, `src-tauri/src/mcp/commands.rs:104-151`.
- **Secrets:** env tokens can be stored encrypted via the secret vault (`mcp_encrypt_secret`/`mcp_decrypt_secret`) — `src-tauri/src/mcp/commands.rs:169-177`.
- **Picker UX:** `/mcp` shows configured servers (running first), `/mcp manage` opens the full MCP panel, `/mcp "server" ask` tells the model to prefer that server — `src/components/AgentTab/AgentComposer.tsx:388-435`.

### Rough edges (not blockers)
1. `mcp_<server>__<tool>` parsing splits on the **first** `__` (`toolExecutor.ts:2634-2639`). A server *name* containing `__` breaks routing. Single underscores are fine by design.
2. Mutating-tool detection is a **substring heuristic** (`write|delete|remove|create|edit|patch|apply|run|exec|shell|command|spawn|kill|move|rename|copy`) in Rust (`commands.rs:97-104`) plus a regex in the TS tool list (`tools.ts:1264-1270`). It's permissive-by-design (ask/deny on anything name-like-mutating); a tool whose name doesn't hint at mutation can slip through as read-only.

The spec's MCP claim ("connect external MCP servers, per-tool permissions, progressive discovery") matches the code — `archive/OPENLLM_AGENT_SPEC.json` `capabilities.mcp`.

---

## 5. Slash commands & skills (your Q3)

### Current behavior
- The main `/` menu is a **fixed** list of meta-commands: `/mcp`, `/skills`, `/compact`, `/plan`, `/build`, `/auto`, `/lsp on|off|status`, `/help` — `src/components/AgentTab/AgentComposer.tsx:60-70` (the chat panel has a smaller fixed list — `src/components/CodingWindow/AgentChatPanel.tsx:5013-5023`).
- Typing `/skills` (bare) opens the **skill picker**, which lists **all** discovered skills (globals + project, deduped) with name and description, filterable by name or id — `AgentComposer.tsx:397,496,800`, `AgentChatPanel.tsx:3204,5048-5059`. Skills load via `loadAgentSkills({ workspaceRoot, patterns: FAST_SKILL_PATTERNS })` — `AgentComposer.tsx:132-139`.
- Selecting a skill inserts `/skills "<id>"`, which on send becomes `[Using Skill: <name>] …` — `AgentComposer.tsx:423,624-650`, `AgentChatPanel.tsx:3359-3363`.

So **all skill names already surface through the slash UI** — but only *behind* `/skills`. They are **not** individual entries in the `/` command list.

### What's missing for your request
1. Typing `/` does not show skills; you must know to type `/skills` first.
2. The `/skills` filter regex only accepts `[a-z0-9\s-]` (`AgentComposer.tsx:705`), so you can't filter by a name containing e.g. `_` or `.` — cosmetic, but it makes "just type the skill name" fail for those skills.
3. There is no `/skill <name>` style direct command.

### Suggested change (feature, not bug fix)
Merge the loaded `availableSkills` into the slash-command list: when `/` is typed with an empty query, show a "Skills" section under the meta commands (`/skills <name>` per skill, filtered by the same query). Reuse the existing `availableSkills` state already loaded in both `AgentComposer` and `AgentChatPanel`, and keep the `/skills <query>` picker as the fallback. This gives you exactly "all skill names show when I do slash commands so I can select from there."

---

## 6. Summary of actionable items

| # | Item | Where | Type |
|---|---|---|---|
| 1 | Bulk-import a folder of skills (walk subdirs with `SKILL.md`, import all, return ids) | `src-tauri/src/skills_commands.rs:333` (`import_skill_from_path`) | Feature (your Q2) |
| 2 | Accept `skill.md` / `*.SKILL.md` on import & global listing (match project loader) | `is_skill_dir` / `list_global_skills`, `skills_commands.rs:158,162` | Bug-ish parity fix |
| 3 | Show skill names directly in the `/` slash menu (Skills section) | `AgentComposer.tsx:60,466-485` + `AgentChatPanel.tsx:5013` | Feature (your Q3) |
| 4 | Loosen the `/skills` filter regex to allow `_`, `.`, etc. | `AgentComposer.tsx:705` | Polish |
| 5 | Populate `.openllm/skills.json` `imports` (or drop the field) | `AgentTab.tsx:528` | Cleanup |
| 6 | Handle `__` in MCP server names (split on last `__`, or forbid in name validation) | `toolExecutor.ts:2634` | Edge case |

