# Private-AI Infrastructure & Onboarding Plan

> **Status:** Planning document only — no code changes are proposed or made here.
> **Date:** 2026-11-23
> **Scope:** Deployment tiers, onboarding mechanism, validation, and implementation backlog for OpenLLM Studio's private-AI governance/evidence platform.
> **Grounding:** All "existing" claims reference verified code in this repository (`src/`, `src-tauri/src/`, `deploy/`, `e2e/`). All figures sourced from 2026 research are labelled as **research inputs / targets**, not as current product behaviour. Items labelled **GAP** do not exist in the codebase today and are proposed work.

---

## 0. Executive summary

OpenLLM Studio already ships the *substance* of a private-AI governance platform: signed receipts, a Compliance Passport (JSON + PDF), a real SBOM, TRACE mapping, a per-client-key gateway, provider adapters (OpenAI-compatible, AWS Bedrock/SageMaker, Azure, Vertex), VPC deployment artifacts (Docker / Helm / ECS / Terraform), enforced egress + data-classification routing, signed-license RBAC, OIDC + PKCE + JWKS, signed SAML with claim-scope validation, SCIM 2.0, an approved MCP registry, fleet tasks, a GPU pool, usage attestation, 4 vertical starter kits, and 12 ADOPT panels. The full test suite is green.

What is **missing** is the *paved road* around that substance: a repeatable first-run → sandbox → approval → production → first-evidence journey, tier-appropriate defaults, an intake/risk-tiering process with SLAs, pilot discipline, persona-specific views, and a metrics/observability layer that lets an organisation prove adoption, governance, cost/ROI and operations.

Research inputs (2026) that shape this plan:

