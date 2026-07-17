# Plan: Skills browse/add dialog + streamdown in right sidebar + close out MCP/filesystem/session

## Context — corrected recon (the hand-off prompt was stale)

Before executing I read the actual code. Several "new" tasks are already
implemented from a prior session; the real gaps are smaller than the prompt
claimed. Verified facts (not assumptions):

- **Package name**: `streamdown` v2.5.0 is the correct package. `@vercel/streamdown`
  does NOT exist (npm 404). `streamdown` is ALREADY a dependency in package.json
  AND already imported/used in `MarkdownMessage.tsx` and `AgentChatPanel.tsx`.
  → Task 3 (install streamdown + render Markdown) is essentially DONE. Need only
  to wire it into one right-sidebar panel as requested.
- **MCP UI already exists & is rich**: `McpPage` (opened by SessionSidebar
  "Skills & Tools" via `onOpenPlugins`) → `McpInstalledTab` (list/start/stop/
  add/edit/delete + status/health + discovered tool chips) + `McpMarketplaceTab`
  (discover/install). Backend wrappers in `tauri.ts` + Rust `mcp::commands` are complete.
  → Task 1's "build a proper MCP interface" is already satisfied. The ONLY real
  Task-1 work left is fixing the broken filesystem allowed-dir.
- **Agent-token streaming already wired**: `AgentChatPanel.tsx:1562` already has a
  live `listen('agent-token')` handler that streams into `setStreamingContent` and
  renders via `<MarkdownContent>` (line 3031). The runner-side `listenAgentToken`
  hook (agentRunner.ts:584-607) is a SECOND, independent path. Wiring it at the
  call site would cause DOUBLE rendering. → Do NOT add a second listener. Task 5 is
  effectively already done. (Optionally add a Rust unit test for the existing
  validate_path fix, but no UI change.)
- **SkillsPanel exists** but loads from `VENDOR_SKILLS_DIR = /usr/local/share/kimchi/...`
  (Linux-only, irrelevant on Windows) and `PROJECT_SKILLS_DIR = .kimchi/skills`.
  It is a toggler (on/off), NOT a global→project "browse & add" dialog. The GLOBAL
  skills dir the user means is `~/AppData/Local/hermes/skills/` (confirmed to exist
  with ~25 category subdirs, each containing skill subdirs + DESCRIPTION.md).
  The project skills dir this app actually uses is `.kimchi/skills` (NOT `.hermes/skills`).
  → Task 2 (global skills browse & add-to-project) is the one genuinely NEW feature.

## Scope of THIS plan

A. Fix broken filesystem MCP allowed-dir (config edit + Rust safeguard).  [Task 1 real gap]
B. Build Skills browse/add dialog: list GLOBAL skills (`%LOCALAPPDATA%/hermes/skills`),
   each with name/description + "Add to project" → copy into `<workspace>/.kimchi/skills/`.
   Open it from SessionSidebar "Skills & Tools" (or a dedicated entry).  [Task 2 — NEW]
C. Render a real Markdown source in the right sidebar via `<Streamdown>` (already imported).
   Wire it into the Plan panel (render `plan.md`/`task.md` raw with Streamdown).  [Task 3]
D. Verify: vitest + vite build + cargo check. Confirm the live behaviors.

OUT OF SCOPE (already done — do not re-implement / do not break):
- The MCP management UI (McpPage/Installed/Marketplace). Leave as-is.
- The agent-token streaming listener at AgentChatPanel:1562. Do NOT add a second one.
- npm run build (blocked by pre-existing TS2322 at AgentChatPanel:2889 — ignore; use vite build).

## Files to touch

### A. Filesystem MCP allowed-dir fix
1. `C:\Users\saadq\.openllm\mcp.json`
   - Replace `"args": [..., "/path/to/allowed/dir"]` for the `filesystem` server with
     the real workspace root: `"C:\\Users\\saadq\\OneDrive\\Documents\\code\\startups\\OPENLLM"`.
   - (This is user/Windows-specific config, edited directly per session note.)
2. `src-tauri/src/mcp/manager.rs` — `start_single_inner` (line ~207):
   - Add a pre-start safeguard: when a stdio server's args contain `/path/to/allowed/dir`
     OR a path that does not exist on disk AND the server command looks like a
     filesystem MCP, substitute the app workspace root. To get the workspace root into
     the manager, read it from `WorkspaceState` (already a Tauri state used in
     mcp_call_tool) — pass it through `start_all`/`start_one`/`start_single_inner`.
   - Simpler, robust alternative: in `start_single_inner`, rewrite any arg equal to
     `/path/to/allowed/dir` (or any non-existent arg when command contains
     `server-filesystem`) to the workspace root obtained from `WorkspaceState`.
   - Add a Rust `#[cfg(test)]` unit test asserting the substitution for the placeholder.

