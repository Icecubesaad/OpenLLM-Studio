# Finalized Frontend & Platform Plan — OpenLLM Studio

**Date:** 23 November 2026
**Status:** VALIDATED — this is the execution plan.
**Companion documents:** `PRIVATE_AI_INFRA_AND_ONBOARDING_PLAN.md`, `PRIVATE_AI_GAP_AUDIT.md`, `MARKET_ATTENTION_AND_E2E_COVERAGE_STUDY.md`

---

## 0. Validation of the three planning documents

The three drafts were cross-checked against the shipped code. Findings:

| Draft claim | Validation | Decision |
|---|---|---|
| "Append-only audit triggers are opt-in" | Startup enables them by default via `lib.rs` unless `OPENLLM_DEV_ALLOW_AUDIT_EDIT=1`; migration 044 exists. | **Stale** — keep current behaviour, add a visible control/indicator in UI. |
| "Receipt correlation IDs are all None" | `log_receipt` exists and is used by fleet/routing; some legacy call sites still pass `None`. | **Partly true** — instrument remaining call sites where practical. |
| "No browser console" | `deploy/headless` serves the React build, but the Tauri shim is DEV-only and admin pages import `@tauri-apps/api/core` directly. | **TRUE and high impact** — build a real browser-capable admin surface. |
| "No intake / use-case inventory / sandbox→prod promotion" | Confirmed. Gateway has keys/scopes/budgets/rate limits, but no namespace, retention tier, or approval state machine. | **TRUE — P0.** |
| "No org metrics" | Confirmed. Metrics are local/technical (tokens, tok/s, VRAM). | **TRUE — P0.** |
| "E2E proof is mocked" | `e2e/enterprise.spec.ts` mocks `__TAURI_INTERNALS__`; it proves UI, not infrastructure. | **TRUE — must be stated honestly in marketing.** |

**Conclusion:** the audit's headline — "evidence engine > product" — is accurate. The proof layer is real; the adoption, lifecycle, and measurement layers are missing.

---

## 1. Product truth (unchanged)

OpenLLM Studio is a local-first private-AI governance and evidence platform. It already provides signed receipts, a signed Compliance Passport (JSON + PDF), a reproducible SBOM, TRACE mapping, a private gateway with per-client keys, provider adapters (OpenAI-compatible, AWS Bedrock/SageMaker, Azure, Vertex), VPC deployment artifacts, enforced egress and data-classification routing, RBAC, OIDC+PKCE+JWKS, signed SAML with claim-scope validation, SCIM 2.0, an approved MCP registry, fleet tasks, a GPU pool, usage attestation, and vertical starter kits.

We do **not** claim HIPAA certification. We produce evidence a customer can verify.

---

## 2. The three deployment tiers (validated)

### Tier A — Solo / one GPU / individual
**Who:** one developer or researcher, one machine, one or two local models.
**What they get:** local chat + agent, hardware-aware runtime, model library, one-click "Start private AI" (gateway + first key + first receipt), a personal evidence timeline, readiness/ROI report.
**Done means:** first signed receipt within 15 minutes of install; no cloud account required.
**Existing substrate:** `Onboarding.tsx`, `BusinessSetupWizard.tsx`, `HardwareInfoSection`, gateway commands, receipts.
**Gap:** the flow is split across two wizards and buried in Settings.

### Tier B — Small team (5–50)
**Who:** a regulated SME or a department, one shared server or a single cloud instance.
**What they get:** shared gateway with per-client keys, scopes and budgets; SSO/SCIM; role-based views; a simple intake form (owner, use case, data class, tier); sandbox → production promotion; a shared receipt ledger; a compact metrics dashboard; starter kits.
**Done means:** team can onboard a new use case in a day, with a named owner and a baseline, without an MLOps hire.
**Existing substrate:** gateway, RBAC, SSO/SCIM, starter kits, fleet console.
**Gaps:** intake/promotion state machine, namespace + retention tiers, team metrics, persona views.

### Tier C — Company / enterprise (200–5000)
**Who:** CISO, GRC, IT, platform team, developers and business users across on-prem/VPC/cloud.
**What they get:** everything in B plus generated deployment bundles, auto-discovery of existing inference endpoints, JIT elevation, access-review campaigns with auto-revoke, NHI/agent inventory, scheduled evidence export, 6-month audit retention, cross-environment evidence, and four family metrics dashboards (adoption, governance, cost/ROI, operations).
**Done means:** a 200-person company can answer "who used which model with which data, and can you prove it?" in one dashboard, and export an auditor-ready pack on a schedule.
**Gaps:** most of this list.

---

## 3. Full onboarding mechanism (the golden path)

One flow, shown on first run, replacing the split between the consumer onboarding and the Settings wizard:

