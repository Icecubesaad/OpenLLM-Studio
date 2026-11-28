> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# Production & Wiring Audit — OPENLLM Studio v0.1.8 candidate
Date: 2026-08-22 · Static audits (3 parallel) + my own spot-verification + fixes applied

## Verdict: SHIP-READY after the version bump (one command)

---

## 1. Production readiness

### Fixed during audit
- ~~"Corrupted `***` in src/lib/tauri.ts"~~ — FALSE ALARM. The audit subagent's
  output sanitizer redacted `!!apiKey` to `***` in its own report. Real source is
  valid; tsc exit 0 confirmed.

### RELEASE-BLOCKER (1 command, do before tagging)
- **Version still 0.1.7** in all three of package.json / tauri.conf.json /
  Cargo.toml. They're mutually consistent (good) but the pre-migration backup in
  lib.rs keys off CARGO_PKG_VERSION — re-releasing at the same version skips
  safety snapshots. → Bump all three to 0.1.8 in one commit.

### SHOULD-FIX (not blockers)
1. **Updater endpoint pattern**: `{{current_version}}` inside a "latest/download"
   URL means every release needs correctly-named assets or checks 404 (surfaced
   as "unconfigured"). Pubkey itself is real (decodes to valid minisign).
2. **No Windows code signing** → SmartScreen warning on first run. Add an EV/OV
   cert thumbprint when available.
3. **No single-instance plugin** — double-launch = two windows on one SQLite DB.
4. **Setup blocks first paint**: sync full-DB backup + team-host block_on in
   lib.rs setup. Move both into async_runtime::spawn.
5. **API keys plaintext in localStorage** while secret_vault.rs (AES-GCM) sits as
   DEAD CODE — declared in lib.rs, never called by any command. Either route keys
   through it or delete the module.
6. **Two migration files unregistered** (010_l1_kv_fit_moe, 023_agent_message_
   attachment) — mitigated by idempotent ensure_all_schema at startup, but the
   plugin's _sqlx_migrations table can drift on fresh installs.
7. Crash reports dir has no retention cap (sink default-disabled — privacy OK).

### Verified clean
Telemetry opt-in + local-only ✓ · CSP covers all fetch hosts ✓ · ErrorBoundary
on every view root + global unhandledrejection ✓ · icons complete ✓ · versions
mutually consistent ✓

## 2. UI wiring (every button, agentic surface)

**0 dead controls found** across AgentTab, AgentComposer, AgentInspector,
SessionSidebar and all 8 side panels (~40 controls traced control→handler→
backend→effect). Prior known dead controls (attach paperclip, branch chevron,
label-for file input) confirmed fixed.

PARTIAL findings — ALL FIXED THIS SESSION:
1. Esc-stop missing from the top-tab composer (only existed in hidden textarea)
   → added to AgentComposer.handleKeyDown with picker guards.
2. SkillsPanel showed raw user ids while runtime filtered persona-merged set →
   now passes effectiveDisabledSkillIds.
3. Skill-toggle persist failure was silently swallowed → error toast added.

## 3. Agent wiring

All five flows verified INTACT end-to-end:
- Persona → systemPromptExtra → prompt assembly (+ preferredModel semantics)
- Replay/Fork/Edit: stop → invalidate generation → truncate UI+DB → resubmit;
  fork leaves original untouched on failure
- Subagents incl. batch children under parent-session filter, activity pruning,
  worktree cleanup on project switch + 5-min reap interval
- Thinking blocks render for committed + streaming (live unclosed <think>)
- Images: dataUrl persisted, rendered; multi-MB blob kept OUT of model context

One MED worth doing next: replay/edit truncation is fire-and-forget before
resubmit (`truncateAgentSessionMessages(...).catch(() => {})`) — if the DB write
fails, a reload resurrects the old branch interleaved after new messages. Await
it or surface via onDbError.

## 4. Performance / optimization

Already optimized (no action):
- Send-path prep legs are Promise.all'd with per-leg timeout + fallback
  (projectContext/memory/rules/skills/env/mcp in parallel) — the old serial
  waterfall is gone
- toolExecutorsRef entries cleaned up on session close (:2980, :3043)
- Single 5-min reap interval, no stacked polling loops
- Image blobs never enter model context (token cost guard)

Fixed this session:
- SessionSidebar memo defeated by fresh `.filter()` array every streaming tick →
  now `persistentSessions` useMemo (stable identity)

Known, acceptable:
- Transcript not virtualized — fine up to hundreds of messages; revisit if long-
  session lag is reported
- Fork copies rows serially (N invokes); fine at current scale, batch later

## Verification after fixes
- npx tsc --noEmit → clean
- AgentTab suite: 121/121 across 15 files
- npm run build → BUILDEXIT=0

## Pre-release checklist
1. `Bump all three versions to 0.1.8` ← the only blocker, one commit
2. Manual 9router smoke test of the agentic tab
3. Optional: register the two orphan migrations; decide secret_vault route-or-delete
