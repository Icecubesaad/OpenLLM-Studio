> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# OpenLLM Studio — Production Hardening Roadmap

> **Date:** 2026-07-18
> **Goal:** Take OpenLLM Studio from **beta-ready** (after `AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md` fixes) to genuinely **production-ready** for 500+ active users.
> **Relationship to prior docs:** This fills the gaps the 07-18 audit surfaced. It does **not** duplicate `docs/PRODUCTION_RELEASE_PLAN.md` (signing/notarization/CI skeleton) or `docs/B2B_PRODUCTION_AUDIT_AND_SHIP_PLAN.md` — it references them and adds the audit-verified missing pieces.
> **Scope:** root worktree only. `zcode/` excluded.

---

## 0. Where we are vs. where "production-ready" is

| Pillar | Beta-ready (after audit fixes) | Production-ready (this roadmap) |
|---|---|---|
| Resilience | No blank screens; panics caught locally | Crash reporting pipeline + run-log export + on-call signal |
| Distribution | Unsigned build, Gatekeeper workaround | Signed + notarized (macOS), code-signed (Windows), auto-update w/ signature verify |
| Agent safety | Policy classification only | OS-level containment; atomic multi-file rollback |
| Monetization | Gating disabled | Gating re-enabled + enforced server-side |
| Scale | Untested at concurrency | Load-tested at 500 concurrent; rate-limit resilient |
| Quality | Code-read audit | E2E green; security review; real-model evals passing |
| Maintainability | 4500-line god component ships as-is | Extracted; regression-tested |

**Bottom line:** the audit fixes stop the bleeding (no blank screens, no lost data, no broken activation). This roadmap closes the **structural** gaps that will bite you at 500 users and beyond.

---

## Phase 0 — Distribution & Resilience Foundations (BLOCKER for production)

These are the "never touched" items from the audit. None exist in code today (verified: no `tauri-plugin-updater`, no `sentry`/crash-reporting dep in `Cargo.toml`; `tauri.conf.json:37` has `signingIdentity: "-"`).

### P0-1 · Code signing & notarization (macOS + Windows)
**Current:** `tauri.conf.json:37` `signingIdentity: "-"` (ad-hoc); `MAC_INSTALL.md` tells users to right-click → Open / `xattr -d`. That is a **trust killer** for 500 general users (Gatekeeper/SmartScreen warnings).
**Do:**
- macOS: obtain a Developer ID Application certificate + notarization credentials (`APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_PASSWORD`/app-specific password). Set `signingIdentity` to the real identity; wire `tauri-action` notarize in CI. Reference: `docs/PRODUCTION_RELEASE_PLAN.md` §signing.
- Windows: obtain an EV or standard code-signing cert; configure `bundle.windows.certificateThumbprint` + `signingAlgorithm` (EV preferred for immediate SmartScreen reputation).
- Linux: keep AppImage + deb; consider GPG-signing the AppImage.
**Done when:** a fresh-install on a clean macOS + Windows machine shows **no** Gatekeeper/SmartScreen warning.

### P0-2 · Auto-update with signature verification
**Current:** no `tauri-plugin-updater` in `Cargo.toml`; `docs/B2B_PRODUCTION_AUDIT_AND_SHIP_PLAN.md:228` (H4) lists it as "Staged rollout" but it's a plan, not code. **You cannot fix a 500-user bug post-launch without this.**
**Do:**
- Add `tauri-plugin-updater = "2"` to `Cargo.toml` + register in `lib.rs`.
- Add a `pubkey` (reuse `ed25519-dalek` already in deps — `Cargo.toml:42` — to generate the signing keypair) and `endpoints` to `tauri.conf.json`.
- Stand up a static manifest host (GitHub Releases / S3) serving `latest.json` + signed `.tar.gz` (macOS) / `.nsis.zip` (Windows).
- Frontend: "Check for updates" in Settings + silent background check on launch; never force-update mid-agent-run.
- **Staged rollout:** canary 5% → 25% → 100% via manifest channel flag.
**Done when:** shipping v0.1.8 auto-installs on a machine running v0.1.7 with a verified signature, and a tampered manifest is rejected.

