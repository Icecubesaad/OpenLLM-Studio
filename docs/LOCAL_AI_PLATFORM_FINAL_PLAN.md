# OpenLLM Studio — Local AI Platform & Monetization Plan

_Drafted 2026-11-22 from a six-agent codebase audit + Tavily market research._

## Thesis

OpenLLM Studio should be positioned as **the local AI control plane for regulated companies**: not a
chatbot, not a model host, but the evidence layer that makes on-prem AI defensible.

Market support: Gartner predicts >20% of enterprises run AI workloads locally by 2028 (from <2%),
and that 60% of regulated enterprises migrate AI workloads to local infrastructure by 2028 after
learning that a provider's HQ location — not data storage location — determines government access.
IDC predicts 75% of enterprise AI workloads on hybrid fit-for-purpose infrastructure by 2028.

**Compliance reframe:** there is no HIPAA certification for LLMs. Compliance attaches to the
_deployment_, not the model. The product promise is therefore **"we make compliance provable"**,
not "we are compliant."

---

## 1. What already exists (monetizable substrate)

| Capability | Where | State |
|---|---|---|
| License tiers + signed keys + seats | `src-tauri/src/license_manager.rs` (`LicenseTier`, `Feature`, `LicenseManager`) | Built, **gating off by default**, no signing key configured in CI |
| Feature gates in Rust | `coding_commands.rs:997,1109,2200`, `commands.rs:1383,3098,3139`, `mcp/commands.rs:43`, `sso.rs`, `cluster_commands.rs:142` | Live calls behind `gating_enabled()` flag |
| Upgrade/paywall UI | `src/components/PlanGate.tsx`, `UpgradeModal.tsx`, `WhopPaywall.tsx`, `LicenseActivation.tsx` | Built |
| Audit log | `src-tauri/src/audit_logger.rs` (`AuditEvent`, `audit_events` table, JSON/CSV export) | Built; weak integrity, ungated reads, off for Free/Pro |
| Compliance reports | `src-tauri/src/compliance_reports.rs`, `src-tauri/src/it_admin.rs` (GDPR, HIPAA, residency, SOC2 evidence) | Built; JSON only, some ungated |
| Team host (axum) | `src-tauri/src/team_host.rs` | Metadata/policy routes + shared Bearer token; **no inference route** |
| Local inference | `src-tauri/src/local_runtime.rs` (llama.cpp `llama-server`, 127.0.0.1:12434, SSE, tool calls, multi-GPU/RPC cluster, prefix cache) | Built; one model at a time |
| Hardware detection + model wizard | `hardware.rs`, `models.rs`, `model_recommender.rs`, `ModelWizard.tsx` | Built |
| HF model library + runtime downloader | `huggingface.rs`, `llama_binaries.rs`, `model_store.rs` | Built; **no signature/checksum verification** |
| Agent loop, approvals, diffs, rewind | `agentRunner.ts`, `toolExecutor.ts`, `approval.ts`, `checkpoint.ts`, `rewindStore.ts` | Built; approval decisions not audited |
| Subagents / skills / MCP | `subagents.ts`, `skills.ts`, `mcp/` (23 marketplace entries, Smithery, one-shot 60s capability tokens) | Built |
| OS sandbox | `src-tauri/src/sandbox.rs` (Landlock/seccomp/bwrap, Seatbelt) | Built; Windows returns Err, opt-in |
| Secret vault | `secret_vault.rs` (AES-256-GCM), `secure_key_storage.rs` (OS keychain) | Built; vault key file sits next to ciphertext |
| Air-gap config | `set_air_gap_mode`, `check_url_allowed`, `is_air_gapped_launch` | **Config only — never enforced** |
| Usage metering | `usage_tracker.rs` (`UsageStats`, `team_billing_stats`) | Local only, no submission/rollups |
| Fleet background agents | Only a plan in `.hermes/plans/...` | **Dead code — no table, no commands, no UI** |
| Model router | `src/lib/coding/modelRouter.ts` | Exists, **not wired to agent loop** |
| Website + pricing | `site/` (4 pages), `site/src/content/plans.ts` | Placeholder Whop URLs, no lead capture, conflicting prices |

