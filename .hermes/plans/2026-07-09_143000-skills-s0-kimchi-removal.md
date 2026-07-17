# Skills S0 — Unify on `.openllm/skills` (kill kimchi/hermes) Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Make the Skills UI surface read from and write to the same location the agent loader uses (`.openllm/skills`) so a skill browsed/added/toggled in the UI is actually available to the agent. Removes all `kimchi` brand references and the bogus `/usr/local/share/kimchi/...` vendor path.

**Architecture:** Single discovery pipeline. `src/lib/coding/skills.ts#discoverSkills()` already globs `.openllm/skills/**` and `**/*.SKILL.md` and is consumed by `AgentChatPanel.tsx` for the system prompt. The fix rewires the UI (SkillsPanel, SkillsBrowseDialog) and the Rust backend (skills_commands.rs) to the same `.openllm/skills` project dir and an `openllm/skills` GLOBAL dir (per-OS data dir via `dirs`), plus a one-time `.kimchi/skills` → `.openllm/skills` migration prompt. Disable state already flows correctly (`disabledSkillIds` → `AgentChatPanel.tsx:2551` filter → `formatSkillDefinitions`) — leave that untouched.

**Tech Stack:** React + Tauri 2 (Rust), Vitest.

---

## Evidence baseline (from scan)
- `src/lib/coding/skills.ts:13` — agent loader: `['**/*.SKILL.md', '.openllm/skills/**/*.md']` ✅ correct target
- `src/components/AgentTab/SkillsPanel.tsx:18` — `VENDOR_SKILLS_DIR = '/usr/local/share/kimchi/vendor/superpowers/skills'` ❌ bogus Unix path (audit calls "broken / nonsense / must remove")
- `src/components/AgentTab/SkillsPanel.tsx:19` — `PROJECT_SKILLS_DIR = '.kimchi/skills'` ❌ wrong dir vs agent
- `src/components/AgentTab/SkillsBrowseDialog.tsx:80` — copy says `.kimchi/skills` ❌
- `src-tauri/src/skills_commands.rs:31` — global root `hermes/skills` (wrong brand); `:177` dest `.kimchi/skills/<name>` ❌
- `src/lib/coding/tauri.ts:64` — `addGlobalSkillToProject` comment says `.kimchi/skills` ❌
- Disable flow `AgentChatPanel.tsx:2551-2555` ✅ already correct — DO NOT CHANGE
- No `.test.tsx` references `.kimchi/skills` (grep returned 0) — safe to change strings

---

## Task 1: Rewire SkillsPanel to `.openllm/skills` via `discoverSkills`

**Objective:** SkillsPanel lists project skills from the same dir the agent uses.

**Files:**
- Modify: `src/components/AgentTab/SkillsPanel.tsx`

**Step 1:** Replace the kimchi constants + dual local loaders with a single `discoverSkills` call.

Replace lines 1-2 import:
```ts
import { useEffect, useState } from 'react';
import { discoverSkills, type Skill as DiscoveredSkill } from '../../lib/coding/skills';
```

Replace lines 18-19 (remove these entirely):
```ts
const VENDOR_SKILLS_DIR = '/usr/local/share/kimchi/vendor/superpowers/skills';
const PROJECT_SKILLS_DIR = '.kimchi/skills';
```

**Step 2:** In the `useEffect` (`load()`), replace the `Promise.all([loadVendorSkills(), loadProjectSkills(workspaceRoot)])` block (lines 34-37) with:
```ts
const discovered = await discoverSkills({ workspaceRoot });
if (cancelled) return;
const sorted = discovered
  .map((s) => ({ id: s.id, name: s.name, description: s.description, source: 'project' as const }))
  .sort((a, b) => a.name.localeCompare(b.name));
setSkills(sorted);
```
Remove `byId` Map logic (lines 40-47) — no longer needed since ids are unique.

**Step 3:** Fix empty-state copy. Line 101:
```tsx
<span className="font-mono text-[#6c6a64]">.openllm/skills</span>.
```

**Step 4:** Delete the now-unused `loadVendorSkills` (lines 180-206) and `loadProjectSkills` (lines 208-237) functions. Keep `parseSkillFrontmatter` (lines 239-269) and `SkillsIcon` (271-278) — `parseSkillFrontmatter` is still used by... (verify: it is only used inside the deleted loaders — check with tsc). If unused, delete it too.

**Step 5:** Verify type compatibility — `discoverSkills` returns `{id,name,description,content}`; the panel's `Skill` interface is `{id,name,description,source}`. Map `source: 'project'` as above.

**Verification:** `npx tsc --noEmit | grep -iE "SkillsPanel"` → expect no errors for this file.

---

## Task 2: Rewire SkillsBrowseDialog copy + global install target

**Objective:** Browse dialog installs global skills into `.openllm/skills` and copy reflects it.

**Files:**
- Modify: `src/components/AgentTab/SkillsBrowseDialog.tsx`

**Step 1:** Line 80 header copy → `.openllm/skills`:
```tsx
{skills.length} available · adds to <span className="font-mono">.openllm/skills</span>
```

**Step 2:** The "Add to project" actually routes through Rust `addGlobalSkillToProject` (tauri.ts:64). Task 3 fixes the Rust dest; no JS change needed for the write target. Only the displayed copy needs updating here (done in Step 1). Leave the `addGlobalSkillToProject` call as-is.

**Verification:** `npx tsc --noEmit | grep -iE "SkillsBrowseDialog"` → no new errors.

---

## Task 3: Rewire Rust backend (skills_commands.rs) to openllm roots

**Objective:** Global skill root = `openllm/skills`; project dest = `.openllm/skills/<name>`.

**Files:**
- Modify: `src-tauri/src/skills_commands.rs`

