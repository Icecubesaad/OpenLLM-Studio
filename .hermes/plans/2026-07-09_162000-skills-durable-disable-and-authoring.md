# Skills S0 #4 (durable disable) + S1 authoring — Implementation Plan

> **For Hermes:** Implement task-by-task with verification. Client-side only (no Rust changes) so it stays green under the pre-existing `coding_commands.rs` compile break.

**Goal:** Finish Skills S0 by persisting disabled-skill ids to `.openllm/skills.json` (durable across restart), and add S1 "New skill" authoring so a user can create a skill from the UI that the agent immediately picks up.

**Architecture:** Add a pure `skillsConfig.ts` (load/save `.openllm/skills.json`, shape `{ version, disabled, imports }`) backed by the existing Tauri file wrappers. Seed `disabledSkillIds` in `AgentTab.tsx` from the config on project open; persist on every change. Add a `NewSkillDialog` that writes a `SKILL.md` template into `.openllm/skills/<id>/` via existing `createWorkspaceDirectory` + `writeWorkspaceFile`. No Rust changes (cargo build is independently broken on `coding_commands.rs`).

**Tech Stack:** React + Tauri 2 (TS only this pass), Vitest, existing `lib/coding/tauri.ts` wrappers.

---

## Evidence baseline
- `AgentTab.tsx:80` — `disabledSkillIds` is React-only state, seeded `[]`. NOT durable. (S0 #4 gap)
- `AgentTab.tsx:767,990` — passed to AgentChatPanel + AgentInspector; Inspector toggle calls `onDisabledSkillsChange` (→ `setDisabledSkillIds`).
- `tauri.ts` has `readWorkspaceFile`, `writeWorkspaceFile`, `createWorkspaceDirectory` — all compile (no Rust edits needed).
- AgentChatPanel.tsx:2551 already filters `disabledSkillIds` before `formatSkillDefinitions` — so persistence at the AgentTab level flows straight into the catalog. ✅
- S0 kimchi removal already done & verified.

---

## Task 1: `skillsConfig.ts` — load/save `.openllm/skills.json`

**Objective:** Pure, testable config module.

**Files:** Create `src/lib/coding/skillsConfig.ts`

```ts
export interface OpenLlmSkillsConfig {
  version: number;
  disabled: string[];
  imports?: { id: string; from: string; sourcePath: string; importedAt: string }[];
}

const SKILLS_CONFIG_PATH = '.openllm/skills.json';
const DEFAULT_CONFIG: OpenLlmSkillsConfig = { version: 1, disabled: [] };

export function parseSkillsConfig(raw: string): OpenLlmSkillsConfig {
  try {
    const parsed = JSON.parse(raw) as Partial<OpenLlmSkillsConfig>;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      disabled: Array.isArray(parsed.disabled) ? parsed.disabled.filter((x) => typeof x === 'string') : [],
      imports: Array.isArray(parsed.imports) ? parsed.imports : [],
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function serializeSkillsConfig(cfg: OpenLlmSkillsConfig): string {
  return JSON.stringify(cfg, null, 2);
}
```

Export `loadSkillsConfig(workspaceRoot)` and `saveSkillsConfig(workspaceRoot, cfg)` using `readWorkspaceFile`/`writeWorkspaceFile` from `./tauri`, returning DEFAULT on missing file (catch). (Keep I/O thin; tests cover parse/serialize directly.)

**Verification:** unit test `skillsConfig.test.ts`:
- `parseSkillsConfig('')` → default `{version:1,disabled:[]}`
- `parseSkillsConfig('{"disabled":["a","b"]}')` → disabled has a,b
- `parseSkillsConfig('not json')` → default (no throw)
- `serializeSkillsConfig` round-trips.

`npx vitest run src/lib/coding/skillsConfig.test.ts` → pass.

---

## Task 2: Wire durable disable into AgentTab

**Objective:** disabled ids load on open, persist on change.

**Files:** Modify `src/components/AgentTab/AgentTab.tsx`

**Step 1:** import `loadSkillsConfig`, `saveSkillsConfig`, `OpenLlmSkillsConfig` from `../../lib/coding/skillsConfig`.

**Step 2:** Seed state from config when workspace opens. Replace line 80:
```ts
const [disabledSkillIds, setDisabledSkillIds] = useState<string[]>([]);
```
Add an effect that loads on `workspaceRoot` change:
```ts
useEffect(() => {
  if (!workspaceRoot) return;
  let cancelled = false;
  loadSkillsConfig(workspaceRoot)
    .then((cfg) => { if (!cancelled) setDisabledSkillIds(cfg.disabled); })
    .catch(() => {});
  return () => { cancelled = true; };
}, [workspaceRoot]);
```

**Step 3:** Persist on change. Wrap the setter so toggles write through:
```ts
const persistDisabled = useCallback((next: string[]) => {
  setDisabledSkillIds(next);
  if (workspaceRoot) {
    saveSkillsConfig(workspaceRoot, { version: 1, disabled: next }).catch(() => {});
  }
}, [workspaceRoot]);
```
Pass `onDisabledSkillsChange={persistDisabled}` at line 991 (keep `disabledSkillIds={disabledSkillIds}` at 767/990).

**Verification:** `npx tsc --noEmit` scoped → clean. `npx vitest run src/components/AgentTab/` → pass.

---

## Task 3: `NewSkillDialog` — author a skill from UI (S1)

**Objective:** Create `.openllm/skills/<id>/SKILL.md` with a template; agent discovers it next send.

**Files:** Create `src/components/AgentTab/NewSkillDialog.tsx`; mount in `AgentTab.tsx`.

Content:
- Inputs: skill id (slug), name, description.
- On submit: `createWorkspaceDirectory('.openllm/skills/<id>', workspaceRoot)` then `writeWorkspaceFile('.openllm/skills/<id>/SKILL.md', template, workspaceRoot)`.
- Template:
```
---
name: <name>
description: <description>
---

# <name>

Describe the conventions this skill teaches the agent.
```
- Close + toast on success; error toast on failure.

Mount: add a "New skill" button near the SkillsPanel header / browse trigger; open `NewSkillDialog` with `workspaceRoot` + `onCreated` callback (optional: refresh panel).

**Verification:** `npx tsc --noEmit` scoped → clean. Add `NewSkillDialog.test.tsx` mocking `createWorkspaceDirectory`/`writeWorkspaceFile` (via the tauri module) to assert SKILL.md written with correct content. `npx vitest run src/components/AgentTab/NewSkillDialog.test.tsx` → pass.

---

## Task 4: Final verification
- `npx tsc --noEmit` (app src only) → 0 errors.
- `npx vitest run src/components/AgentTab/ src/lib/coding/skillsConfig.test.ts` → all pass.
- `npx vite build` → success.
- grep `kimchi` in skills paths → only the intentional migration-notice references.

## Risks / non-goals
- No Rust changes (cargo build independently broken on pre-existing `coding_commands.rs`). All I/O uses existing Tauri wrappers.
- S1 import wizard (Claude/Hermes/generic) and MCP M0–M3 are NOT in this slice — flagged as follow-ups.
- `disabled` is the only persisted field this pass; `imports` schema is forward-compatible but unused by save.
