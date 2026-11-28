# Private-AI Gap Audit — OpenLLM Studio

**Date:** 2026-11-23
**Scope:** `src/`, `src-tauri/src/`, `site/`, `e2e/`, `docs/`, `deploy/`, `migrations/`
**Purpose:** Honest, evidence-based inventory of what the product **does not yet provide** relative to 2026 enterprise private-AI research, to scope the next product cycle.
**Method:** Read the actual implementation (not the marketing/docs claims). Where documentation and code disagree, **the code wins**. Where a capability is only a config value, a UI toggle, or a hard-coded checklist item, it is scored as *partial* or *missing*, not *covered*.

> **Honesty note.** This product has a genuinely strong evidence core: hash-chained Ed25519-signed receipts, a real signed Compliance Passport (JSON + PDF), a reproducible SBOM, TRACE/RATS/EAT mapping, a Rust-enforced egress guard and classification router, database-backed RBAC, OIDC PKCE + JWKS verification, signed SAML with claim-scope checks, SCIM 2.0 endpoints, a headless VPC deployment, a gateway with key scopes/budgets, fleet tasks, a GPU pool, signed usage attestation, 4 starter kits, and a dozen ADOPT panels. What it largely lacks is the **product layer around that core**: self-service adoption, persona-specific surfaces, lifecycle governance, organizational metrics, and a real browser admin console. That distinction — "mechanism exists, product does not" — is the recurring theme of this audit.

---

## 1. Executive summary

### 1.1 Verdict

OpenLLM Studio is today a **local-first desktop tool with an unusually credible evidence engine**, not yet an enterprise private-AI platform. It can *prove* what happened on one machine (and, with manual assembly, across a few machines). It cannot yet **onboard an organization**, **govern the lifecycle of AI use cases**, **measure adoption or ROI**, or **let a CISO administer anything from a browser without installing software**. The research benchmarks are mostly written from the buyer's side of that gap; our implementation is mostly on the engineer's side.

The most commercially dangerous gaps are not cryptographic — they are **onboarding/intake**, **AI use-case inventory + approval workflow**, **JIT/persona-based access**, **product/ROI metrics**, and a **functional browser console**. A buyer who asks "how do 200 employees get from zero to governed in two weeks?" has no good answer in the current UI.

### 1.2 Scored gap table

Score is 0–10 for how completely the benchmark area is delivered as a *shippable enterprise capability* (not just a backend mechanism).

| # | Category | Score | Status | Key evidence (file paths / lines) | Priority |
|---|----------|------:|--------|--------------------------------------|----------|
| 1 | Onboarding & first-run | **3/10** | **Partial** | `src/components/Onboarding.tsx:39-41` (3-step, consumer); `src/components/Enterprise/BusinessSetupWizard.tsx:40,53-54` (6-step, "optional", in Settings); `src/pages/SettingsPage.tsx:405-416`; `src/components/Enterprise/StarterKitsPanel.tsx:114` (writes JSON only) | **P0** |
| 2 | Access & identity | **6/10** | **Partial** | `src-tauri/src/rbac.rs:41-48,110-135,169-179` (4 roles, 8 perms); `src-tauri/src/sso.rs:581-703,871-922,412-474`; `src-tauri/src/team_host.rs:298-315,1439-1500` (SCIM); no JIT/elevation/expiry/persona code found | **P0** |
| 3 | Metrics & observability | **3/10** | **Partial** | `src-tauri/src/metrics_aggregator.rs:11-19,45-87` (VRAM/tok-s/healthy only); `src-tauri/src/telemetry.rs:1-10` (opt-in local counters); `src/components/AgentTab/ModelMetricsPanel.tsx:247-261` (tokens/turns/tok-s); `src/components/Enterprise/HealthDashboard.tsx:151-173` | **P0** |
| 4 | Deployment & distribution | **5/10** | **Partial** | `deploy/` (Dockerfile, compose, helm, ecs, terraform, `headless/src/main.rs`); `src/main.tsx:21` (browser shim DEV-only); `src/lib/tauriInvoke.ts:16-33` (browser = mocks or throw); static templates, no generated bundle, no auto-discovery | **P1** |
| 5 | Governance workflow | **5/10** | **Partial** | `src-tauri/src/evidence.rs:518-599,606-746,1046-1208`; `src-tauri/src/it_admin.rs:451-907`; `src-tauri/src/evidence.rs:178-183,750-776` (append-only OFF by default); no retention policy / use-case inventory / promotion workflow found | **P0** |
| 6 | UX surfaces & design | **6/10** | **Partial** | `docs/DESIGN.md` (mature design system); `src/components/Onboarding.tsx:196-379` (accessible wizard); `src/pages/TeamAdminPage.tsx:26-44` (17 tabs, license-gated at `:63,109`); governance panels live in Settings (`SettingsPage.tsx:405-416`) | **P1** |
| | **Overall** | **≈4.7/10** | **Partial — evidence engine > product** | | |

### 1.3 One-line summary per benchmark cluster