---

## 2. P0 — Turn on the money switch (do this before any new feature)

| # | Work | Why |
|---|---|---|
| P0-1 | Configure `OPENLLM_LICENSE_PUBKEY` in release CI and add an offline Ed25519 key-issuance tool (generate keypair, sign license claims, print `PRO-/TEAM-/ENT-` keys). | Without this, every paid key is rejected by release builds. Nothing can be sold. |
| P0-2 | Flip gating on for paid builds (`enterprise_config.gating_enabled` default true in paid distribution; remove `ENFORCEMENT_LIVE=false` banner). Keep Free tier limits (3 sessions/mo, 2 MCP servers) unchanged. | Currently every feature is free in shipped form. |
| P0-3 | Real checkout + license backend: replace placeholder Whop URLs, add signed webhook verification, idempotency, and a license-issuance endpoint (Whop or Stripe). | `handle_whop_webhook` is a directly invokable Tauri command that activates licenses from arbitrary JSON — trivially bypassable. |
| P0-4 | Add `POST /v1/chat/completions` and `/v1/models` to `team_host.rs`, proxying into `RuntimeManager::stream_chat_completion()`. Replace the single shared UUID with per-client hashed API keys. | Frontend already calls this route in team mode and gets 404. This is the product. |
| P0-5 | Server-side gate + RBAC the B2B commands: `query_audit_events`, seat management, enforcement, `generate_soc2_evidence_package`, residency reports, IT admin. Bind admin identity to something other than the local profile email. | Today a client-side tier string is the only "authorization." |
| P0-6 | Pick one canonical price list and one website (`site/`); delete/ignore `website/`, `website/marketing/`, `zcode/` pricing sources. Add `/enterprise` + lead capture + real CTAs. | Five conflicting price lists exist ($0/$15/$19/$20/$25/$30, null). |

---

## 3. Finalized feature catalog (all ideas, fitted to the app)

### Tier A — "Private by Proof" (Pro, self-serve)

**A1. HIPAA Mode / Compliance Passport**
- Substrate: `compliance_reports.rs`, `audit_logger.rs`, `TeamCompliance.tsx`.
- Gap: JSON-only, self-reported, no PDF, no controls snapshot, no signing.
- Build: one toggle → signed evidence bundle (PDF + JSON): asset inventory, network map, encryption posture, MFA, approved-model list, data-classification labels, risk-analysis template, BAA checklist, audit-chain root hash, SBOM hash.
- Hook: gated by `Feature::ComplianceExport` (already Pro+). Marketing line: *"We don't claim HIPAA compliance. We make it provable."*

**A2. Tamper-evident Action Receipt ledger**
- Substrate: `AuditEvent`, `toolExecutor.executeToolWithLimits` (single choke point for all tools), approval replay in `agentRunner.ts`.
- Gap: unkeyed per-row SHA-256, no chain, no signature, no session/user IDs (all `None`), approval decisions never recorded, logging off on Free/Pro.
- Build: hash-chained receipts (`prev_hash` + Ed25519 signature with key in OS keychain), correlation ID linking prompt → plan step → tool → approval → result, redacted argument hashes, file pre/post hashes, append-only triggers, `verify_audit_chain` command, security events on all tiers.
- Hook: "Regulator-grade agent receipts" — Pro+, included in Enterprise.