| Research finding | How it lands in this plan |
|---|---|
| **Golden path / paved road.** Platform team pre-builds template, CI/CD, infra config, security controls, observability; self-service consumption. Gartner: 80% of large engineering orgs have platform teams by 2026. | Tier C is the "platform team product": one golden template (`deploy/` Helm/Terraform/ECS plus a signed baseline policy) that project teams consume by filling a form, not by re-deriving infra. Tiers A/B get progressively smaller paved roads. |
| **4-step onboarding.** (1) register form 10–15 min → (2) sandbox key (rate-limited, shared namespace, 7-day retention) → (3) integrate/test with tagged observability → (4) security review → production key (dedicated namespace, 1000 req/min, 90-day retention). | §2 implements exactly this, mapped to existing UI surfaces and `gateway_create_client_key` (§2.4–2.6). Namespace/retention are **GAP**; rate limiting and token budgets already exist. |
| **Tiered intake + SLAs.** 5 / 15 / 30 business days for Tier 1 / 2 / 3; intake → triage → risk tier → impact assessment → decision; each stage produces a named artifact. | §2.5 defines the intake state machine and the five named artifacts, with SLA clocks. **GAP** — no workflow engine exists today. |
| **Pilot discipline.** 2–3 workflows, weighted scorecard (business value 20%, data readiness 15%, risk 15%, time-to-value 10%), named owner, baseline BEFORE build, time-box 4–6 weeks. Retrofitting governance costs 3–5× more. | §1 (each tier's "done" includes a baseline + scorecard gate) and §2.3 (guided setup captures baseline before first key). **GAP** — scorecard is not implemented. |
| **Personas.** CISO (read-only posture), Compliance/GRC (evidence export), IT admin (config, MFA, break-glass), Platform engineer (deploy via templates), Developer (sandbox key), Business user (workspace user), Agents/NHIs (task-scoped expiring grants, named owner). SCIM groups, JIT elevation, 21-day access reviews with auto-revoke, MTTRv < 30 min. | §2.7 persona view matrix; §0.2 metrics. RBAC roles Owner/Admin/Member/Viewer exist; SCIM/SSO exist. JIT elevation, 21-day reviews, auto-revoke, NHI expiry are **GAP**. |
| **Metrics families.** Adoption (WAU ≥70%, sessions/user/week ≥3, power users 15–20%, shadow AI 3–4% healthy); governance (evidence coverage, MTTRv, % JIT, inventory completeness, 200–400 manual vs 20–40 automated evidence hours); cost/ROI (cost per successful outcome, GPU util ≥50%, cache hit 50–80%, payback 13–24 mo); operations (TTFT P99 300 ms chat / 400 ms RAG, ITL P99, error budget, DORA, eval thresholds, exception rate <5%). | §0.2 defines the four metric families and how existing Rust commands (`get_usage_stats`, `gpu_pool_stats`, `prefix_cache`, `get_cluster_metrics`, `health` panel) can source them. Where no source exists it is marked **GAP**. |

### 0.1 Design principles

1. **Reuse, don't re-invent.** Every tier consumes the same Rust library and the same ADOPT panels; tiers differ in defaults, gating, and ops surface, not in feature forks. This mirrors the existing `deploy/README.md` statement that the VPC container "reuses the same Rust library as the desktop app; there is no forked logic."
2. **Progressive disclosure.** A Solo user sees chat + local model + a "you already have receipts" nudge. An enterprise admin sees intake queues, SCIM, SSO, evidence templates and fleet controls. Same components, gated by role and license tier (`license_manager::Feature`).
3. **Evidence is the product.** The end state of every tier is *first evidence*, not "key created." A key without a verifiable receipt is an incomplete onboarding.
4. **Baseline before build.** Capture the pilot's pre-state (manual evidence hours, current TTFT, current exception rate) before issuing the sandbox key, otherwise ROI is unprovable and governance retrofits cost 3–5× more.
5. **Named artifacts at every gate.** Each onboarding stage emits a file/receipt that the next stage consumes, so the process is auditable after the fact.

### 0.2 Metrics framework (targets from research, sourced where possible)

| Family | Metric | Research target | Existing source | Gap |
|---|---|---|---|---|
| Adoption | Weekly active users (WAU) | ≥70% of provisioned seats | `get_usage_stats`, `get_usage_by_member` (`commands.rs`) | Aggregation/dashboard |
| Adoption | Sessions/user/week | ≥3 | `list_agent_sessions_count`, `get_usage_recent` | Dashboard |
| Adoption | Power users | 15–20% of population | `get_usage_by_member` | Definition + dashboard |
| Adoption | Shadow-AI rate | 3–4% considered healthy | none | **GAP** — needs egress/DNS signal; `egress_snapshot` is a policy snapshot, not usage telemetry |
| Governance | Evidence coverage | % workflows with a signed receipt | `export_signed_receipts`, `generate_compliance_passport` | Coverage rollup |
| Governance | MTTRv (mean time to revoke/verify) | <30 min | `gateway_revoke_client_key`, `revoke_seat` | Timing instrumentation |
| Governance | JIT elevation share | track % privileged actions via JIT | RBAC `require_permission` | **GAP** — JIT not implemented |
| Governance | Inventory completeness | % assets with SBOM + passport | `generate_sbom`, `generate_compliance_passport` | Rollup |
| Governance | Evidence hours | 200–400 manual → 20–40 automated | `generate_soc2_evidence_package`, `render_custom_compliance_report` | Before/after capture in pilot |
| Cost/ROI | Cost per successful outcome | trend down | `get_team_billing_stats`, `usage_attestation` | Outcome definition |
| Cost/ROI | GPU utilisation | ≥50% | `gpu_pool_stats`, `get_cluster_metrics` | Dashboard |
| Cost/ROI | Cache hit rate | 50–80% | `prefix_cache` (Rust module) | Exposed metric |
| Cost/ROI | Payback period | 13–24 months | none | **GAP** — input to readiness calculator |
| Operations | TTFT P99 | 300 ms chat / 400 ms RAG | `runtime_bench`, Health panel | P99 aggregation |
| Operations | ITL P99 | track | none | **GAP** |
| Operations | Error budget / DORA | track | `app_logging`, `get_crash_log` | Pipeline |
| Operations | Eval thresholds | pass per eval suite | `evals/` directory | CI gate |
| Operations | Exception rate | <5% | `egress` denials, `mcp` approvals | Rollup |

---

## 1. Three deployment tiers

Each tier section uses the same five-part shape: **who/what they get → setup steps → "done" → existing features serving them → gaps**.

### 1.1 Tier A — Solo / one-GPU individual

**Who / what they get.** One person, one machine, local-first. No server, no account, no approval workflow. The value proposition is "private AI that still produces proof": local inference plus automatically generated signed receipts and a Compliance Passport, with zero infrastructure.

**Existing features that serve them**
- Local runtime: `detect_hardware`, `list_models`, `pull_model`, `send_chat_message`, `get_loaded_model`, `runtime_bench` (`src-tauri/src/commands.rs`).
- Guided model install: `ModelWizard.tsx`, `ModelLibraryTabs.tsx`.
- First-run: `src/components/Onboarding.tsx` (3 steps: welcome → provider key or local → ready), gated by `onboardingDone()` in `localStorage`.
- Evidence: `evidence::generate_compliance_passport`, `generate_sbom`, `export_signed_receipts`, `verify_audit_chain`, `notary::notary_sign_file` (all registered in `src-tauri/src/lib.rs`).
- ADOPT panels reachable from Settings → Team & Enterprise: `ReceiptsPanel`, `CompliancePassportPanel`, `HealthDashboard`, `ReadinessReport`, `BusinessSetupWizard` (`src/pages/SettingsPage.tsx:73-88`, `406-413`). These are explicitly "local tools; every user can inspect their own receipts."
- Secret storage: `get_app_secrets` / `set_app_secret` (OS-keychain vault), used in `App.tsx:59-96`.

**Setup steps (target UX)**
1. Install signed binary (code signing/notarization is tracked in `archive/PRODUCTION_HARDENING_ROADMAP.md` Phase 0 — verify current state before promising a no-warning install).
2. Launch → `BootScreen` → `Onboarding` step 0 (welcome) → step 1 (paste provider key **or** choose local model). Provider-key validation already distinguishes `valid` / `invalid` / `unreachable` (`Onboarding.tsx:51-78`).
3. If local: `detect_hardware` → `get_model_recommendations` → `get_recommended_binary` → `download_binary` / `pull_model`. If provider key: `checkProviderKey` → `set_app_secret`.
4. Send one chat message → a signed receipt is written and the Receipts panel shows a non-empty state.
5. Click "Export passport" → JSON + PDF generated locally. First evidence achieved.

**"Done" looks like**
- One working inference path (local or provider) after ≤10 minutes.
- A signed receipt exists for the first chat, verifiable with `verify_audit_chain` / `verify_passport_json`.
- A Compliance Passport (JSON + PDF) exports with an SBOM and TRACE mapping.
- Empty states are informative: "No receipts yet — send a message to create your first" (not a blank panel).
- Pilot discipline even at solo scale: capture a one-line baseline ("before: no audit trail; after: signed receipt per interaction") in the Readiness & ROI panel.

**Gaps (GAP)**
- No "sandbox vs production" concept for an individual — unnecessary for Tier A, explicitly defer.
- No lightweight golden template: the paved road for one GPU is mostly the onboarding wizard; `BusinessSetupWizard` is business-oriented and may need a "just me" branch.
- Metrics dashboard is per-panel, not a single adoption/governance view.

---

### 1.2 Tier B — Small team (5–50 people, shared server or cloud)

**Who / what they get.** A shared team instance, central config, per-client gateway keys, basic roles, shared prompt/model registries, and evidence that covers the team not just the individual. Platform-ish user: a tech lead acts as the de-facto platform team, pre-configuring a template others consume.

**Existing features that serve them**
- Team host: `start_team_host`, `stop_team_host`, `get_team_host_status`, `connect_team_host`, `is_using_remote_host`, `get_team_host_persist` / `set_team_host_persist` (`commands.rs:3151-3371`, `5307-5328`).
- Seats & roles: `list_team_members`, `invite_team_member`, `revoke_seat`, `update_member_role`, `list_team_seats`, `invite_team_seat`, `transfer_team_seat`, `activate_team_seat`, `get_seat_info`. RBAC roles and permissions live in `src-tauri/src/rbac.rs`: `TeamRole` = Owner / Admin / Member / Viewer; `Permission` = audit:read, compliance:export, seat:manage, policy:write, gateway:key_manage, tool:approve, fleet:task_create, fleet:task_read (`rbac.rs:39-181`).
- Gateway keys: `gateway_create_client_key(name, scopes, token_budget, rate_limit_per_min, claimed_email)`, `gateway_list_client_keys`, `gateway_revoke_client_key`, `gateway_usage` (`rbac.rs:811-931`; registered in `lib.rs:1579-1582`). Rate limiting and token budgets exist; per-key scopes exist.
- Shared assets: prompt library (`list_prompts`, `create_prompt`, `get_prompt_versions`, `rollback_prompt`), model registry (`publish_model_to_registry`, `list_published_models`), shared sessions (`share_agent_session`, `get_shared_session_context`), shared inference endpoints (`save_shared_inference_endpoint`).
- Settings enforcement: `push_team_enforcement`, `get_enforced_restrictions`, `check_feature_allowed`, `sync_team_enforcement`.
- Governance: `query_audit_events`, `export_audit_events`, `generate_access_control_report`, `generate_soc2_evidence_package`, `set_air_gap_mode`, `set_data_residency_config`.
- Collaboration: `fleet_*` commands, `ConnectPanel`, `ClassificationPanel`, `StarterKitsPanel`, `GpuPoolPanel`.
- Deployment: `deploy/docker-compose.yml` (loopback-only single-node VPC), `deploy/Dockerfile`, `deploy/headless/`.

**Setup steps (target UX, the "small paved road")**
1. Tech lead deploys `docker compose -f deploy/docker-compose.yml --env-file .env up --build` per `deploy/README.md` (sets `OPENLLM_GATEWAY_TOKEN`, checks `/healthz`). This is the pre-built template.
2. Lead opens Team admin (`src/pages/TeamAdminPage.tsx`) → invites members via `invite_team_seat`, assigns roles, sets classification policy via `set_routing_policy`.
3. Each developer follows the 4-step onboarding (§2): register → sandbox key (rate-limited, low token budget) → integrate/test with tagged headers → lead approves → production key.
4. Lead publishes a golden prompt + model to the shared registry; developers consume via `list_prompts` / `list_published_models`.
5. Team exports its first evidence package (audit events + passport + SBOM) from the Receipts/Passport panels.

**"Done" looks like**
- All 5–50 members provisioned via seats, least-privilege roles assigned, SSO optional (Enterprise-tier feature per `license_manager::Feature::Sso` — Tier B typically uses local accounts).
- At least 2 sandbox keys issued and at least 1 promoted to production after a recorded decision artifact.
- Team-wide evidence coverage: ≥1 signed receipt per active workflow; one exported SOC 2 evidence package.
- Baseline captured before build (manual evidence hours, current exception rate) so the pilot scorecard can be filled at 6 weeks.
- `get_usage_stats` / `get_usage_by_member` show non-zero adoption.

**Gaps (GAP)**
- **Sandbox key semantics:** no shared namespace or 7-day retention field on `gateway_client_keys` (schema at `gateway.rs:45-56` has scopes, token_budget, rate_limit_per_min, revoked_at — no namespace/expiry). Must be added.
- **Approval workflow:** no intake/triage/risk-tier state machine or SLA clock.
- **Tagged observability:** no structured request-tag propagation from gateway → receipts → metrics.
- **Access reviews:** no 21-day auto-revoke.
- Metrics rollups and a single adoption/governance dashboard.

---

### 1.3 Tier C — Company / enterprise (200–5000, multi-environment, VPC/on-prem/cloud)

**Who / what they get.** A platform team delivers a golden path: pre-built infra templates, CI/CD, security controls and observability; product teams self-service through intake. Multi-environment (dev/staging/prod), VPC/on-prem/cloud deployment, identity federation, SCIM lifecycle, strict governance and full evidence export. CISO/GRC/IT-admin personas are first-class.

**Existing features that serve them**
- **VPC deployment artifacts** (`deploy/README.md`): `Dockerfile`, `docker-compose.yml`, `helm/` (ClusterIP, non-root, PVC, no ingress object), `ecs/task-definition.json` (Fargate, awsvpc, no public IP, Secrets Manager token), `terraform/` (VPC-safe network + ECS module). No OpenLLM-hosted service calls.
- **Cluster mode**: `add_worker_by_ip`, `discover_workers`, `list_workers`, `regenerate_worker_token`, `get_cluster_status`, `get_cluster_metrics`, `get_cluster_audit_log`, `get_cluster_tls_state`, `rotate_cluster_tls`, `set_cluster_mode_enabled` (`cluster_commands`, `lib.rs:1502-1512`).
- **Identity**: OIDC + PKCE + JWKS and signed SAML with claim-scope validation (`sso::configure_sso`, `begin_oidc_auth`, `complete_oidc_auth`, `process_saml_response`, `has_valid_sso_session`, `sso_sign_out`, `lib.rs:1514-1522`); SCIM 2.0 (`team_host::scim_set_enabled`, `scim_status`, `lib.rs:1618-1619`; `ScimPanel.tsx`).
- **RBAC from signed license**: `license_manager` Enterprise features include `Sso`, `AirGap`, `ProxySupport`, `AutoUpdateControl`, `CustomReportTemplates`, `ClusterMode` (`license_manager.rs:53-69`); `rbac::resolve_actor`, `signed_license_email`, `check_sso_enforcement`, `ensure_sso_enforced_session`.
- **IT admin**: `apply_deployment_config_command`, `load_deployment_config_command`, `get/set_auto_update_config_command`, `generate_it_usage_report_command`, `get_proxy_config_command`, `export_gpo_template_command`, SIEM webhook + `send_evidence_to_siem`, evidence templates (`it_admin`, `lib.rs:1524-1530`, `1609-1617`).
- **Governance/prove**: egress policy (`set_egress_policy_command`, `get_egress_policy`, `egress_snapshot`, `check_egress_allowed`), notary gate (`notary_verify_before_load`, `audit_set_readonly`), classification routing (`classify_text`, `get_routing_policy`, `set_routing_policy`), compliance reports (`generate_gdpr_report`, `generate_hipaa_report`, `generate_data_residency_report`), usage attestation (`usage_attestation`, `attest_usage`).
- **Providers**: `provider_list`, `provider_health`, `provider_register_openai_compatible`, `provider_register_aws`, `provider_chat`, plus cloud registry push/pull/list/verify with Ed25519 trust root (`providers.rs`, `cloud_registry.rs`, `deploy/README.md:78-95`).
- **Operations**: `HealthDashboard`, `FleetConsole`, `GpuPoolPanel`, `ReadinessReport`, `NoLicenseTaxCalculator`, 12 ADOPT panels.

**Setup steps (target UX, the full golden path)**
1. Platform team applies the golden template: pick Helm **or** ECS **or** Terraform from `deploy/`; inject `OPENLLM_GATEWAY_TOKEN` from a Secret/SSM; pin the org Ed25519 signer public key in every site (`trusted_signer_pubkey`, `deploy/README.md:93-95`); restrict ports to an internal LB.
2. Configure identity: `configure_sso` (OIDC or signed SAML), `rbac_set_owner_email`, `rbac_enforce_sso`, `scim_set_enabled`, map SCIM groups → `TeamRole`.
3. Set policy baseline: `set_egress_policy_command`, `set_routing_policy`, `set_data_residency_config`, `set_air_gap_mode` (if applicable), SIEM webhook.
4. Product teams self-service via the intake form (§2.5): Tier 1/2/3 risk classification auto-assigns an SLA (5/15/30 business days) and a reviewer. Each stage writes a named artifact.
5. Sandbox → integrate/test (tagged observability) → security review → production key with dedicated namespace, 1000 req/min, 90-day retention.
6. Pilot: 2–3 workflows, named owner, weighted scorecard, 4–6 week time-box, baseline captured first.
7. Ongoing: 21-day access reviews with auto-revoke; JIT elevation for privileged actions; agents/NHIs receive task-scoped expiring grants with a named owner; CISO views read-only posture, GRC exports evidence, IT admin handles break-glass.

**"Done" looks like**
- Golden template deploys to dev/staging/prod with a single reviewed change; no forked logic.
- SSO enforced, SCIM groups mapped, break-glass procedure documented and tested, all privileged actions attributable.
- Intake SLAs met for the first 10 requests; every request has all five named artifacts.
- Evidence coverage and inventory completeness reported; evidence generation time in the 20–40 h automated band vs a 200–400 h manual baseline.
- GPU utilisation ≥50%, cache hit 50–80%, TTFT P99 within 300 ms chat / 400 ms RAG, exception rate <5% (research targets).
- Revoke path exercised: MTTRv <30 min demonstrated in a game day.

**Gaps (GAP)**
- Intake/SLA workflow engine and artifacts.
- Namespace + retention fields on gateway keys; dedicated-vs-shared namespace enforcement.
- JIT elevation, 21-day access review scheduler with auto-revoke, NHI task-scoped expiring grants.
- Tagged observability propagation and the four metric-family dashboards (some sources exist, rollups do not).
- Shadow-AI signal, ITL P99, payback model.

### 1.4 Tier comparison at a glance

| Dimension | A — Solo | B — Small team | C — Enterprise |
|---|---|---|---|
| Users | 1 | 5–50 | 200–5000 |
| Infra | Local machine | Shared server / cloud single-node (`docker-compose`) | VPC/on-prem/cloud, multi-env (`helm`/`ecs`/`terraform`) |
| Identity | Local + provider key | Local seats, optional | SSO (OIDC/SAML), SCIM, MFA, break-glass |
| Gateway keys | N/A | Sandbox + production, shared namespace | Sandbox + production, dedicated namespace, 1000 req/min |
| Approval | N/A | Lead approves | Tiered intake, security review, SLAs 5/15/30 d |
| Evidence | Per-interaction receipt + passport | Team-wide evidence package | Continuous evidence, SIEM, templates, attestation |
| Paved road | Onboarding wizard | Compose template + shared registries | Golden template + self-service intake |
| Pilot | 1 workflow, baseline note | 2–3 workflows, scorecard | 2–3 workflows, scorecard, multi-env |

---

## 2. Full onboarding mechanism

### 2.1 Stage map

```
first-run → guided setup → sandbox → approval → production → first evidence
   (S0)         (S1)        (S2)       (S3)       (S4)          (S5)
```

Each stage has an owner, a UI surface, the Rust commands it calls, the artifact it emits, empty states, and error paths.

### 2.2 S0 — First-run

**UI surface:** `src/components/Onboarding.tsx` rendered by `App.tsx:135-139` once `dbPath` resolves and `onboardingDone()` is false. `BootScreen` (`components/brand/BootScreen.tsx`) wraps startup. DB health is proven via `db_vitals` before the shell opens (`App.tsx:118-128`). Secrets hydrate via `get_app_secrets` with legacy migration (`App.tsx:55-100`).

**Calls:** `get_db_path`, `db_vitals`, `get_app_secrets`, `detect_hardware` (`Onboarding.tsx:110-117`), `get_license_info` / `get_feature_flags`.

**Artifact:** `openllm-onboarding-v1 = 'done'` in `localStorage`; a hydrated secret vault; a proven DB path.

**Empty states:** first launch shows the welcome screen; no hardware info yet → loading state while `detect_hardware` resolves; no provider key → "connect a provider or use local models."

**Error paths:**
- DB open/write failure → stay on boot screen with `dbPathError`, no phantom database (`App.tsx:108-127`).
- Secret hydration failure → `secretsError` + retry counter (`App.tsx:90-100`).
- `Escape` marks onboarding done and dismisses (`Onboarding.tsx:134-143`) — acceptable for Solo, but Tier C should make Escape = "save and exit, resume later" rather than "done" (GAP).

**Persona view:** all personas see the same first-run shell; Tier C replaces the 3-step wizard with an org-branded welcome that links to intake (GAP).

### 2.3 S1 — Guided setup (baseline BEFORE build)

**UI surface:** `Onboarding.tsx` step 1 (provider key or local path), `ModelWizard.tsx`, `BusinessSetupWizard.tsx` (`components/Enterprise/`), `StarterKitsPanel.tsx`, `ReadinessReport.tsx`.

**Calls:** `checkProviderKey` (frontend fetch with `valid`/`invalid`/`unreachable` distinction), `set_app_secret`, `get_model_recommendations`, `get_recommended_binary`, `download_binary`, `pull_model`, `starter_kit_list` / `starter_kit_details` / `starter_kit_apply`, `set_routing_policy`.

**Artifact:** **Pilot charter + baseline** (GAP): chosen vertical starter kit, 2–3 target workflows, named owner, pre-state metrics (manual evidence hours, TTFT, exception rate). This must be captured *before* any key is issued — research says retrofitting governance costs 3–5× more.

**Empty states:** no starter kit selected → show the 4 kits returned by `starter_kit_list` (do not hardcode the list in the UI); no hardware fit → explain `fitRungs` / `memoryBudget` from `lib/machineFit.ts`.

**Error paths:** invalid key prefix → inline error naming expected prefix (`Onboarding.tsx:151-154`); key `unreachable` → "couldn't reach provider, saved as unverified" rather than marking invalid; model download failure → `DownloadQueue.tsx` retry.

**Persona view:** Developer sees model + key setup; Platform engineer sees infra template choice; Business user sees starter kit only.

### 2.4 S2 — Sandbox key

**UI surface:** `ConnectPanel.tsx` / gateway key section in `TeamAdminPage.tsx`; a new "Request sandbox key" control (GAP) with form fields for app name, scopes, owner.

**Calls:** `gateway_create_client_key(name, scopes, token_budget, rate_limit_per_min, claimed_email)` — verified signature at `rbac.rs:811-818`. For sandbox, pass a **low** `rate_limit_per_min` and a small `token_budget`; scopes default to `["inference:chat","models:read"]` (`rbac.rs:827-829`). Key is generated as `ollm_live_<uuid><uuid>` and only its hash is stored (`rbac.rs:831-849`).

**Artifact:** sandbox credential (shown once), plus a **Sandbox Grant Record** (GAP) capturing owner, scopes, budget, rate limit, created_at, and intended workflows.

**Research-required semantics (GAP):** shared namespace, 7-day retention. Today `gateway_client_keys` has no namespace or expiry column (`gateway.rs:45-56`); `gateway_revoke_client_key` is the only end-of-life path. Add `namespace`, `expires_at`, `environment` to the schema and enforce them in `authenticate` (`gateway.rs:180-215`).

**Empty states:** "No sandbox keys yet — create one to start integrating."

**Error paths:** non-empty/invalid name → `Err("Client key name must not be empty")` already exists (`rbac.rs:824-826`); permission denied for non-owner/admin → `require_permission` error (`rbac.rs:821`); rate-limit exceeded → gateway 429 via `RateLimiter` (`gateway.rs:285`, tests at `866-875`).

**Persona view:** Developer sees only their own keys; Admin/Owner sees all; Viewer sees none (no `gateway:key_manage`, `rbac.rs:169-177`).

### 2.5 S3 — Approval (intake → production)

**UI surface:** a new **Intake Queue** in `TeamAdminPage.tsx` (GAP). For Tier C this is the platform team's self-service front door.

**Research-required state machine (GAP):** `intake → triage → risk tier → impact assessment → decision`, with SLAs:

| Stage | Owner | SLA (business days) — Tier 1 / 2 / 3 | Named artifact emitted |
|---|---|---|---|
| Intake | Requester | — (10–15 min form) | `Intake Request` (workflows, data classes, owner) |
| Triage | Platform team | 5 / 15 / 30 (clock starts) | `Triage Ticket` (completeness, duplicates) |
| Risk tier | Security / GRC | within triage SLA | `Risk Tier Assessment` (Tier 1/2/3 + rationale) |
| Impact assessment | Security + IT admin | within triage SLA | `Impact Assessment` (egress, classification, SBOM delta) |
| Decision | Owner/Admin | within triage SLA | `Decision Record` (approve / reject / conditions) |

Tier 1 = low risk (local-only, non-sensitive) → 5 days; Tier 2 = internal data, approved providers → 15 days; Tier 3 = regulated/sensitive or new provider → 30 days. Tier assignment should consider existing `classification::classify_text` and `get_routing_policy` output and the provider `data_class` used by `provider_register_openai_compatible` / `provider_register_aws`.

**Existing calls used by reviewers:** `query_audit_events`, `egress_snapshot`, `get_routing_policy`, `provider_health`, `get_team_enforcement`, `get_sso_config`, `get_team_billing_stats`.

**Empty states:** "No pending requests"; "No risk tier assigned — complete the Risk Tier Assessment."

**Error paths:** SLA breach → overdue badge + escalation (GAP); missing artifact → block next stage; attempted self-approval by requester → deny via `require_permission` (requester is typically `Member`, who lacks `policy:write` / `gateway:key_manage`).

**Pilot discipline gate:** the Decision Record must confirm baseline captured, scorecard weights (business value 20%, data readiness 15%, risk 15%, time-to-value 10%) filled, and a 4–6 week time-box with a named owner. Without it, no production key.

### 2.6 S4 → S5 — Production key and first evidence

**UI surface:** `ReceiptsPanel.tsx`, `CompliancePassportPanel.tsx`, `EvidenceTemplatesPanel.tsx`, `HealthDashboard.tsx` (all wired in `SettingsPage.tsx:406-413` and `TeamAdminPage.tsx:200-201`).

**Calls:**
- `gateway_create_client_key` with production params: dedicated `namespace` (GAP), `rate_limit_per_min = 1000`, longer retention, scopes restricted per approval (GAP).
- First inference through the gateway → signed receipt via `evidence::export_signed_receipts` / `notary::notary_sign_file`.
- `evidence::generate_compliance_passport`, `generate_compliance_passport_pdf`, `generate_sbom`, `export_trace_evidence`, `verify_audit_chain`, `verify_passport_json`.
- Optional: `it_admin::send_evidence_to_siem`, `evidence_template_render`, `generate_soc2_evidence_package`.

**Artifact:** the **Evidence Pack** — passport JSON + PDF, SBOM, TRACE export, signed receipts, decision record, baseline, scorecard. This is the terminal state of onboarding.

**Empty states:** "No receipts yet — send your first tagged request"; "Passport not generated — needs ≥1 receipt"; "No SBOM — run `generate_sbom`."

**Error paths:** broken audit chain → `verify_audit_chain` surfaces a verification error and blocks evidence export; notary gate (`notary_verify_before_load`) blocks loading an unsigned model; egress denial (`check_egress_allowed`) produces a structured receipt with the denial reason.

**Tagged observability:** each sandbox/production request should carry a tag (e.g. `X-OpenLLM-Workflow`, owner, environment) that is recorded on the receipt and aggregated by the metrics layer. Implementation point: gateway `ChatCompletionRequest` / `GatewayRequest` (`gateway.rs:67-87`) + `GatewayEvent` (`gateway.rs:89`) + evidence generation. **GAP** — tags are not currently propagated.

### 2.7 Persona-specific views

| Persona | Primary surface | Sees / can do | RBAC basis (existing) |
|---|---|---|---|
| **CISO** | Settings → Health + Passport (read-only) | Posture, evidence coverage, MTTRv, inventory completeness | `Viewer`: `audit:read`, `fleet:task_read` (`rbac.rs:177`) |
| **Compliance / GRC** | Passport, Receipts, Evidence templates | Export JSON/PDF passport, SBOM, TRACE, SOC 2 pack, custom templates | `compliance:export` (Owner/Admin/GRC-role) |
| **IT admin** | TeamEnterpriseTab, `it_admin` commands | Deployment config, MFA/SSO, proxy, auto-update, break-glass, GPO template, SIEM | `Admin` (full matrix) |
| **Platform engineer** | `deploy/` templates + Intake queue | Deploy golden template, triage, assign risk tier, publish registries | `policy:write`, `fleet:task_create` |
| **Developer** | ConnectPanel + own keys | Request sandbox key, integrate, view own receipts | `Member` (no `gateway:key_manage` — requests, does not issue) |
| **Business user** | Chat + starter kit workspace | Use approved workflows only | `Member`/`Viewer`, classification-routed |
| **Agents / NHIs** | Fleet tasks + gateway keys | Task-scoped, expiring grants with a named owner | **GAP** — no expiry/owner field on keys; `fleet_*` tasks exist |

Additional research requirements (all **GAP**): SCIM-group → role mapping is configured via `ScimPanel` but group-to-role automation should be verified; JIT elevation for privileged actions; 21-day access reviews with auto-revoke (`revoke_seat` exists as the enforcement primitive); MTTRv <30 min instrumentation.

---

## 3. Validation

Test infrastructure in this repo: Rust unit tests inside modules (e.g. `gateway.rs:866-875`, `rbac.rs`, `license_manager.rs`), Vitest for frontend/component tests (`vitest.config.ts`, `enterpriseUtils.test.ts`, `NoLicenseTaxCalculator.test.ts`, `ErrorBoundary.test.tsx`), WebdriverIO E2E (`e2e/*.spec.ts`, `wdio.conf.ts`) using a mocked `window.__TAURI_INTERNALS__` (`e2e/enterprise.spec.ts:1-13`), with error-injection via `__E2E_INVOKE_OVERRIDES__` (`enterprise.spec.ts:57-65`), plus a Playwright MCP harness (`.playwright-mcp/`) and QA worktrees. Each tier's test plan uses these existing mechanisms.

### 3.1 Tier A — Solo validation

**Acceptance criteria**
1. Fresh install reaches a working chat in ≤10 min with no paid license.
2. First chat produces a signed receipt verifiable by `verify_audit_chain`.
3. Passport JSON + PDF export with SBOM + TRACE; PDF verifies via `verify_passport_pdf_command`.
4. All ADOPT panels render their empty states without console errors.
5. No network call leaves the machine in "local-only" mode (verify with egress snapshot / OS network monitor).

**Test plan**
- **Unit (Rust):** `evidence` receipt signing/verification, `notary` sign/verify, `generate_sbom` determinism.
- **Unit (Vitest):** `Onboarding` step transitions, provider-key prefix/valid/invalid/unreachable handling (`Onboarding.tsx:51-78`), `machineFit` helpers.
- **E2E (Wdio):** extend `e2e/onboarding.spec.ts` for "no provider key → local path → receipt created"; extend `e2e/enterprise.spec.ts` to assert Receipts/Passport panels non-empty after a mocked `send_chat_message`.
- **Manual:** clean-machine install; disconnect network; complete local-only flow; export passport; open PDF in a viewer.

**Risks & mitigations**
| Risk | Mitigation |
|---|---|
| Unsigned build blocks install (Gatekeeper/SmartScreen) | Verify code-signing status from `archive/PRODUCTION_HARDENING_ROADMAP.md` Phase 0; treat as launch blocker if unresolved. |
| First-run wizard misroutes provider key as invalid on offline machine | Already handled: `unreachable` ≠ `invalid`; add copy + test. |
| Empty ADOPT panels read as "broken" | Explicit empty-state copy; E2E console-error assertion. |

### 3.2 Tier B — Small team validation

**Acceptance criteria**
1. `docker compose -f deploy/docker-compose.yml` starts with `/healthz` green; gateway refuses to start without `OPENLLM_GATEWAY_TOKEN` ≥16 chars (`deploy/README.md:30-32`).
2. 5–50 seats provisioned; role matrix behaves: Viewer cannot manage seats/keys, Member can read audits + create fleet tasks, Admin/Owner full (`rbac.rs:169-177`).
3. Sandbox key enforces rate limit and token budget; production key created after a recorded decision; `gateway_usage` reports consumption.
4. Team exports one SOC 2 evidence package + one passport; `query_audit_events` / `export_audit_events` return team-wide data.
5. Settings enforcement (`get_enforced_restrictions`, `check_feature_allowed`) applies to members.

**Test plan**
- **Unit (Rust):** RBAC `permission_matrix`, `require_permission`, `resolve_actor` across Owner/Admin/Member/Viewer; gateway `RateLimiter` window + idle eviction (`gateway.rs:866-875`); `gateway_create_client_key` scope defaults and hash-only storage.
- **Unit (Vitest):** `enterpriseUtils.test.ts` and new tests for sandbox-key form validation; `TeamAdminPage` role gating.
- **E2E (Wdio):** new `e2e/onboarding-team.spec.ts`: mocked seats → invite → role assignment → sandbox key creation → rate-limit rejection injected via `setInvokeFailure` → promotion → first receipt. Reuse `enterprise.spec.ts` helpers.
- **Manual:** run compose stack; invite a second human; confirm Viewer cannot issue keys; exhaust a sandbox token budget; confirm 429; export evidence.

**Risks & mitigations**
| Risk | Mitigation |
|---|---|
| Sandbox/production namespace + retention absent | Add schema columns + enforce in `authenticate` (blocker for true sandbox semantics). Until then, emulate with low budget/rate limit and document limitation. |
| Self-approval of production key | Enforce `require_permission` with requester identity; requester role `Member` lacks key-manage. |
| Shared server becomes a single point of failure | Document backup/restore (`backup_database`, `restore_database`) and use persistent volume at `/data`. |

### 3.3 Tier C — Enterprise validation

**Acceptance criteria**
1. Golden template (Helm **and** ECS **and** Terraform) deploys into a VPC with no public IP, internal LB only, signed gateway token injected from Secret/SSM, signer public key pinned (`deploy/README.md`).
2. SSO enforced: `check_sso_enforcement` true, `sso_startup_warning` clear, SCIM enabled and group→role mapping verified; OIDC (PKCE+JWKS) and signed SAML claim-scope validation both exercised.
3. Intake SLAs met for a sample of 10 requests across Tier 1/2/3; all five named artifacts present per request.
4. Policy baseline enforced: egress denials recorded, classification routing respected, data residency report generated, air-gap mode tested if licensed.
5. Evidence: SOC 2 / GDPR / HIPAA / residency reports export; SIEM receives an evidence package; inventory completeness and evidence coverage reported.
6. Ops targets (research targets): GPU util ≥50%, cache hit 50–80%, TTFT P99 300/400 ms, exception rate <5%; MTTRv <30 min demonstrated in a revoke game day.
7. Cluster TLS rotation (`rotate_cluster_tls`) and break-glass tested.

**Test plan**
- **Unit (Rust):** `sso` SAML claim-scope validation (reject wrong scope), OIDC JWKS verification, `rbac::governance_configured` / `governed_install` / `ensure_sso_enforced_session`, SCIM payload handling, egress `check_url_allowed`, classification routing matrix.
- **Unit (Vitest):** `enterpriseUtils.test.ts`; new intake-queue reducer/SLA calculator tests; persona view gating tests.
- **E2E (Wdio):** extend `e2e/enterprise.spec.ts` with intake flow (all five stages), SCIM panel, SSO config, evidence template render, SIEM send — all via mocked commands; assert console-error-free across all 12 ADOPT panels.
- **Manual / game day:** deploy each template; rotate TLS; force an SLA breach; revoke a compromised key and measure time-to-revoke; verify SIEM receipt; test break-glass; multi-env promotion.
- **Load / performance:** reuse `docs/PERF_TEST_PLAN.md`; 500 concurrent per `archive/PRODUCTION_HARDENING_ROADMAP.md` scale target; measure TTFT/ITL P99 under load.

**Risks & mitigations**
| Risk | Mitigation |
|---|---|
| Cloud-provider credential leakage in logs | Already: credentials resolved in documented order and "never logged" (`deploy/README.md:60-69`); add a test asserting no secret in log output. |
| Multi-site trust drift | Pin `trusted_signer_pubkey` org-wide (`deploy/README.md:93-95`); verify `cloud_registry_verify` offline. |
| Intake process becomes bureaucracy | Enforce SLAs with escalation; only Tier 3 requires full impact assessment; Tier 1 is a fast lane. |
| Foundation gaps block full validation | Treat namespace/retention, JIT, access reviews, tagged observability as Phase 0/1 blockers in §4. |

---

## 4. Prioritized implementation backlog

Effort is in **engineer-weeks** (1 engineer, including tests) with rough size: S = 1–2, M = 3–5, L = 6–10. Estimates assume the existing modules are reused, not rewritten. Order is priority; later phases depend on earlier ones.

### Phase 0 — Foundations for a real sandbox (blocking Tiers B/C)

| # | Item | Why | Files (new/existing) | Effort |
|---|---|---|---|---|
| P0-1 | Add `namespace`, `environment`, `expires_at` to `gateway_client_keys`; enforce in `authenticate`; backend helpers to issue sandbox (shared ns, 7-day) vs production (dedicated ns, 1000 req/min, 90-day) | Enables the entire 4-step onboarding; research-critical | `src-tauri/src/gateway.rs` (schema ~45-56, `authenticate` ~180-215), `rbac.rs:811-931`, `feature_migrations.rs:167` | M |
| P0-2 | Tagged observability: propagate workflow/owner/environment tag from `GatewayRequest` → `GatewayEvent` → receipt → metrics | Makes "integrate/test" measurable and evidence attributable | `gateway.rs:67-89`, `evidence.rs`, `notary.rs` | M |
| P0-3 | Baseline + pilot charter capture in guided setup (2–3 workflows, weighted scorecard, named owner, pre-state metrics) | Retrofit costs 3–5×; makes ROI provable | `src/components/Onboarding.tsx`, `BusinessSetupWizard.tsx`, `ReadinessReport.tsx`, new `pilot_state` store slice | M |
| P0-4 | Instrument MTTRv / revoke timing + JIT elevation hooks | Governance metrics + persona requirements | `rbac.rs` (`require_permission`), `commands.rs` revoke/seat commands, `telemetry.rs` | S |

### Phase 1 — Tier A hardening & universal onboarding polish

| # | Item | Why | Files | Effort |
|---|---|---|---|---|
| P1-1 | "Just me" branch in `BusinessSetupWizard`; informative empty states across 12 ADOPT panels | Solo golden path | `BusinessSetupWizard.tsx`, `ReceiptsPanel.tsx`, `CompliancePassportPanel.tsx`, `HealthDashboard.tsx` | S |
| P1-2 | Make Escape = "save & exit" for org installs; resume flag | Enterprise first-run expectation | `Onboarding.tsx:134-143`, `licenseState` | S |
| P1-3 | Evidence Pack export as a single named artifact (passport JSON+PDF, SBOM, TRACE, receipts, decision, baseline, scorecard) | Terminal onboarding artifact | `evidence.rs`, `CompliancePassportPanel.tsx`, new UI action | M |
| P1-4 | Extend `e2e/onboarding.spec.ts` + `enterprise.spec.ts` for first-evidence flow | Regression safety for the new journey | `e2e/` | S |

### Phase 2 — Tier B onboarding & intake basics

| # | Item | Why | Files | Effort |
|---|---|---|---|---|
| P2-1 | "Request sandbox key" UI + key lifecycle (list/usage/revoke) in Team admin | Small-team self-service | `TeamAdminPage.tsx`, `ConnectPanel.tsx`, `enterpriseIpc.ts` | M |
| P2-2 | Intake queue (intake → triage → risk tier → impact → decision) with named artifacts and 5/15/30-day SLA clocks | Research process requirement | New `src/components/Enterprise/IntakeQueue.tsx`, `TeamAdminPage.tsx`, new Rust workflow module + commands registered in `lib.rs` | L |
| P2-3 | Persona view gating in Settings/Team admin (CISO/GRC/IT/Platform/Dev/Business) | Persona-specific UX | `SettingsPage.tsx`, `TeamAdminPage.tsx`, `rbac.rs` | M |
| P2-4 | 21-day access review scheduler + auto-revoke using `revoke_seat` | Research persona requirement | `rbac.rs`, `commands.rs`, scheduler in `lib.rs` | M |
| P2-5 | E2E `onboarding-team.spec.ts` | Validation | `e2e/` | S |

### Phase 3 — Tier C enterprise completeness

| # | Item | Why | Files | Effort |
|---|---|---|---|---|
| P3-1 | JIT elevation for privileged actions + NHI task-scoped expiring grants with named owner | Persona/NHI requirement | `rbac.rs`, `fleet_tasks.rs`, `gateway.rs` | L |
| P3-2 | Four metric-family dashboards (adoption, governance, cost/ROI, operations) using existing commands; mark true GAPs (shadow AI, ITL P99, payback) as "not yet instrumented" rather than faking data | Research metrics | New `src/components/Enterprise/MetricsDashboard.tsx`, `telemetry.rs`, `enterpriseIpc.ts` | L |
| P3-3 | Golden-template CI/CD validation: a job that applies `deploy/helm`, `deploy/ecs`, `deploy/terraform` in a sandbox account and checks `/healthz` + policy baseline | Paved road guarantee | `.github/workflows/`, `deploy/` | M |
| P3-4 | Access-review + SSO/SCIM conformance game-day runbook | Enterprise operations | `docs/OPS_RUNBOOK.md` | S |
| P3-5 | SLA breach escalation + decision-record signing (notary) | Auditability of intake | Intake module, `notary.rs` | M |

### Phase 4 — Optimisation (post-foundation)

| # | Item | Why | Files | Effort |
|---|---|---|---|---|
| P4-1 | Scorecard → Readiness & ROI automation (payback 13–24 mo model, cost per successful outcome) | Cost/ROI metrics | `NoLicenseTaxCalculator.tsx`, `ReadinessReport.tsx` | M |
| P4-2 | Shadow-AI signal via egress/DNS telemetry (clearly opt-in, privacy-preserving) | Adoption metric with no current source | `egress.rs`, `telemetry.rs` | L |
| P4-3 | ITL P99 and eval-threshold CI gates | Operations metrics | `runtime_bench`, `evals/`, `.github/workflows/` | M |
| P4-4 | Cache-hit exposure from `prefix_cache` + GPU-util dashboard from `gpu_pool_stats` / `get_cluster_metrics` | Cost/ROI metrics | `prefix_cache.rs`, `GpuPoolPanel.tsx`, `HealthDashboard.tsx` | S |

### 4.1 Dependencies & sequencing

```
P0-1 ──> P2-1, P2-2, P3-1
P0-2 ──> P3-2, P1-3
P0-3 ──> P1-3, P2-2
P0-4 ──> P3-2
P1-3 ──> P2-5, P3-2
P2-2 ──> P3-5
```

Phase 0 is the critical path: without namespace/retention on gateway keys and tagged observability, the sandbox→production distinction and the metrics layer cannot be honest. Everything else can proceed in parallel across tiers once Phase 0 lands.

### 4.2 Suggested definition-of-done for the programme

- All three tiers have a documented, tested happy path ending in **first evidence**.
- Every onboarding stage emits its named artifact; no stage can be skipped without an explicit, recorded waiver.
- The four metric families are reported from real sources; unsupported metrics are labelled GAP, never fabricated.
- Full unit + Vitest + Wdio suites green, plus manual game days for revoke, break-glass, and template deployment.
- No feature fork between tiers — one Rust library, one component set, differences only in defaults and gating.

---

## Appendix A — Verified code inventory (for reviewers)

- **Rust commands registered** in `src-tauri/src/lib.rs:1265-1631` (~250 commands), organized into: local runtime, coding/agent, cluster, SSO, IT admin, evidence/notary/egress, gateway/RBAC, fleet, providers/cloud registry, classification, GPU pool, starter kits.
- **License tiers** (`src-tauri/src/license_manager.rs:22-69`): Free, Pro, Team, Enterprise with `Feature` sets; Enterprise adds Sso, AirGap, ProxySupport, AutoUpdateControl, CustomReportTemplates, ClusterMode. `require_feature` always enforces the signed tier.
- **RBAC** (`src-tauri/src/rbac.rs`): roles Owner/Admin/Member/Viewer; 8 permissions; `permission_matrix`, `resolve_actor`, `require_permission`, `governance_configured`, `governed_install`, `ensure_sso_enforced_session`.
- **Gateway** (`src-tauri/src/gateway.rs`): `gateway_client_keys` table (scopes, token_budget, rate_limit_per_min, revoked_at), `RateLimiter`, OpenAI-compatible request types, auth errors.
- **ADOPT panels** (`src/components/Enterprise/`, wired in `SettingsPage.tsx:73-88`): Health, Receipts, Passport, Business setup, Readiness & ROI, Fleet, GPU pool, No-license tax, Starter kits, Connect, Classification, Evidence templates.
- **Deployment** (`deploy/`): Dockerfile, docker-compose.yml, headless axum binary, helm/, ecs/, terraform/, README with env-var and trust-root guidance.
- **Tests**: `e2e/*.spec.ts` (Wdio + mocked Tauri IPC), Vitest unit tests, Rust module unit tests, `docs/PERF_TEST_PLAN.md`, multiple audit/QA docs.

## Appendix B — Research inputs used (2026)

Golden path / paved road and Gartner platform-team figure; 4-step onboarding with sandbox/production key parameters; tiered intake SLAs 5/15/30 business days with named artifacts; pilot discipline (2–3 workflows, weighted scorecard 20/15/15/10, baseline-before-build, 4–6 week time-box, 3–5× retrofitting cost); persona set (CISO, GRC, IT admin, Platform engineer, Developer, Business user, Agents/NHIs) with SCIM groups, JIT elevation, 21-day access reviews/auto-revoke, MTTRv <30 min; four metric families with the numeric targets listed in §0.2. These are planning inputs and targets, not claims about current product behaviour. Where the codebase has no source for a metric or capability, this document marks it **GAP** rather than assuming it exists.