| Research benchmark | Verdict |
|---|---|
| Golden path / self-service paved road with templates + policy-as-code auto-approval | **Missing** — templates exist but apply as static JSON, no auto-approval |
| 4-step onboarding (register → sandbox → integrate → production approval) | **Missing** — two unrelated wizards, neither is this flow |
| 10–15 min intake form; tiered risk intake with 5/15/30-day SLAs | **Missing** — no intake form, no risk tiering, no SLA clock |
| Pilot scorecard / time-boxed pilots | **Missing** |
| Persona-based access (CISO/GRC/IT/platform/dev/business/NHI) | **Missing** — 4 generic RBAC roles, no persona surfaces |
| JIT elevation, 21-day reviews + auto-revoke, MTTRv <30 min, named NHI owners, expiring grants | **Missing** |
| SCIM groups driving access | **Partial** — SCIM endpoints real; groups are read-only role projections, not IdP-driven RBAC |
| Adoption metrics (WAU 70%+, 3 sessions/user/wk, 15–20% power users, 3–4% shadow AI) | **Missing** — none collected |
| Governance metrics (evidence coverage, MTTRv, JIT %, inventory completeness, 200–400h→20–40h) | **Missing** |
| Cost metrics (cost/successful outcome, GPU util ≥50%, cache hit 50–80%, payback 13–24 mo) | **Missing** — cost is tracked per turn, not per outcome; no util/cache/payback |
| Perf/reliability (TTFT P99 300/400ms, ITL P99, error budget, DORA, eval thresholds, exception <5%) | **Missing** — only average tok/s and avg latency exist |
| Browser admin console without desktop install | **Missing** — static console served, but admin surfaces are Tauri-IPC bound |
| Auto-discovery of existing Ollama/vLLM/Bedrock | **Missing** — one Ollama health check; manual provider registration |
| Generated (filled-in) deployment bundle | **Missing** — hand-edit static templates |
| First-run flow not buried in settings | **Missing** — the business setup wizard is a Settings sub-tab |
| Automated scheduled evidence export | **Missing** — all exports are click-to-download |
| ≥6-month audit log retention | **Missing** — no retention policy; append-only triggers are opt-in |
| AI use-case inventory; approval workflow; sandbox→production promotion | **Missing** |

---

## 2. Detailed gaps by category

Effort key: **S** ≈ 1–2 weeks · **M** ≈ 3–6 weeks · **L** ≈ 2–3 months · **XL** ≈ 1+ quarter (one engineer).

---

### Category 1 — Onboarding & first-run

#### O1. No organization "golden path" / self-service paved road with policy-as-code auto-approval
**What exists:** Two disconnected wizards. `Onboarding.tsx:39-41` is a 3-step consumer flow (welcome → provider key OR local model → ready); it explicitly does not start a gateway, create a key, or emit a receipt. `BusinessSetupWizard.tsx:40` is a 6-step hardware→model→download→team host→client key→quickstart flow, but it is labelled **"optional"** (`:466`) and is a tab inside Settings (`SettingsPage.tsx:408`). `StarterKitsPanel.tsx:114` applies a kit by writing `.openllm/starter-kit.json` plus a manual checklist — the policy fragment is displayed as JSON (`:200-205`) but never evaluated or auto-approved.
**What's missing:** One paved-road path that provisions an organization, issues a sandbox, registers a runtime, and auto-approves low-risk requests through policy-as-code (OPA/Rego/Cedar or an internal rules engine). No "request → policy decision → provisioned" loop. No template that, when applied, actually configures enforcement, classification, egress, and receipts.
**Why it matters:** This is the single biggest driver of "skills gap / no business case" adoption failure in the research (67%/78% skills barriers, 65% lack business case). Without a paved road, every customer is a services engagement.
**Build suggestion:** Add `src-tauri/src/golden_path.rs` with a `ProvisioningPlan` (workspace + policy bundle + sandbox key + starter kit + readiness check). Expose `golden_path_plan()` (dry run) and `golden_path_apply()` (idempotent, writes a signed receipt). Wire an " organization setup" first-run screen that calls it. Make starter-kit policy fragments machine-evaluable and have `policy.rs` load them at startup.
**Effort:** **L** (backend rules engine + UI + tests).

#### O2. No 4-step onboarding (register → sandbox → integrate → production approval)
**What exists:** A local-device wizard and a local-gateway wizard, both purely technical. No notion of *organization*, *environment*, or *approval*.
**What's missing:** The four lifecycle stages, each with a persisted state machine: register org/admin → sandbox env with sample data and a scoped key → integrate one real provider/runtime with a time-boxed test → request production approval (signed by a CISO/IT approver). No environment entity exists in the schema (migrations `001`–`044` have no `environments` table).
**Why it matters:** Enterprise buyers expect an obvious path from evaluation to sanctioned use; without it, pilots never convert.
**Build suggestion:** New `environment` table (`sandbox|staging|production`, owner, policy_bundle_id, approved_by, approved_at, expires_at) + Tauri commands and a 4-step wizard. Reuse `gateway_create_client_key` for sandbox keys and `evidence::emit_receipt_in_tx` for every transition.
**Effort:** **L**.

#### O3. No 10–15 minute intake form or tiered risk intake with 5/15/30-day SLAs
**What exists:** Nothing. The closest is `NoLicenseTaxCalculator.tsx` (a cost-comparison marketing tool) and `ReadinessReport.tsx` (hardware/model fit report).
**What's missing:** A structured intake capturing use case, data classes, model/runtime, provider, owner, department, and intended users; a risk tier derived from those answers; an SLA clock (5 days low / 15 medium / 30 high) with an auditable timestamp; an assignee/queue.
**Why it matters:** Intake is where governance actually starts. It also feeds the use-case inventory (G1) and the pilot scorecard (O4), and it is the artifact a GRC team asks for first.
**Build suggestion:** `intake_submission` table + form in the ADOPT tab + status machine (`submitted|triaged|approved|rejected|expired`); SLA deadlines computed from `risk_tier` and surfaced as a countdown in admin. Emit a signed receipt on each transition.
**Effort:** **M**–**L**.