**A3. Egress Kill Switch (real offline mode)**
- Substrate: `is_air_gapped_launch`, `check_url_allowed`, `DataResidencyConfig`, `sandbox.rs::ChildNetworkPolicy`.
- Gap: `check_url_allowed` has zero callers; air-gap state never read; `web_fetch` is unrestricted SSRF; updater/telemetry ignore policy.
- Build: central `EgressGuard` in Tauri managed state wired into every egress point (web_fetch/search, HF, R2 runtime downloads, cloud providers, Supabase version check, D1, crash sink, updater, MCP HTTP/SSE transports, OIDC, team host, mDNS/TCP cluster, git network). Parsed-host allowlist (not substring). Title-bar indicator. Tests asserting zero outbound connections.
- Hook: Enterprise feature (`Feature::AirGap`), but a limited "No telemetry / No cloud" toggle can be Pro.

**A4. Model & Runtime Notary (supply-chain trust)**
- Substrate: `ed25519-dalek`, `sha2`, GGUF magic validation, signed updater pubkey, `runtime-binaries/manifest.json`.
- Gap: R2 zips and HF GGUFs unverified; b9551/b10066 skew; no SBOM.
- Build: signed artifact manifest with per-artifact SHA-256 + Ed25519 signature; streaming hash verification before unzip/model load; trust badge and quarantine on failure; CycloneDX SBOM in CI; extend `LocalModelManifest` with sha256/revision/license/signature.
- Hook: Pro trust badges; Enterprise enforced allowlist ("only signed models may load").

**A5. Approved MCP Registry + per-tool RBAC**
- Substrate: `mcpMarketplace.json` (23 entries), `marketplace_id`, `secret_vault`, exact namespaced permissions, one-shot capability tokens, `team_seats` roles.
- Gap: Smithery/unpinned `npx -y` installs; RBAC only admin/member/viewer with no backend enforcement; admin spoofable via local email.
- Build: signed curated registry with publisher/package hash/version pin/scopes/network endpoints/review status; enforce at install and start; role-aware effective-policy resolver in Rust (`permissions.rs`, `policy.rs`, `mcp_call_tool_inner`); admin-only config mutation; audit receipts for registry decisions.
- Hook: Team+ ("your company's approved AI tools, not the public internet").

### Tier B — "Private AI Gateway" (Team)

**B1. Local OpenAI-compatible gateway with auth + metering**
- Substrate: `team_host.rs` axum server, `RuntimeManager::stream_chat_completion`, `usage_tracker.rs`, `SharedInferenceEndpoint`.
- Gap: no `/v1/chat/completions`, permissive CORS, one shared bearer token.
- Build: chat + embeddings routes with SSE streaming, per-client hashed API keys/scopes, per-key rate limits and token budgets, queue, usage rows, health endpoint, bind loopback by default, restrict CORS.
- Hook: Team per-seat or per-host license — the company's private "OpenAI endpoint."

**B2. "Data Never Crosses" hybrid router**
- Substrate: `ModelRouter` (strategies, telemetry), `force_local_only`/`allowed_models`/`blocked_cloud_providers` (displayed but unenforced), `agentContextFiles`, data-residency config.
- Gap: enforcement config not applied at model-call time; router not wired to agent.
- Build: project/session classification (public/internal/confidential), policy matrix → allowed providers/models/MCP tools, enforced in both `agentRunner.ts` and Rust `coding_agent_chat`, per-request route reason recorded in receipt.
- Hook: Team+; headline feature for healthcare/finance/gov.

**B3. Small-model-first dispatcher**
- Substrate: `modelSize.ts`, `machineFit.ts`, `model_recommender.rs`, `OptimizationCalculator`, `ModelRouter`, subagents.
- Gap: no local-model routing in the agent loop; one active model with 10-min idle reload / no switching during generation.
- Build: rank installed GGUFs by size/fit; route routine subagent turns (classification/extraction/summary) to smallest capable model; escalate on failure; user policy in Settings; measure with `InferenceMetrics.tok_s`.
- Hook: Team; cost/latency story ("3× more task-specific models by 2027" — Gartner).