### P0-3 · Crash & error reporting pipeline
**Current:** no `sentry`/crash-reporting dep; `tracing`/`tracing-subscriber` exist (`Cargo.toml:30-31`) but log locally only. You will be **blind** to crashes users hit that you can't reproduce.
**Do:**
- Rust: `std::panic::set_hook` (also fixes audit **APP-03**) → write stacktrace to app-data log + emit Tauri event.
- Frontend: `window.addEventListener('unhandledrejection'/'error')` (also fixes **APP-04**) → capture + toast.
- Choose a sink: Sentry (self-hosted GlitchTip or Sentry SaaS) or a simple "email/upload crash log" command. Wire a `reportCrash` Rust command that uploads the sanitized log (strip API keys via the existing `redactSecrets` in `safety.test.ts`/`safety.ts`).
- Add an in-app "Something went wrong — send report" button on the new global ErrorBoundary (audit **APP-01**).
**Done when:** a forced panic / forced render crash in a test build produces a report in the sink within 60s, with no secrets in the payload.

### P0-4 · Run-log export + observability
**Current:** production ops rated **4/10** in audit; no run-log export.
**Do:**
- Agent run log: per-session JSONL of (step, tool, duration, tokens, model, error) exportable from the right sidebar (new "Export run log" action in `AgentInspector.tsx`).
- Telemetry opt-in (NOT default — privacy): anonymous feature-usage counters; respect a Settings toggle.
**Done when:** a user can click "Export run log" and get a file you can read to debug their failed agent run.

---

## Phase 1 — Agent Hardening (the audit "Defer" list)

### P1-1 · Real OS-level sandbox (audit RT-01)
**Current:** `sandbox.ts:4-6` — policy/classification only; `DANGEROUS_PATTERNS` matches but a bad `run_command` still hits the real OS.
**Do:** Implement containment **behind the existing `SandboxPolicy` interface** so the agent loop is unchanged:
- macOS: `sandbox-exec` profile (deny network by default, allow workspace read/write, deny `~/` write outside workspace).
- Windows: AppContainer / `JobObject` with UI / filesystem restrictions, or WSL sandbox for shell commands.
- Linux: `bwrap` (bubblewrap) or a Docker sidecar for `run_command`.
- Gate by trust tier: `readonly` → full deny list (already `permissions.ts:60-82`); `default` → sandbox; `yolo` → host (explicit user opt-in with a confirm).
**Done when:** a `rm -rf ~/` issued by the agent in `default` trust is blocked by the OS, not just flagged.

### P1-2 · Atomic multi-file rollback (audit RT-04)
**Current:** `changeTransaction.ts` exists but is dead in the main loop; per-tool immediate write only. A half-applied multi-file refactor has no rollback.
**Do:** Wire `ChangeTransaction` into the agent main loop for multi-file edits: stage all writes, apply atomically, on failure roll back to the pre-step `git stash create` snapshot (the safe checkpoint pattern already exists in `checkpoint.ts`).
**Done when:** a synthetic multi-file edit that fails mid-apply leaves the workspace byte-identical to its pre-step state.

### P1-3 · Re-enable subscription gating, server-enforced (audit BE-03)
**Current:** gating commented out (`coding_commands.rs:585-586`); `commands.rs:838-842`; `mcp/commands.rs:28-29`. Free-tier works, but **paying users can bypass limits via DevTools** because enforcement is client-only.
**Do:**
- First land **APP-02** (wire frontend license activation to Rust `LicenseManager`) from the audit — gating is meaningless until activation is real.
- Re-enable `license_manager.require_feature(Feature::AgentSessions)` in the three commented spots.
- Move the rate-limit / step-cap **enforcement into Rust** (not the TS `MAX_AGENT_STEPS`), so DevTools can't bypass.
- Add a graceful "upgrade" path: on limit hit, surface a modal linking to `LicenseActivation` (fix **APP-06** dead-end).
**Done when:** a Free user hitting the session cap is blocked **server-side**, sees an upgrade modal, and a Pro user (validated via Rust) is not.