#### O4. No pilot scorecard or time-boxed pilots
**What exists:** `ReadinessReport.tsx` (fit/TCO) and `HealthDashboard.tsx:119-125` (4 local setup milestones). Neither measures a pilot outcome.
**What's missing:** A pilot record with start/end dates, success criteria (latency, cost, accuracy/eval threshold, user count, receipts/day), and a go/no-go decision recorded with evidence.
**Why it matters:** Research calls for time-boxed pilots with scorecards to kill bad use cases early; without one, "pilot purgatory" is the default.
**Build suggestion:** `pilot` table + scorecard UI that reads `get_usage_stats`, `verify_audit_chain`, and the eval harness (`src/lib/coding/evalHarness.ts`) to auto-fill metrics; decision button writes a signed receipt and either promotes (see G4) or closes the pilot.
**Effort:** **M**.

#### O5. First-run flow is effectively buried in Settings
**What exists:** The real setup wizard (`BusinessSetupWizard.tsx`) is rendered only at `SettingsPage.tsx:408`, behind the ADOPT tab strip (`:380-397`). The first-run modal (`Onboarding.tsx`) tells users "Takes about a minute" (`:246`) and only offers *provider key* or *local model* — it never mentions gateway, receipts, governance, or the 6-step business setup.
**What's missing:** A first-run path that is the paved road, with the governance concepts introduced in-context; the business setup should be the default enterprise path, not an optional sub-tab.
**Why it matters:** "Not buried in settings" is an explicit benchmark. A CISO who installs the app and sees only "paste an API key" will not discover the differentiator.
**Build suggestion:** Replace step 1 of `Onboarding.tsx` with a role/purpose choice ("just me" vs "my team / regulated deployment"). For the team path, launch a trimmed 4-step `GoldenPathWizard` (O2) and skip the consumer wizard entirely. Keep the existing consumer path for Free.
**Effort:** **M**.

---

### Category 2 — Access & identity

#### A1. No persona-based access model or persona-specific surfaces
**What exists:** Four generic roles — Owner/Admin/Member/Viewer — with a flat 8-permission matrix (`rbac.rs:41-48,110-135,169-179`): `audit:read`, `compliance:export`, `seat:manage`, `policy:write`, `gateway:key_manage`, `tool:approve`, `fleet:task_create`, `fleet:task_read`.
**What's missing:** The research personas have no representation: CISO (read-only posture), GRC (evidence packs), IT admin (config + break-glass), platform engineer (templates), developer (sandbox keys), business user (workspace), agents/NHIs (named owner + expiring grant). There is no `persona` field, no scoped dashboard, no "view as CISO" surface.
**Why it matters:** Buyers evaluate the console from their own seat. A single generic admin page (`TeamAdminPage.tsx`, 17 tabs) cannot serve all seven personas; it over-grants developers and under-serves executives.
**Build suggestion:** Add personas as **bundles of permissions + a landing view**, not new roles: extend `Permission` with `posture:read`, `evidence:export`, `breakglass:execute`, `template:publish`, `sandbox:key_create`, `workspace:use`, `agent:credential_use`. Add a `persona_assignments` table keyed by (email, persona, environment). Build a `PersonaHome` component with a role-aware card grid instead of exposing all 17 tabs.
**Effort:** **L**.

#### A2. No JIT elevation, 21-day access reviews, auto-revoke, or MTTRv
**What exists:** Static role assignments in `team_members` (role + status + last_active). SSO sessions are cached for 14 days (`sso.rs:208-218,549-568`), and `rbac.rs:274-284` treats a session as valid up to token expiry + 14 days. That is a *session* cache, not a revocation control.
**What's missing:** Time-bounded elevation (`granted_at`, `expires_at`, `approver`, `reason`), automatic revoke job, 21-day review cycle with recertification, and a measured **MTTRv** (mean time to revoke) with a <30 min target. No scheduler exists for any of this (grep for retention/review/elevation found only SAML replay TTL pruning).
**Why it matters:** "Standing privilege" is a top audit finding and a named research metric; 14-day cached sessions without an invalidate path are a security weakness.
**Build suggestion:** `elevation_grant` table + `rbac_request_elevation`/`rbac_revoke` commands + a startup/interval job that expires grants and emits `access.revoked` receipts. Add `mttrv` to the admin metrics (M1) computed from `requested_at → revoked_at`. Provide the "break-glass" button as a special elevation with mandatory reason and auto-expiry (e.g. 60 min).
**Effort:** **L**.

#### A3. Agents / non-human identities have no named owner or expiring grants
**What exists:** Gateway client keys are hashed and scoped with token budgets and rate limits (`rbac.rs:811-860`, `gateway.rs`), raw key shown once. Approved MCP registry entries exist. But a key is just a name + hash — no owner, purpose, environment, or expiry.
**What's missing:** NHI registry: owner email, purpose, environment, `expires_at`, rotation policy, last-used, and automatic disable on expiry. Fleet tasks and subagents currently run under whatever local identity is present.
**Why it matters:** Research explicitly calls for agents/NHIs with named owners and expiring grants; leaked or orphaned service keys are a common incident source.
**Build suggestion:** Extend `gateway_client_keys` with `owner_email`, `purpose`, `environment`, `expires_at`, `last_used_at`; enforce expiry in the gateway auth path (`gateway.rs` check around `:883`); add an "Agent identities" admin list with "revoke" and "rotate" actions, each producing a signed receipt.
**Effort:** **M**.