**B4. Fleet background agents**
- Substrate: `task`/`batch_task`/`wait_tasks` in `toolExecutor.ts`, `subagents.ts` (20/session, 3 parallel, worktree isolation), cluster/RPC workers.
- Gap: no `fleet_tasks` table, no commands, no `/fleet/tasks` route, no UI.
- Build: SQLite queue (`create/list/update_fleet_task`), team-host `/fleet/tasks`, assignment to online workers, result artifacts, retry/timeout, "Agent Monitor" page in app-shell nav.
- Hook: Team/Enterprise per-node or per-task volume.

**B5. GPU capacity pool / idle-GPU scheduler**
- Substrate: `cluster.rs`, `cluster_commands.rs`, `metrics_aggregator.rs`, `ClusterMode/*` UI, RPC worker scripts.
- Gap: no model sync verification, no mid-session failover, no chargeback.
- Build: verify model hashes on workers, schedule jobs to free VRAM, utilization dashboard, per-department chargeback using `team_billing_stats`.
- Hook: Enterprise; sells against the "79% of GPUs idle ≥half the time" problem.

**B6. Remote chat + agent path fix**
- Substrate: backend shared-endpoint routing already exists in `local_runtime.rs`.
- Gap: frontend bypasses it in team mode (`sendRemoteChatMessage` → 404); no agent path remote routing.
- Build: unify frontend/backend routing; add agent-call remote path with local-only enforcement.
- Hook: prerequisite for B1–B4; not separately sold.

### Tier C — "Air-Gap Appliance" (Enterprise)

**C1. Air-Gap Kit (offline bundle)**
- Substrate: `runtime-binaries/manifests`, `model_store`, `get_curated_baseline()`, RPC worker packaging scripts.
- Gap: no offline installer artifact; R2/HF/D1/OpenRouter calls still attempted; `bundle.resources` is empty.
- Build: signed USB/air-gapped bundle (binaries + curated GGUFs + manifests + SBOM + deployment config), offline activation, import/export with hash verification, fail-fast offline catalog.
- Hook: annual appliance license + hardware partner margin.

**C2. Hardened IT admin**
- Substrate: `it_admin.rs` (GPO ADMX, deployment config, auto-update policy), `sso.rs` (OIDC/SAML scaffold).
- Gap: SSO config not persisted, no state/PKCE/JWKS verification, SAML unverified string parsing, `enforce_sso` unused, GPO registry keys never read, updater capability permission missing.
- Build: persist SSO config, validate state/PKCE, verify OIDC id_token via JWKS, verify SAML signatures, enforce at app start, read GPO/MDM config, fix updater capability.
- Hook: Enterprise ("works with your identity provider, not around it").

**C3. Enterprise evidence extras**
- Substrate: `ComplianceSuite::generate_soc2_evidence_package`, `compliance_reports.rs`.
- Gap: unkeyed SHA-256, no signing, no SIEM webhook, no custom templates (4 hard-coded sections), not admin-gated.
- Build: signed packages with device/attestation key, audit-chain root + failed-check count, SBOM hash + build provenance, config snapshots, `verify_evidence_package`, SIEM webhook, real custom templates.
- Hook: `Feature::CustomReportTemplates` already exists — activate and sell it.

### Tier D — Cross-cutting / GTM

**D1. Local-Readiness Report (lead magnet, free)**
- Extend `HardwareInfoSection` + model wizard into a one-page report: hardware fit, TCO vs cloud, break-even utilization (~60%), regulatory fit, recommended model. Downloadable PDF from `site/`. Capture work email.

**D2. "No License Tax" calculator**
- Show NIM $4,500/GPU/yr vs bare vLLM, rent-vs-buy break-even (H100 $4.20/hr, H200 $5.70), and 4-year TCO. Feeds D1 and pricing page.

**D3. Usage metering → billing**
- Extend `usage_tracker.rs` with local rollups, periodic signed submission, overage/invoice states; wire to P0-3 backend. Fleet-wide rollups in console.

**D4. Console site**
- A self-hosted admin console (can run on-prem) showing fleet inventory, utilization, policy compliance, receipts, license/seat status. Natural home: `TeamAdminPage` tabs + `ClusterMode` panels, then a standalone page in app-shell nav.