### P1-4 · Extract the god component (audit RT-07)
**Current:** `AgentChatPanel.tsx` is 4500+ lines — session store + runner host + renderer + streaming in one. Works today; high regression risk for *future* changes.
**Do:** Split into:
- `useAgentSessionStore` (Zustand slice: sessions, activeId, message CRUD).
- `AgentRunnerHost` (runner lifecycle, abort, step events).
- `AgentMessageStream` (streaming token accumulator).
- `AgentChatView` (presentational: message list, composer, tool cards).
- Keep the public `AgentChatPanelHandle` ref API stable so `AgentTab.tsx` callers don't change.
**Do NOT block** Phase 0/P1-1/P1-2/P1-3 on this — it's maintainability, not correctness. Land last.
**Done when:** no single agent-tab file > ~800 lines; existing tests stay green.

---

## Phase 2 — Production Ops & Scale

### P2-1 · Load & concurrency test (the 429 signal)
**Current:** never load-tested. During the 07-18 audit, sub-agents hit provider `limit_burst_rate` 429s — strong evidence cloud rate-limit handling under real concurrency is **untested**.
**Do:**
- Spin up a test harness (extend `tests/agent-performance/`) simulating 50/200/500 concurrent agent runs against a single cloud provider key.
- Verify: (a) the agent retries 429s with exponential backoff (wire `errorRecovery.withRetry` — `errorRecovery.ts:105-109` — into the cloud call path); (b) the UI shows a "rate limited, retrying…" state instead of an opaque error bubble (fixes audit **UX-01** root cause for the most common case); (c) no DB connection starvation / lock contention at 500 concurrent writes.
- Document the per-provider safe concurrency ceiling in `docs/`.
**Done when:** 500 simulated concurrent runs complete without a single silent failure; 429s surface a clear retry state.

### P2-2 · Data backup & recovery
**Current:** SQLite DB lives locally; no backup story if a user's machine dies or the DB corrupts.
**Do:**
- Auto-export a timestamped DB backup to the app data dir on a schedule + on app upgrade (before migration run).
- Add "Export all data" + "Restore from backup" in Settings.
- Harden migrations: `lib.rs` migration runner should back up the DB file before applying any new migration.
**Done when:** a user can recover their full project/chat/model-settings history after a disk failure from a backup file.

### P2-3 · IPC surface security review
**Current:** Tauri `invoke` commands are broadly exposed; CSP is reasonable (`tauri.conf.json:22`) but the IPC allowlist / command argument validation wasn't audited for injection.
**Do:**
- Audit every `#[tauri::command]` for argument validation (paths normalized + contained to workspace; no raw shell injection via `model_name`/`api_key`/`messages`).
- Lock the Tauri capability/allowlist to only the commands actually used from the frontend (right now `generate_handler!` likely over-exposes).
- Confirm `.env` (if it carries real keys) is in `.gitignore` and never bundled (audit **APP-08** verified no real keys in tracked source today).
**Done when:** a third-party pen-test pass (or internal review) finds no command-injection or workspace-escape vector.

---

## Phase 3 — Quality Gates (release gates, not features)

### P3-1 · E2E suite green
**Current:** `wdio.conf.ts` + `vitest` suites exist but were **not run to green** in the 07-18 audit (code-read only). `e2e/*.spec.ts` covers app launch, chat, conversation, hardware, model download, onboarding, wizard, settings.
**Do:** Run `npm run test:e2e` + `npm test` against a signed build; fix every failure; add a regression test for each P0/P1 audit fix (delete-confirm, gen-fail retry, error boundary, license activation persistence).
**Done when:** `npm run test:all` is green on CI on all 3 platforms.

### P3-2 · Real-model eval pass
**Current:** `evals/` exists with real-model tasks (`evals/tasks/real/real-run.test.ts`) but gated behind `HAS_KEY`/`RUN_REAL` env — not run in the audit.
**Do:** Run the real-model eval suite against each supported provider (OpenRouter, OpenAI, Claude, local) and confirm the agent completes the curated tasks within the 80-step ceiling. Publish results to `docs/`.
**Done when:** ≥90% of curated eval tasks pass on the primary cloud provider.