#### A4. SCIM groups do not drive RBAC; only tier mapping exists from SSO groups
**What exists:** Real SCIM 2.0 endpoints on the team host — `/scim/v2/Users`, `/scim/v2/Groups`, `/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` (`team_host.rs:298-315,1439-1500`), bearer-gated, with a persisted enable flag and status panel (`ScimPanel.tsx`). OIDC/SAML groups map to a **license tier** via `group_tier_mapping` (`sso.rs:57-60,681-686,781-789`).
**What's missing:** IdP group → *role/persona/environment* mapping. The four SCIM groups are read-only projections derived from the local `role` column (`team_host.rs:1452-1455`), i.e. the direction is reversed: the app publishes roles as groups, it does not consume IdP groups for authorization.
**Why it matters:** "SCIM groups" as an access-control input is a procurement checkbox and a real control; as currently built, removing someone in Entra does not automatically change their OpenLLM role unless they also stop having a valid session.
**Build suggestion:** Add `sso_group_role_mapping: HashMap<String, String>` to `SsoConfig`, apply it in `complete_oidc_auth`/`process_saml_assertion` to upsert `team_members.role`, and add a `scim` inbound sync command that reconciles group membership to roles with a signed receipt per change.
**Effort:** **M**–**L**.

#### A5. Signed SAML interoperability is explicitly limited
**What exists:** A deliberately narrow RSA-SHA256 enveloped-signature verifier with issuer/audience/recipient/InResponseTo/time-window/replay validation (`sso.rs:412-474,705-779,1127-1211`). The code documents its own limits.
**What's missing:** Standards-compliant C14N. The source itself states: *"interoperability with a real IdP is NOT guaranteed"* and recommends replacing the block with a standards-compliant XML-DSig/C14N library before production (`sso.rs:1131-1158`).
**Why it matters:** A CISO will test with their actual Okta/Entra SAML setup; rejection means SSO fails at the worst possible moment (procurement/security review).
**Build suggestion:** Replace the hand-written canonicalizer with `xmlsec`/`signedxml`-crate-backed verification or an external XML-DSig library; keep the bounded parser for claim extraction; add integration fixtures from at least two real IdPs.
**Effort:** **L**.

---

### Category 3 — Metrics & observability

#### M1. No adoption / product-usage metrics
**What exists:** Local token/turn accounting in `usage_tracker.rs` and `ModelMetricsPanel.tsx:247-261` (total tokens, turns, prompt/completion tokens, average tok/s, per-model breakdown, 12-week heatmap). Team usage exists in `TeamAdmin/TeamUsage.tsx`.
**What's missing:** **WAU**, **sessions/user/week**, **power-user density (15–20%)**, **shadow-AI estimate (3–4%)**, and per-department adoption. None of these strings appear anywhere in the source. There is no server-side aggregated event stream suitable for these calculations — `telemetry.rs:1-10` is opt-in, local-only, and counts only MCP server starts.
**Why it matters:** These are the research's adoption-health KPIs. Without them, neither the customer nor we can tell whether a rollout is working, and renewal conversations have no data.
**Build suggestion:** Add an `org_usage_daily` rollup (org, user_hash, date, sessions, turns, tokens, local_vs_cloud) computed from existing `usage_counts`/`agent_sessions` tables; expose `get_adoption_metrics()` returning WAU, sessions/user/week, power-user %, and a heuristic shadow-AI signal from gateway-denied/unknown-provider events. Render an "Adoption" card in `TeamDashboard`.
**Effort:** **M**.

#### M2. No governance-efficiency metrics
**What exists:** Raw ingredients only — `verify_audit_chain` (checked count), evidence templates, `evidence.rs` package `failed_checks`.
**What's missing:** **evidence coverage** (% controls with current, verified evidence), **MTTRv**, **JIT %**, **inventory completeness**, and the **200–400h manual → 20–40h automated** evidence-collection comparison. No aggregation over time exists.
**Why it matters:** This is the quantified ROI of the whole category. Without it we cannot substantiate the "20–40h automated" claim that justifies the price point.
**Build suggestion:** `get_governance_metrics()` computes: coverage = controls with status `verified` / total controls (from `control_list`); inventory completeness = installed models present in approved_models / installed; JIT % = temporary grants / all grants; MTTRv from A2. Add a "Governance ROI" panel showing the manual-vs-automated hours with the assumptions made explicit.
**Effort:** **M**.

#### M3. No cost-per-outcome, GPU utilization, cache-hit, or payback metrics
**What exists:** `UsageStats.total_cost_cents` is recorded per turn (`ModelMetricsPanel.tsx:10,10`); `NoLicenseTaxCalculator.tsx` computes TCO vs NIM/rented GPUs; `prefix_cache.rs` implements prompt caching; `gpu_pool.rs:457-510` aggregates scheduled jobs, usage, and per-department totals; `metrics_aggregator.rs:11-19` exposes VRAM and tokens/sec.
**What's missing:** **cost per successful outcome** (the research's metric — a turn is not an outcome), **GPU util ≥50%** (no utilization ratio is computed anywhere; `vram_free/total` is capacity, not utilization), **cache hit 50–80%** (no hit-rate counter is read or surfaced), **payback 13–24 mo** (calculator does not compute payback from measured savings).
**Why it matters:** These are the economic arguments for private AI. The app has the primitive data (prefix cache, GPU ledger, cost per turn) but does not turn it into a decision metric.
**Build suggestion:** Instrument `prefix_cache.rs` with hit/miss counters and export `openllm_cache_hit_ratio`; add `success` to usage records (user thumbs-up or eval-harness pass) and compute cost/successful outcome; add `gpu_utilization = busy_seconds / window_seconds` to `gpu_pool::stats`; add a payback widget that uses measured monthly savings rather than the static calculator inputs.
**Effort:** **M**–**L**.