1. **Choose your environment** — This machine / My server / Cloud VPC. Auto-discovery scans localhost and the local network for Ollama, vLLM, llama.cpp and configured cloud credentials.
2. **Tell us the use case** — 10-minute intake form: owner, workflow, data classification, expected traffic, model preference. Captures a **baseline** before anything is issued (manual evidence hours, current latency, current exception rate).
3. **Risk tier & SLA** — Tier 1/2/3 with 5/15/30 business-day clocks. Low tier is auto-approved by policy-as-code; higher tiers enter a review lane.
4. **Sandbox** — rate-limited key, shared namespace, 7-day retention, tagged observability, sample data.
5. **Integrate & test** — health checks, tagged requests, eval rubric, a "first receipt" moment.
6. **Promote to production** — security review artifact → production key, dedicated namespace, higher quotas, 90-day retention.
7. **First evidence** — generate the first signed receipt and Compliance Passport; show the tamper test.

Every stage emits a named artifact (intake record, tier decision, sandbox key, review record, production key, evidence pack) so the journey is auditable.

---

## 4. UX / design direction (skills applied)

- **Impeccable — Operate mode** for the app: precision, restraint, scanability; brand lives in details. Run `onboard` for the first-run flow and `shape`/`polish` for the redesigned surfaces. Read `craft-floor.md` before every UI edit. Verify with `impeccable shot` and the mechanical detector once at the end.
- **Tasteskill — software/tech kind** for the marketing surface: own UI as live HTML, one section per screen, a real hero entrance, one or two dealt moments, equal edges, no captions under visuals, no violet, no scroll-reveal slop. Gate with `gate.mjs` until `GATE: PASS`.
- **Hallmark — modern-minimal genre** (SaaS/infra/B2B): tokens at `:root`, no `transition: all`, `overflow-x: clip`, focus-visible everywhere, reduced-motion fallback, no eyebrows, no invented metrics, no card-in-card, hero visible at 1280×800, ~80 words per screen. Run `sloplint --render` before hand-back.

**Visual system:** preserve the incumbent slate + sodium-amber identity (it is real and already in `docs/DESIGN.md`-derived code); refine, do not replace. One button pair, one card family, one radius scale.

---

## 5. What gets implemented in this cycle

Priority order — all items are additive; nothing developed is removed.

| # | Item | Tier | Surface |
|---|---|---|---|
| E1 | First-run "Set up Private AI" golden-path wizard (7 stages above) | A/B/C | `src/components/Onboarding/PrivateAiSetup.tsx`, replaces first-run entry |
| E2 | Intake + risk-tier + SLA state machine (Rust commands + SQLite) | B/C | `src-tauri/src/use_case_intake.rs`, `TeamAdminPage` queue |
| E3 | Sandbox → production promotion with namespace/retention tiers | B/C | gateway key commands + `ConnectPanel`/team admin |
| E4 | Persona views (CISO / GRC / IT / Platform / Developer / Business / Agent) | B/C | new `src/components/Personas/*`, role-gated |
| E5 | Metrics dashboard: adoption, governance, cost/ROI, operations | B/C | new `src/components/Enterprise/MetricsDashboard.tsx` |
| E6 | Auto-discovery of local/network inference endpoints | A/B | Rust scan command + setup wizard step |
| E7 | Generated, filled-in deployment bundle from setup answers | C | `src-tauri/src/deploy_bundle.rs` + download button |
| E8 | Scheduled evidence export + audit retention (≥6 months) | C | `src-tauri/src/evidence.rs` scheduler + settings |
| E9 | JIT elevation + access-review campaigns + NHI inventory | C | `src-tauri/src/access_reviews.rs` + UI |
| E10 | Browser-capable admin surface (remove Tauri-only imports from admin views) | C | `TeamAdminPage` + a `web` build path |
| E11 | Marketing surface redesign to lead with "private AI with receipts" | all | `site/` pages using taste + hallmark |

**Non-goals this cycle:** Whop keys/checkout, code-signing certificates (excluded by the user); full C14N XML-DSig (documented limitation, OIDC is the standards-compliant path).

---

## 6. Validation

- **Unit/integration:** new Rust modules get `#[tauri::command]` tests; existing 594 lib tests and all integration suites must remain green.
- **Frontend:** `npx tsc --noEmit`, `npx vitest run`, `npx wdio run wdio.conf.ts` — all specs must pass, including new E2E for E1–E5.
- **Design gates:** impeccable detector once at the end; tasteskill `gate.mjs` for `site/`; hallmark `sloplint --render` on changed surfaces.
- **Production-readiness loop:** six-lens subagent fleet (security, backend, data, completeness, frontend, ops), each scoring /100, fix every defect, re-run, repeat until 100/100 excluding the two named exclusions.

---

## 7. Definition of done

A new company can: install, run the golden-path wizard, get a sandbox key and first receipt, promote a use case to production with an approval artifact, see persona-appropriate dashboards with the four metric families, export a scheduled signed evidence pack, and do all of it from the desktop app or a browser console — with automated tests proving each path and design gates passing.