### P3-3 · CI/CD pipeline
**Current:** `.github/` exists; signing CI references `APPLE_TEAM_ID` secrets (per `CHANGELOG.md:33`) but the full release pipeline (build → sign → notarize → upload → update manifest) isn't verified end-to-end.
**Do:** A `release.yml` workflow that, on tag: builds all platforms → signs → notarizes → uploads to the update host → regenerates `latest.json` with the new signature. Tag a `v0.1.7-rc1` and run the full pipeline dry.
**Done when:** tagging a release produces installable, signed, auto-updatable builds on macOS + Windows + Linux.

---

## Acceptance Checklist — "Production-Ready" Definition of Done

A release may be called **production-ready** only when ALL are true:

- [ ] **Audit fixes:** all P0 + P1 from `AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md` closed (APP-01/02/03/04/05, PM-01/02/04, UX-01/11).
- [ ] **P0-1:** macOS signed + notarized; Windows code-signed; no Gatekeeper/SmartScreen warning on clean install.
- [ ] **P0-2:** auto-update works with verified signature; tampered manifests rejected; staged rollout wired.
- [ ] **P0-3:** crash reports reach the sink within 60s, secrets scrubbed; panic hook + unhandled-rejection listeners live.
- [ ] **P0-4:** "Export run log" ships a debuggable JSONL; telemetry is opt-in.
- [ ] **P1-1:** OS-level sandbox blocks `rm -rf ~/` in default trust on all 3 platforms.
- [ ] **P1-2:** failed multi-file edit rolls back to byte-identical pre-step state.
- [ ] **P1-3:** gating re-enabled + server-enforced; Free users capped, Pro users validated via Rust.
- [ ] **P1-4:** no agent-tab file > ~800 lines; tests green.
- [ ] **P2-1:** 500 concurrent runs complete with no silent failure; 429s show a retry state.
- [ ] **P2-2:** DB backup + restore from Settings works; pre-migration backup fires.
- [ ] **P2-3:** IPC pen-test finds no injection / escape vector; capability allowlist locked.
- [ ] **P3-1:** `npm run test:all` green on CI, all platforms.
- [ ] **P3-2:** ≥90% curated real-model evals pass on primary provider.
- [ ] **P3-3:** `release.yml` produces signed + auto-updatable builds on tag.

---

## Sequencing & Rough Effort

| Order | Track | Items | Effort | Blocks next? |
|---|---|---|---|---|
| 1 | Audit fixes | APP-01..05, PM-01/02/04, UX-01/11 | ~2-3 dev-days | Yes — beta gate |
| 2 | Distribution | P0-1 (signing), P0-2 (updater) | ~1 week (certs gating) | Yes — real release |
| 3 | Resilience | P0-3 (crash reporting), P0-4 (run log) | ~3-4 dev-days | No (parallel w/ 2) |
| 4 | Agent hardening | P1-1 (sandbox), P1-2 (atomic), P1-3 (gating) | ~1.5-2 weeks | No (after audit fixes) |
| 5 | Scale | P2-1 (load test), P2-2 (backup) | ~1 week | No |
| 6 | Refactor | P1-4 (god component) | ~1 week | No (land last) |
| 7 | Quality gates | P2-3 (IPC), P3-1/2/3 | ~1 week | Final release gate |

**Critical path:** Audit fixes (1) → Signing (2) → Crash reporting (3) → Load test (5) → Release gates (7). Sandbox/atomic/gating/god-component can run in parallel off the critical path.

**Realistic timeline to "production-ready": ~4-6 weeks** of focused work after the ~2-3 day beta-fix sprint, gated mostly on cert acquisition (P0-1) and the load test (P2-1).

---

## Relationship to beta release

- **Now (audit fixes only):** safe to invite 500 beta users — you'll get real signal without firefighting blank screens / lost data / broken activation.
- **After Phase 0:** trustworthy distribution (signed + auto-update + crash reporting) — you can ship fixes without hand-holding users.
- **After Phase 1 + 2:** genuinely production-grade (sandboxed, atomic, server-enforced gating, load-tested, backed up).
- **After Phase 3:** release-gated — `production-ready` label is honest.

*This roadmap complements `AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md` (the fix list) and `docs/PRODUCTION_RELEASE_PLAN.md` (signing/CI skeleton). `zcode/` excluded throughout.*