#### M4. No TTFT/ITL P99, error budget, DORA, eval thresholds, or exception rate
**What exists:** `ModelMetricsPanel.tsx:121-124` computes average turn latency and average tok/s only. `metrics_aggregator.rs:45-87` exposes four gauges (VRAM total/free, tokens/sec, healthy). No percentile math, no SLOs, no error classification, no eval gate.
**What's missing:** **TTFT P99 (300ms baseline / 400ms RAG)**, **ITL P99**, **error budget burn**, **DORA-style deployment metrics**, **eval thresholds** gating releases, **exception rate <5%** (currently a hard-coded research figure in docs, not measured).
**Why it matters:** Enterprise SREs will not accept "average latency" as an SLO. The benchmark numbers are explicitly P99 and error-budget based.
**Build suggestion:** Add a `latency_samples` table/recording path at the gateway and agent runner: `ttft_ms`, `itl_ms[]`, `error`, `rag`, `timestamp`. Compute P99 in `metrics_aggregator` and expose `/metrics`; add an SLO config (`ttft_p99_ms`, `exception_rate_max`) and a `slo_status` row in HealthDashboard; wire the existing `evalHarness.ts` into a pass/fail gate with stored thresholds.
**Effort:** **L**.

#### M5. No automated scheduled evidence export
**What exists:** Export is entirely manual: `ReceiptsPanel.tsx:130-149` buttons call `exportSignedReceipts(format)` and download a file; `CompliancePassportPanel` and `it_admin.rs` generate packages on demand. `it_admin.rs:299-328` stores a `siem_webhook_url` and `send_evidence_to_siem` exists, but it is invoked on demand.
**What's missing:** A scheduler (daily/weekly/monthly) with retention and delivery confirmation. No cron job exists anywhere in `src-tauri/src` for evidence.
**Why it matters:** "Automated scheduled evidence export" is an explicit benchmark; manual export is exactly the 200–400h burden the category is supposed to remove.
**Build suggestion:** `evidence_schedule` table (frequency, framework, destination, last_run, next_run) + a Tokio interval task started in `lib.rs` that generates and signs a package, POSTs it to the configured SIEM webhook, and writes a `evidence.exported` receipt with delivery status. Add an admin "Evidence schedule" panel.
**Effort:** **M**.

---

### Category 4 — Deployment & distribution

#### D1. No functional browser-based admin console for IT/CISO
**What exists:** `deploy/headless/src/main.rs:64-69` serves the built Vite console at `/` via `ServeDir`, alongside the gateway and provider API, inside the VPC. The Dockerfile copies `dist` into `/app/console` (`deploy/Dockerfile:46`).
**What's missing (important nuance):** That console is the **desktop React build**, not a browser-native admin app. `main.tsx:21` installs the Tauri browser shim only in `DEV`. `tauriInvoke.ts:16-33` falls back to **in-memory mocks** (or throws) whenever `isTauri()` is false; `TeamAdminPage.tsx:2` imports `@tauri-apps/api/core` directly and would throw in a plain browser. There is no HTTP transport from the browser to the headless axum state. The headless binary exposes only `/healthz`, `/api/providers`, `/api/providers/chat`, and the gateway routes — **no admin REST API**. So the served console cannot read real receipts, roster, policy, or evidence in a browser.
**Why it matters:** The benchmark explicitly wants IT/CISO to administer without installing the desktop app. A static shell that shows mock data is worse than none — it damages trust.
**Build suggestion:** Either (a) expose the existing Tauri commands as authenticated axum admin routes (`/api/admin/*`) with bearer/session auth and build a browser `invoke` adapter that calls them, or (b) ship a dedicated lightweight `console-admin` Vite entry that imports an HTTP client instead of `@tauri-apps/api`. Option (a) maximizes code reuse via `openllm_studio_lib`.
**Effort:** **L**–**XL**.

#### D2. No auto-discovery of existing Ollama / vLLM / Bedrock
**What exists:** `useOllamaHealth.ts` and `checkOllamaHealth()` probe one hard-coded local Ollama endpoint; `discoverClusterWorkers` finds LAN cluster workers; `ConnectPanel.tsx:316-368` has manual forms for OpenAI-compatible and AWS Bedrock/SageMaker registration; `providers::register_from_env()` reads `OPENLLM_PROVIDERS_JSON`.
**What's missing:** A discovery service that scans localhost/known subnets for Ollama (`/api/tags`), vLLM/SGLang (`/v1/models`), llama.cpp servers, and detects AWS Bedrock availability from the credential chain — then proposes a filled-in provider registration to the user. No `/api/tags` probe exists.
**Why it matters:** "Integrate, don't migrate" is our positioning (plan doc §3.3), but the integration currently requires the user to know base URLs, model IDs, and auth modes. Auto-discovery is how that promise becomes real.
**Build suggestion:** `src-tauri/src/discovery.rs` — `discover_local_runtimes()` with short timeouts, egress-checked, returning `DiscoveredRuntime { kind, base_url, models[], auth_hint, confidence }`. Render a "Detected on this network" card in `ConnectPanel` with a one-click "Register" that calls the existing `providers_register` command and emits a signed receipt.
**Effort:** **M**.