**Step 1:** Update module doc comment (lines 1-10): replace "Hermes skills" / `.kimchi/skills` wording with "OpenLLM skills" / `.openllm/skills`.

**Step 2:** `global_skills_root()` (lines 28-32):
```rust
fn global_skills_root() -> PathBuf {
    let base = dirs::data_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("openllm").join("skills")
}
```
Note: use `dirs::data_dir()` (not `data_local_dir`) to match the plan spec (`%APPDATA%\openllm\skills` on Windows = `data_dir()`; `data_local_dir()` is `Local\`). Per the spec table: Windows `%APPDATA%\openllm\skills`, macOS `~/Library/Application Support/openllm/skills`, Linux `~/.local/share/openllm/skills` — all are `data_dir()`.

**Step 3:** `add_global_skill_to_project` destination (lines 171-179): replace
```rust
let dest = PathBuf::from(&workspace_root)
    .join(".kimchi")
    .join("skills")
    .join(&name);
```
with
```rust
let dest = PathBuf::from(&workspace_root)
    .join(".openllm")
    .join("skills")
    .join(&name);
```

**Step 4:** Update the doc comment on `add_global_skill_to_project` (line 160) `.kimchi/skills` → `.openllm/skills`.

**Verification:** `cd src-tauri && cargo check` → no errors. (Long first run expected for deps; subsequent fast.)

---

## Task 4: Fix tauri.ts comment + add `.kimchi`→`.openllm` migration helper

**Objective:** Accurate comment; one-time migration so existing `.kimchi/skills` users aren't orphaned.

**Files:**
- Modify: `src/lib/coding/tauri.ts` (comment only, line 63)
- Modify: `src/components/AgentTab/SkillsPanel.tsx` (add migration check inside `load()`)

**Step 1:** tauri.ts line 63 comment:
```ts
/** Copy a global skill into the current project's .openllm/skills/<name>. */
```

**Step 2:** In `SkillsPanel.load()`, after `discoverSkills`, check for a legacy `.kimchi/skills` dir and expose a migration signal. Add a state `hasLegacySkills`:
```ts
const [hasLegacySkills, setHasLegacySkills] = useState(false);
```
Inside `load()`, after computing `sorted`:
```ts
try {
  const legacy = await listWorkspaceFiles('.kimchi/skills', workspaceRoot);
  setHasLegacySkills(legacy.length > 0 && sorted.length === 0);
} catch {
  setHasLegacySkills(false);
}
```
Render a small banner above the list when `hasLegacySkills` is true:
```tsx
{hasLegacySkills && (
  <div className="px-2 py-1.5 mb-1 text-[11px] text-[#E0A85F] bg-[rgba(224,168,95,0.08)] rounded-lg">
    Found skills in the old <span className="font-mono">.kimchi/skills</span>. Move them to <span className="font-mono">.openllm/skills</span> to use them.
  </div>
)}
```
Place it inside the returned `<div className="h-full overflow-y-auto p-2">` before the `<ul>`.

(NOTE: This implements the audit's "Migration prompt from `.kimchi/skills` if present" as a visible notice. A full auto-copy is Phase S1 per the spec; for S0 the notice is sufficient and avoids destructive moves. Confirm with user if they want auto-copy.)

**Verification:** `npx tsc --noEmit | grep -iE "SkillsPanel|tauri.ts"` → clean.

---

## Task 5: Add/adjust a discovery test + run suites

**Objective:** Prove the agent catalog includes a skill under `.openllm/skills` and that disable excludes it.

**Files:**
- Test: `src/lib/coding/skills.test.ts` (read first; `discoverSkills` tests may already exist)
- Verify: `src/components/CodingWindow/AgentChatPanel.test.tsx` (mock already stubs `formatSkillDefinitions`)

**Step 1:** Read `src/lib/coding/skills.test.ts`. If no test asserts `.openllm/skills` discovery, add:
```ts
it('discovers skills placed under .openllm/skills', async () => {
  // nodeDiscoverSkills walks workspaceRoot; create temp dir with .openllm/skills/foo/SKILL.md
  ...
  const skills = await discoverSkills({ workspaceRoot });
  expect(skills.some((s) => s.id === 'foo')).toBe(true);
});
```

**Step 2:** Run `npx vitest run src/lib/coding/skills.test.ts src/components/AgentTab/SkillsPanel.test.tsx` → expect pass.

---

## Task 6: Final verification (build + typecheck)

**Step 1:** `npx tsc --noEmit` → no errors in changed files (scope with grep).
**Step 2:** `npx vite build` (direct, per ui-wiring-audit: do NOT rely on `npm run build` short-circuit) → success.
**Step 3:** `cd src-tauri && cargo check` → success.
**Step 4:** grep the repo for residual `kimchi` in skills code paths:
`search_files pattern='kimchi' path='src' file_glob='*.{ts,tsx,rs}'` → expect ZERO matches in SkillsPanel.tsx / SkillsBrowseDialog.tsx / skills_commands.rs after the change (RulesPanel.tsx `.kimchi/rules` is a separate concern — leave for a follow-up unless user wants it bundled).

---

## Risks / open questions
- `discoverSkills` walks the WHOLE workspace (`nodeDiscoverSkills`/`globSearch`) — slower than the old project-only read, but matches agent behavior (correctness > speed for S0). Speed optimization is tracked in `grok-agent-speed-optimization.md`.
- Migration: plan uses a notice, not auto-copy (non-destructive). If user wants auto-move, extend Task 4 with a `moveKimchiSkillsToOpenllm()` Rust command — but that's Phase S1 scope.
- RulesPanel still uses `.kimchi/rules` — out of S0 scope; flag, don't fix, unless instructed.
- `cargo check` first run downloads crates — allow time / run in background with notify.