---

## 4. Recommended packaging & pricing (validate with customers)

| Package | Price | Includes |
|---|---|---|
| Individual | Free | Local chat, 3 agent sessions/mo, 2 MCP servers |
| **Pro** | **$20/mo or $192/yr** | Unlimited sessions/MCP, cloud BYOK, semantic search, Compliance Passport, Action Receipts, Notary trust badges, No-telemetry toggle |
| **Team** | **$39/seat/mo (or $390/yr)** | All Pro + private gateway, hybrid router, small-model dispatcher, approved MCP registry, RBAC, fleet background agents, usage API |
| **Enterprise** | **from $25,000/yr** | All Team + air-gap kit, hardened SSO, IT admin/GPO, signed evidence packs, SIEM webhook, custom templates, GPU pool, support SLA |
| Add-on: Fleet Console | **$99/node/yr** | Inventory, utilization, policy push, chargeback, remote kill switch |
| Add-on: Air-Gap Appliance | **$12,000/yr + hardware** | Signed offline bundle, offline activation, quarterly update media |

These are starting points derived from existing docs (`MONETIZATION_V3.md`, `version-roadmap`) and competitor pricing; the active site currently shows no prices at all.

---

## 5. Delivery order

1. **P0 (2–4 weeks)** — signing key + issuer, gating on, billing backend, gateway route, server-side gates, canonical pricing site.
2. **A1/A2/A3/A4 (4–6 weeks)** — "Private by Proof" bundle. This is the differentiated story and can be sold immediately after P0.
3. **B1/B2/B6 (4–6 weeks)** — private gateway + data-never-crosses router. This makes the team product real.
4. **A5/B3/B4/B5** — approved registry, small-model dispatcher, fleet agents, GPU pool.
5. **C1/C2/C3** — air-gap appliance and enterprise identity/evidence.
6. **D1–D4** — readiness report, calculator, metering, console.

---

## 6. What not to claim

- Do not say "HIPAA certified" or "SOC 2 compliant" — there is no such certification for an LLM, and HHS/FTC treat such claims as misleading. Say "HIPAA-aligned evidence bundle" / "SOC 2 evidence package."
- Do not market air-gap until A3 is enforced end-to-end with tests.
- Do not market "fleet" until B4 has a real table, commands, and UI.
- Do not market tamper-proof audit until A2 has chaining + signing.

---

## 7. Research sources (Tavily, Nov 2026)

- Gartner: >20% enterprises local AI by 2028 (from <2%) — Gartner 2025 Market Guide for Hybrid AI Infrastructure.
- Gartner: 60% regulated enterprises migrate workloads local by 2028 — Express Computer, 18 Nov 2026.
- IDC: 75% enterprise AI workloads on hybrid fit-for-purpose infra by 2028 — IDC tech stack predictions PDF.
- IDC: AI infra $497B (2026) → $1.21T (2030), ~30% CAGR; Gartner: $1.56T (2026), $2.40T (2027), 59% of AI spend; Gartner: $3.5T write-off risk by 2030.
- Gartner: task-specific small models used 3× general-purpose LLMs by 2027 (Apr 2025).
- Gartner: >50% multinationals with digital-sovereign strategies by 2029 (May 2025).
- HHS/FTC: no HIPAA certification exists; compliance attaches to deployment + BAA (45 CFR 164.502(e)).
- NIST AI 600-1: genAI inventory incl. model versions, provenance, oversight owners, MCP servers/skills.
- Stack benchmarks: vLLM/SGLang dominate concurrency (3,600+ tok/s at 50 concurrent); llama.cpp wins single-user latency; Ollama has no default API auth; NIM production requires AI Enterprise at $4,500/GPU/yr.
- Barriers: 79% GPUs idle ≥half the time; 93% repatriate workloads; <half scan open-weight models; 73% of MCP servers carry vulnerabilities.