#### D3. No generated (filled-in) deployment bundle
**What exists:** Static, hand-edited artifacts: `deploy/docker-compose.yml`, `deploy/helm/{Chart.yaml,values.yaml,templates/*}`, `deploy/ecs/task-definition.json`, `deploy/terraform/{main.tf,variables.tf}`, `deploy/Dockerfile`, and a detailed README (`deploy/README.md:21-135`).
**What's missing:** A command/UI that takes answers (org name, region, data class, provider list, SSO config, seat count, retention, subnet/VPC IDs) and writes a **complete filled-in bundle** — compose/Helm values/terraform tfvars/env — plus a signed manifest, zipped for download. Users currently copy examples and substitute placeholders by hand (`:24-27,99-132`).
**Why it matters:** Deployment friction kills mid-market deals that have no platform team. A generated bundle turns a 2-day integration into a 20-minute one and reduces misconfiguration.
**Build suggestion:** `deployment_bundle.rs` with a `BundleInputs` struct and `render_bundle()` using embedded templates (`include_str!` of `deploy/*`), writing `openllm-bundle/` (manifests + `README.md` + `manifest.sha256` signed). Expose `generate_deployment_bundle` command and a final step in the golden-path wizard (O1/O2).
**Effort:** **M**–**L**.

#### D4. Distribution is desktop-first; no hosted/managed option
**What exists:** Tauri desktop app (Windows/macOS/Linux icons + entitlements), plus self-hosted VPC container artifacts. The marketing site (`site/src/pages/{Home,Pricing,Security,Download}.tsx`) has no enterprise console/demo CTA; `site/src/content/plans.ts` has plan data only.
**What's missing:** A managed (or at least "one-click hosted") console/control plane so a CISO can evaluate without installing anything or asking IT for a VPC. Also missing: AWS Marketplace private-offer listing (identified as the key channel in `OPENLLM_MARKET_READY_PRODUCT_PLAN.md:261-267,283-288` but not implemented).
**Why it matters:** Self-serve evaluation and Marketplace procurement are named as decisive for the mid-market ICP; neither exists.
**Build suggestion:** Short term: a read-only demo console at `enterprise.openllm.studio` backed by the headless binary with sample signed data. Medium term: Marketplace listing + private offer flow. Keep the VPC container as the "data never leaves" tier.
**Effort:** **XL** (managed service) / **L** (demo console + marketplace).

---

### Category 5 — Governance workflow

#### G1. No AI use-case inventory
**What exists:** `CompliancePassport` has `data_inventory`, `installed_models`, `approved_models`, and control mappings (`evidence.rs:199-234,539-592`). SOC 2 packs include a model inventory artifact (`it_admin.rs:604-613`). Starter kits list "controls to evidence" (`StarterKitsPanel.tsx:190-198`).
**What's missing:** A **use-case** registry: use case name, owner, department, purpose, data classes, model(s), provider(s), tool/MCP list, risk tier, status, approvals, review date, linked receipts. This is distinct from model/data inventory and is the central artifact governance platforms sell.
**Why it matters:** The research lists AI use-case inventory as table stakes; assessors ask "show me every way AI is used in the org" — the current passport cannot answer.
**Build suggestion:** `ai_use_case` table + CRUD commands (permission `policy:write`) + an "AI inventory" admin tab with a lifecycle-status column. Make intake (O3) create a use-case row automatically, and have `build_compliance_passport` embed the full registry as a signed field.
**Effort:** **M**–**L**.

#### G2. No business approval workflow for AI use cases / policies
**What exists:** Approval UI exists for **coding-agent tool calls** (`CodingWindow/ApprovalDialog.tsx`, `src/lib/coding/approval.ts`) — that is runtime tool approval, not governance. RBAC has a `tool:approve` permission.
** What's missing:** A multi-step approval workflow with reviewers, comments, decisions, and expiry for *use cases, policy changes, model promotions, and exceptions*. No `approvals` table, no reviewer queue, no delegation.
**Why it matters:** "Approval workflow" is explicitly in the research; without it the system can only *attest* to decisions made elsewhere, not govern them.
**Build suggestion:** Generic `approval_request` table (kind, subject_id, requester, reviewer, due_at, decision, evidence_ref) + commands to request/approve/reject + a reviewer inbox in the persona home (A1). Every decision must write a signed receipt via `evidence::emit_receipt_in_tx` (already available) so the approval itself is evidence.
**Effort:** **L**.

#### G3. Sandbox → production promotion is absent
**What exists:** Gateway keys have scopes/budgets; classification routing enforces "confidential stays local" in Rust; egress is enforced; environments do not exist (see O2).
**What's missing:** A promotion gate: run tests/evals in sandbox, attach evidence (eval thresholds, pilot scorecard, approvals), then "promote" to production with a signed transition receipt and an immutable snapshot of the config at promotion time. No promotion command or state exists.
**Why it matters:** Without separation of environments, "sandbox" is just a folder; developers test against production-equivalent keys and data.
**Build suggestion:** Implement O2's environment model, then `promote_environment(env_id, evidence_refs, approver)` that validates required evidence (passing eval, signed approval, no open exceptions) and writes a `promotion` receipt + config snapshot. Expose in the golden path and the use-case detail page.
**Effort:** **L**.

#### G4. Append-only receipt ledger is opt-in, not default
**What exists:** Append-only triggers are defined in `migrations/044_append_only_evidence.sql` but the code deliberately does **not** install them at startup: `evidence.rs:178-183` comment says they are included so normal UPDATE maintenance keeps working, and `set_audit_readonly` (`:750-764`) + `audit_set_readonly` command (`:825-835`) require an admin to enable. `audit_readonly_enabled` (`:766-776`) reports state.
**What's missing:** Default-on immutability for governed installs, with an explicit maintenance mode (disable triggers under a signed, time-limited admin action). Today a user with DB access can rewrite receipts unless someone remembers to flip a switch.
**Why it matters:** The entire value proposition is "tamper-evident evidence." Shipping it off by default is a material trust gap, even though the hash chain detects most tampering.
**Build suggestion:** Install triggers at startup when `rbac::governed_install()` is true; for ungoverned installs show a one-click "Make ledger immutable" in the first-run flow. Add an `audit_maintenance_window` command (reason + 30-min expiry + signed receipt) that temporarily drops triggers.
**Effort:** **S**–**M**.