### B. Skills browse/add dialog (NEW)
3. New file `src/components/AgentTab/SkillsBrowseDialog.tsx`
   - Props: `{ workspaceRoot, open, onClose }`.
   - On open: enumerate the GLOBAL skills dir (`%LOCALAPPDATA%/hermes/skills`).
     For each entry:
       - If it's a skill dir (contains SKILL.md) → one skill.
       - If it's a category dir (contains subdirs) → recurse one level for skill dirs.
     Parse `SKILL.md` frontmatter (reuse `parseSkillFrontmatter` from existing
     `SkillsPanel.tsx` — export it, or duplicate the small parser).
   - Show list: name, description, source dir, disabled "Add to project" button for
     skills already present in `<workspace>/.kimchi/skills/<name>/SKILL.md`.
   - "Add to project": copy the skill dir (SKILL.md + linked files) into
     `<workspace>/.kimchi/skills/<name>/`. Use a Tauri fs invoke if available
     (check `tauri.ts` for `copyDir`/`writeFile`); else read each file and write it
     back via existing `writeWorkspaceFile`-style invoke. Keep it simple: copy SKILL.md
     plus any sibling .md files in the skill dir.
   - Match the dark theme (`bg-[#111110]` etc.) used by AgentInspector/SkillsPanel.
4. Wire it: in `SessionSidebar.tsx` change `onOpenPlugins` target OR add a second row.
   Decision: keep "Skills & Tools" → existing McpPage (already there). Add the global
   skills browse as a NEW row "Browse global skills" calling a new `onBrowseSkills`
   prop, OR repurpose: simplest non-breaking path = add `onBrowseSkills` callback in
   `AgentTab.tsx`, pass to `SessionSidebar`, render `<SkillsBrowseDialog>` in AgentTab
   (top-level, like McpPage uses `mcpPageOpen`).
   - Provide a fallback `globalSkillsDir()` = join(appDataLocal, 'hermes/skills').
   - If `listWorkspaceFiles` can't reach outside the workspace (it's scoped), add a
     tiny Tauri invoke `list_dir`/`read_file` for arbitrary paths OR read via a
     Node/`window.__TAURI__` fs. Check `tauri.ts` for an unscoped read. If none exists,
     add a minimal Rust command `read_global_file(path)`/`list_global_dir(path)` to
     `commands.rs` (guarded: only under %LOCALAPPDATA%/hermes/skills). This is the
     riskiest sub-item — assess during impl; fallback to copying via a temp approach.

### C. streamdown in right sidebar (already installed)
5. `src/components/AgentTab/PlanPanel.tsx`
   - Import `Streamdown` from 'streamdown' (already a dep).
   - When rendering the file-based plan (no `plan` prop), render the raw markdown
     `fileContent` with `<Streamdown>` instead of (or in addition to) the parsed
     checklist view. Keep the parsed checklist as a compact header, render full
     markdown body below. This satisfies "render at least one real Markdown source in
     the right panel using <Streamdown>".

## Verification (real output required)
- `npx vitest run src/components/AgentTab src/components/CodingWindow src/lib/coding`
  → must pass (existing 78 + any new tests; add a unit test for the skills-dir parse
  and the Rust validate_path/substitution where feasible).
- `npx vite build` → EXIT 0.
- `cd src-tauri && cargo check` → EXIT 0.
- Manual confirm (best-effort, report): mcp.json filesystem arg fixed; skills dialog
  lists global skills and "add" copies into `.kimchi/skills`; right sidebar Plan panel
  renders markdown via Streamdown; (streaming already live via 1562 listener).

## Notes / risks
- The global skills dir is OUTSIDE the workspace; the app's file APIs (`listWorkspaceFiles`,
  `readWorkspaceFile`) are workspace-scoped. Adding an unscoped read path in Rust is the
  main implementation risk for Task B. Mitigation: a small, tightly-scoped Tauri command
  guarded to `%LOCALAPPDATA%/hermes/skills`.
- Do NOT touch AgentChatPanel:2889 (pre-existing TS2322 blocker).
- `.kimchi/skills` is the project skills dir the app actually loads; mirror the existing
  `.kimchi` convention (RulesPanel uses `.kimchi/rules`, SkillsPanel uses `.kimchi/skills`).