#### G5. No audit-log retention policy (≥6 months) or legal hold
**What exists:** `app_logging.rs:339` tests crash-report retention (keep 10 newest). Starter-kit checklists mention "Retention and legal-hold settings documented" and "WORM-equivalent retention policy configured" (`starter_kits.rs:135,164`) — these are **text in a checklist**, not features. No `retention_days` setting, no purge job, no legal hold exists for `audit_events`.
**What's missing:** Configurable retention with a default ≥180 days (6 months), legal-hold flag that blocks purging, and a documented export-before-purge flow. Also no cap on DB growth.
**Why it matters:** Explicit benchmark, and a common audit finding ("logs retained for an insufficient period"). Conversely, unbounded growth is an operational risk.
**Build suggestion:** `evidence_retention` config (min 180 days, legal_hold bool) + purge job that deletes only rows beyond the window, refuses when legal hold is set, and writes a signed `audit.purged` receipt with counts. Surface "Retention: 180 days (legal hold: off)" in the Passport posture.
**Effort:** **M**.

#### G6. Evidence collection is still manual and template sources are fixed
**What exists:** Strong generation and verification: `build_compliance_passport` (`evidence.rs:518`), signed PDF (`:1046`), `verify_passport` (`:606`), `ComplianceSuite` for SOC 2/GDPR/HIPAA (`it_admin.rs:521-687`), custom templates (`it_admin.rs:909-1175`).
**What's missing:** Six hard-coded sources only (`EVIDENCE_TEMPLATE_SOURCES`, `it_admin.rs:918-925`); no user-defined evidence queries, no continuous control monitoring (checks run only when a package is generated), no delta between periods, no scheduled delivery (M5).
**Why it matters:** The 200–400h → 20–40h claim requires continuous collection, not on-demand snapshotting.
**Build suggestion:** Add a control-monitor loop (daily) that records each `ComplianceControl.status` over time into `control_status_history`; add "new evidence since last period" diff; allow template sections backed by a signed SQL-free query DSL.
**Effort:** **L**.

---

### Category 6 — UX surfaces & design

#### U1. Governance features are scattered across Settings and Team Admin, not role-organized
**What exists:** A polished, consistent design system (`docs/DESIGN.md`, `SettingsKit.tsx`), an accessible onboarding modal (`Onboarding.tsx:196-379` with focus management, radiogroups, aria-invalid), 12 ADOPT sub-tabs in Settings (`SettingsPage.tsx:405-416`), and 17 tabs in Team Admin (`TeamAdminPage.tsx:26-44`).
**What's missing:** No information architecture by persona or by lifecycle stage. A GRC user must know that "Passport", "Receipts", and "Evidence templates" are three separate tabs; a CISO has no posture-only view; IT admin config is split between Settings → Team & Enterprise (`TeamEnterpriseTab.tsx:377-405`) and Team Admin → Host and policy.
**Why it matters:** Even correct features fail when the buyer cannot find them. The benchmark calls for distinct surfaces per persona.
**Build suggestion:** Introduce a `PersonaHome` (A1) with four cards: *Posture* (read-only chain/egress/classification summary), *Evidence* (generate/verify/export), *Access* (roster, SCIM, elevating grants), *Operations* (templates, fleet, GPU). Keep deep tabs as drill-downs but make the home the default for each persona.
**Effort:** **M**.

#### U2. Honest but dead-end UI states for missing capabilities
**What exists:** Some surfaces are refreshingly honest: `HealthDashboard.tsx:229-235` shows "Notary trust badges: Not available" and explains no command exposes badge state. That is good practice.
**What's missing:** These dead ends are not converted into roadmap-aware CTAs, and several capabilities referenced in the UI do not exist as commands (e.g. the Health Dashboard note about notary badges). Elsewhere the UI can over-promise: starter kits display "Retention and legal-hold settings documented" as a checklist item without the feature existing (G5).
**Why it matters:** Mixed signals erode trust with assessors who click through the console during a demo.
**Build suggestion:** Add a `Capability` registry shared by UI and backend; render missing capabilities with a consistent "Planned — 2026 Qn" badge and, where a mock would be misleading, keep the honest empty state. Remove checklist items that imply unimplemented controls.
**Effort:** **S**–**M**.

#### U3. Marketing site and in-app story do not match the evidence positioning
**What exists:** `site/src/pages/Home.tsx:58-63` sells team policy, shared host, and usage reporting; `Security.tsx:34-85` describes admin controls; `Pricing.tsx` references compliance exports and SSO. The research-backed plan doc (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:15-19,92-103`) positions "the trust layer for private AI / evidence, not compliance claims."
**What's missing:** No `/enterprise` page centered on signed evidence, no demo booking, no use-case inventory story, no published evidence format. The site's language is "local AI with team controls," which is the commoditized category we explicitly decided not to compete in.
**Why it matters:** The buyer we want (CISO / Head of AI Governance) will not recognize the product from the current site.
**Build suggestion:** Add `site/src/pages/Enterprise.tsx` with the evidence-chain narrative, a sample passport (redacted), the TRACE mapping, and a "book a pilot" CTA that writes to the intake form (O3).
**Effort:** **M**.

---

## 3. Top 10 gaps ranked by market impact

Ranking combines: buyer-visible in first demo, frequency in the research benchmarks, and revenue blockage.

| Rank | Gap | ID | Impact rationale | Effort |
|-----:|-----|----|------------------|--------|
| **1** | AI use-case inventory + approval workflow | G1, G2 | The central artifact governance buyers ask for; without it we are an evidence utility, not a governance platform. Blocks the category claim. | L |
| **2** | Functional browser admin console (IT/CISO, no install) | D1 | Explicit benchmark; security buyers will not install a desktop app just to review posture. Demo-killer. | L–XL |
| **3** | Golden path + 4-step onboarding with auto-approval | O1, O2, O5 | Solves the #1 adoption barrier (skills/time-to-value) and the 15-min time-to-first-receipt goal. | L |
| **4** | Persona-based access surfaces (CISO/GRC/IT/platform/dev/NHI) | A1, U1 | Makes each buying-committee member see themselves in the product; reduces over-granting. | L |
| **5** | Adoption + governance ROI metrics (WAU, coverage, MTTRv, hours saved) | M1, M2 | Required to prove value and justify ACV; currently we can only show tokens, not outcomes. | M |
| **6** | Intake form, risk tiering, SLAs, pilot scorecard | O3, O4 | The operational front end of governance; without it there is no repeatable sales motion. | M–L |
| **7** | JIT elevation, 21-day reviews, auto-revoke, NHI expiring grants | A2, A3, A4 | Top audit findings and named security metric (MTTRv <30 min); standing privilege is a blocker in security review. | L |
| **8** | Auto-discovery + generated deployment bundle | D2, D3 | Makes "integrate, don't migrate" real; directly cuts integration time and support cost. | M–L |
| **9** | Perf/economic SLOs (TTFT/ITL P99, error budget, GPU util, cache hit, cost/outcome) | M3, M4 | Needed for SRE credibility and the 50%-idle-GPU value story; differentiates from commodity observability. | L |
| **10** | Retention/legal hold + default-on append-only + scheduled evidence export | G4, G5, M5 | Compliance-table-stakes and the source of the 200–400h → 20–40h efficiency claim. | M |

**Fastest high-value wins (do these first):** G4 (append-only default-on, S–M), M5 (scheduled SIEM export, M), D2 (auto-discovery, M), U2 (honest capability registry, S–M). Each is comparatively small and removes a specific "you don't have X" objection.

---

## 4. What the app genuinely already has (verified, for calibration)

To avoid over-correcting, these benchmarks are **covered** and should not be re-scoped:

| Capability | Verified implementation |
|---|---|
| Hash-chained, Ed25519-signed receipts | `src-tauri/src/audit_logger.rs`; verification via `verify_audit_chain`; `evidence::emit_receipt_in_tx` for atomic receipts |
| Signed Compliance Passport (JSON + PDF) | `src-tauri/src/evidence.rs:518-599,912-1105,1212-1217` |
| SBOM (reproducible, CycloneDX-like) | `evidence.rs:25-160` (runtime parse of embedded `Cargo.lock`) |
| TRACE / RATS / EAT mapping | `evidence.rs:336-388` and `build_trace_bundle` (`:1386-1408`) |
| Gateway keys with scopes, token budgets, rate limits | `src-tauri/src/rbac.rs:811-860`; `gateway.rs` key hash/auth |
| Provider adapters (Ollama/vLLM/SGLang/llama.cpp-compatible, Bedrock, SageMaker, Azure, Vertex) | `src-tauri/src/providers.rs` (e.g. `:884`, `:1364-1478`, `:2124-2227`) |
| VPC deployment artifacts | `deploy/` — Dockerfile, compose, Helm, ECS, Terraform, headless axum binary |
| Rust-enforced egress allowlist / deny-all | `src-tauri/src/egress.rs`; gated in `web_commands.rs:49-52`, `sso.rs:40-45`, and other network paths |
| Rust-enforced classification routing | `src-tauri/src/classification.rs`; `providers.rs` `DataClass` + `route_decision` |
| RBAC with 4 roles and permission matrix | `src-tauri/src/rbac.rs:41-48,110-179,439-454` |
| OIDC + PKCE + JWKS-verified ID tokens | `src-tauri/src/sso.rs:581-703,871-922` |
| Signed SAML with claim-scope validation (with documented C14N limitation) | `sso.rs:412-474,705-779,1127-1211` |
| SCIM 2.0 endpoints | `src-tauri/src/team_host.rs:298-315,1439-1500` |
| Fleet tasks and GPU pool | `src-tauri/src/fleet_tasks.rs`, `gpu_pool.rs` |
| Signed usage/metering attestation | `src-tauri/src/usage_tracker.rs:455+` |
| 4 starter kits and ~12 ADOPT panels | `src-tauri/src/starter_kits.rs`; `src/components/Enterprise/index.ts`; `SettingsPage.tsx:405-416` |
| Mature visual design system | `docs/DESIGN.md`; `src/components/settings/SettingsKit.tsx` |

---

## 5. Suggested next-cycle sequencing

1. **Cycle 1 (weeks 1–6) — "Make the evidence product findable and automatic."** G4, M5, U2, D2. All S–M, all remove concrete objections.
2. **Cycle 2 (weeks 7–14) — "Govern the lifecycle."** G1, G2, O3, O5, A1/U1. This is the category-defining step.
3. **Cycle 3 (months 4–6) — "Prove value and operate."** M1, M2, O4, D3, G5, A3. Adds ROI numbers, pilots, and bundle generation.
4. **Cycle 4 (months 7–9) — "Enterprise surfaces."** D1, A2, M3, M4, A5, G6. Browser console, JIT/revocation, SLOs.

**Exit criterion for the next cycle:** a new admin can complete register → sandbox → integrate → approved production use, with an AI use-case inventory entry and a signed evidence pack, without reading a README — in under 30 minutes. Today that path does not exist; that is the gap to close.

---

*Prepared as a read-only audit. No source files were modified.*
