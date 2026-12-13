# OpenLLM Studio — Market-Ready Product Plan

**A startup plan: market → positioning → ICP → product → features → improvements → GTM → roadmap.**

_Drafted 22 November 2026. Based on a six-agent audit of the current codebase and Tavily research across enterprise AI infrastructure, governance, observability, MCP security, appliances, and hyperscaler VPC offerings._

---

## 0. Executive summary

OpenLLM Studio is currently a capable local-AI desktop app (Tauri + React, embedded llama.cpp, GGUF library, chat, coding agent, subagents, MCP, skills, approvals, checkpoints, hardware detection, cluster/RPC, team admin UI, signed-license scaffolding). It is **not yet a market-ready product**: gating is off, paid keys cannot verify in release builds, checkout URLs are placeholders, the team inference route the frontend calls does not exist, the audit log is forgeable, and "air-gap mode" is config with no enforcement.

The market does not need another local LLM runtime or desktop chat app — those are commoditized and crowded. It needs a **neutral trust layer** that makes local/private AI defensible to auditors, regulators, and security teams, without forcing companies to migrate their stack.

**Positioning:** *The trust layer for private AI — from laptop, to on-prem, to any cloud.*

**Category to own:** Private AI Governance & Evidence Platform (with a local-first control plane).

**Tagline:** **"AWS makes private AI possible. OpenLLM makes it provable."**

**Beachhead:** regulated mid-market companies (200–5,000 employees) in healthcare, financial services, legal, and government/defense that already experiment with local models, hold PHI/PII/IP, and have no MLOps team. Sell to the CISO / Head of AI Governance / IT Director; champion is the platform or IT ops engineer.

**Why now:** Gartner predicts >20% of enterprises run AI locally by 2028 (from <2%) and that 60% of regulated enterprises migrate workloads local by 2028 after learning a provider's HQ location — not data location — determines government access. EU AI Act high-risk duties land Dec 2027 / Aug 2028; the HIPAA Security Rule update targets July 2027; FedRAMP 20x consolidated rules are mandatory Jan 2027. Meanwhile 93% of enterprises are repatriating AI workloads and 79% say GPUs idle at least half the time.

---

## 1. Market analysis

### 1.1 Structural forces

| Force | Evidence | Implication for OpenLLM |
|---|---|---|
| Data sovereignty | Gartner: >50% of multinationals will have digital-sovereign strategies by 2029 (<10% today); 35% of countries locked to region-specific AI platforms by 2027 | Neutral, on-prem-capable tooling wins |
| Regulated migration to local | Gartner: 60% of regulated enterprises move AI workloads to local by 2028 | "Evidence for local AI" is a growing category |
| Hybrid is the default | IDC: 75% of enterprise AI workloads on fit-for-purpose hybrid infrastructure by 2028 | Must span device, on-prem, and cloud — not pick one |
| Spend is enormous but unstable | IDC: AI infra $497B (2026) → $1.21T (2030), ~30% CAGR. Gartner: $1.56T (2026), $2.40T (2027). Gartner also warns $3.5T could be written off by 2030 | Sell durable governance, not commodity compute |
| Small models | Gartner: task-specific models used 3× more than general-purpose LLMs by 2027; SLM serving 10–30× cheaper | Small-model-first routing is a real product feature |
| Adoption blockers | UK gov: 67% of adopters / 78% of planners cite skills gaps; 65% of non-adopters lack a business case; 78% struggle integrating AI with existing systems | Time-to-value and "integrate, don't migrate" are the wedge |
| Procurement | AWS Marketplace private offers draw down EDP commitments; ~60% faster procurement claimed | Marketplace listing is a distribution advantage, not a feature to build |

### 1.2 What "no fear of HIPAA" actually means

There is no HIPAA certification for an LLM. HHS OCR does not certify products, and the FTC has said "HIPAA compliant" claims can be deceptive. Compliance attaches to the **deployment** — model + infrastructure + contracts + controls — and to the covered entity's own risk analysis (45 CFR §164.308(a)(1)(ii)(A), §164.502(e)). "HIPAA-eligible" (as AWS labels Bedrock and AgentCore since Feb 2026) is not "HIPAA-compliant." Some Bedrock models retain inputs/outputs up to 30 days for abuse detection.

**Therefore our promise is not "we are compliant." It is: "we produce verifiable evidence that your deployment meets the controls you claim."** That is a product, not a marketing claim.

---

## 2. Competitive landscape — what everyone does and does not do

| Layer | Players | What they do well | What they **don't** do |
|---|---|---|---|
| **Inference runtimes** | vLLM, SGLang, llama.cpp, Ollama | Fast serving; vLLM/SGLang high concurrency; llama.cpp edge/CPU; Ollama easiest start | No tenant isolation (vLLM API keys protect only some paths), no auth on Ollama by default, no metering, no governance, no device coverage, no signed evidence |
| **Desktop apps** | LM Studio, Jan, GPT4All, AnythingLLM | Polished local UX, GGUF/MLX, local OpenAI-compatible API, document chat, MCP | No central fleet policy, no cross-app evidence, no org-wide inventory, no signed chain; bottom-up/expense-card purchases |
| **Team gateways** | Open WebUI, LiteLLM, Portkey, TrueFoundry | SSO/RBAC/audit in UI, 100+ providers, budgets, routing, self-host/VPC/air-gapped tiers | Govern only traffic that passes through them; no model serving; no device coverage; gateway logs ≠ regulator-grade evidence; TrueFoundry itself says "no on-device approach is complete" |
| **AI governance platforms** | Holistic AI, Credo AI, Disseqt, Walled AI, Firefly | Inventory, policy, framework mapping (EU AI Act, NIST RMF, ISO 42001), risk workflows, some runtime masking | Policy/workflow evidence, not hardware-rooted runtime proof; weak public deployment/air-gap specifics; not neutral across all stacks; $30k–$500k/yr + 1.5–2× implementation |
| **MCP governance** | ToolHive/Stacklok, Docker MCP Gateway, IBM ContextForge | Isolated MCP servers, approved registries, per-tool policy, signed images/SBOM | Govern tool calls only; OTel traces are not audit-grade evidence; no device→cloud signed chain; mostly OSS-first, sales-led enterprise |
| **LLM observability** | Langfuse, Arize Phoenix, Helicone | Tracing, evals, self-hosting; fast setup | Asynchronous debugging, not governance; Langfuse doesn't proxy calls (except beta gateway); Helicone hosted in maintenance mode after Mintlify acquisition; Arize acquired by Dynatrace; not signed evidence |
| **Turnkey appliances** | HPE Private Cloud AI, Nutanix Enterprise AI, Dell AI Factory, AirgapAI | Prevalidated private AI stack, air-gap, fast deployment, support | Govern only their own stack; no neutral multivendor evidence; no public pricing; hardware/procurement heavy |
| **Cloud VPC AI** | Bedrock, SageMaker, AgentCore, VPC Lattice/PrivateLink | Excellent private networking, IAM/KMS, HIPAA-eligible, managed agents | AWS-native evidence only (CloudTrail/Artifact); not portable to on-prem or other clouds; no device layer |

### 2.1 The whitespace (verified)

The research concluded: **no mature neutral product delivers a cryptographically signed, tamper-evident evidence chain spanning endpoint device use, on-prem inference, and cloud AI in one governance fabric.**

Nearest claimants, but not the same thing:
- **EQTY Lab** — hardware-rooted attestation (NVIDIA/Intel, Hedera anchoring), Dell AI Factory integration; silicon/infra-centric, not employee-device-to-cloud fleet governance.
- **TRACE (Linux Foundation)** — emerging neutral spec for verifiable runtime evidence (RATS/EAT/SLSA/SCITT/SPIFFE/EAR); nascent, spec-oriented. **We should align with it, not compete with it.**
- **Kosmoy** — software control plane with inventory, gateway, sandboxes, EU AI Act/ISO 42001 evidence in customer Kubernetes; no hardware-signed end-to-end attestation.
- **C2PA / Sigstore / SLSA / OpenTelemetry** — useful primitives, but content provenance / software supply chain / debugging respectively, not runtime AI governance evidence.

**Conclusion: the category is unoccupied as a mature product. This is the position to take.**

### 2.2 What we must NOT build

AWS and open source already own these; building them would waste the company:

- PrivateLink/VPC endpoint management, VPC Lattice networking, IAM/KMS/Secrets Manager reimplementation.
- An AgentCore clone or generic MCP gateway (ToolHive, Docker, IBM ContextForge exist).
- Another inference engine or a better llama.cpp.
- Outposts-style hardware or a turnkey rack.
- A compliance registry that only maps controls to documents (Credo/Holistic AI own that).

Bedrock/SageMaker/Azure/Vertex adapters are **thin trait implementations** — integrations, not the product.

---

## 3. Positioning

### 3.1 Category and statements

**Category:** Private AI Governance & Evidence Platform (local-first control plane).

**One-liner:** One private control plane for your AI — on your laptop, your servers, and your cloud — with a signed receipt for every action.

**Positioning statement:**
> For regulated companies running or adopting local AI, OpenLLM Studio is the neutral trust layer that governs models, tools, and agents across devices, on-prem servers, and cloud services — and turns every action into independently verifiable evidence. Unlike gateways that only see their own traffic, governance tools that only produce policy documents, or appliances that only govern their own stack, OpenLLM integrates with what you already run and proves what happened everywhere.

**Tagline options:**
- "AWS makes private AI possible. OpenLLM makes it provable."
- "Private AI, with receipts."
- "Integrate your AI. Don't migrate it. Prove it."

### 3.2 What we are NOT

- ❌ Not a model host. ❌ Not a chatbot. ❌ Not "HIPAA certified."
- ❌ Not a rip-and-replace platform. ❌ Not AWS-specific. ❌ Not an observability tool (though we integrate with them).
- ❌ Not a hardware vendor.

### 3.3 Three differentiators

1. **Evidence** — signed, chained, independently verifiable receipts across all environments. Nobody else does device→on-prem→cloud neutrally.
2. **Integration, not migration** — sit on top of Ollama, vLLM, SGLang, llama.cpp, Bedrock, SageMaker, Outposts, and existing desktops. Adopt in an afternoon.
3. **Device-to-cloud neutrality** — one policy and one evidence trail regardless of where inference happens or which cloud you use.

---

## 4. Ideal Customer Profile (ICP)

### 4.1 Primary ICP — "The Regulated Local-AI Adopter"

| Attribute | Profile |
|---|---|
| Company | 200–5,000 employees; healthcare provider/health-tech, bank/credit union/insurer, law firm, government contractor, manufacturer |
| Data | PHI, PII, source IP, trade secrets, CUI/ITAR — data that cannot go to a consumer cloud API |
| Current state | 1–20 people already running Ollama/LM Studio/vLLM on workstations or a small server; shadow AI; no central policy; no MLOps team |
| Trigger | Audit finding, customer security questionnaire, EU AI Act/HIPAA/FedRAMP deadline, cloud bill shock, a failed pilot, or an incident |
| Budget | $30k–$150k/year available for AI governance; existing AWS EDP commitment (Marketplace-friendly) |
| Buying committee | **Champion:** platform/AI engineer or IT ops lead. **Economic buyer:** CIO/CTO or CRO. **Influencers:** CISO, compliance/legal, model-risk lead. **Blocker:** security architecture |
| Success definition | "Pass the audit with evidence, not screenshots; get local AI to 50 staff in two weeks without hiring MLOps." |

### 4.2 Secondary ICP — "The Local-AI Curious Mid-Market"

50–500 employees, high cloud AI spend, sensitive but not strictly regulated data, existing GPU hardware or willingness to buy a DGX Spark / RTX PRO / Mac Studio. They buy for **cost predictability and privacy**, and grow into governance. Motion: self-serve Pro → Team.

### 4.3 Government / defense (expansion)

Air-gapped SCIF/facility operations, CMMC/ITAR/IL4–IL6, FedRAMP 20x. High ACV, long sales cycle, requires hardened SSO, signed bundles, and evidence packs. Enter via design partners, not self-serve.

### 4.4 Anti-ICP (do not chase)

- Individual hobbyists (they can use Ollama/LM Studio free).
- AI-native hyperscalers building their own infrastructure.
- Bedrock-only shops with no local/edge/device need and no compliance evidence gap.
- Companies wanting us to replace their model serving stack.

---

## 5. Product vision and principles

**Vision:** Every company can run AI on its own terms and prove what happened — without migrating its stack or hiring a platform team.

1. **Integrate, don't migrate.** Connect to what they already run; never require a rip-and-replace.
2. **Evidence over claims.** Signed, chained, independently verifiable records; never say "compliant."
3. **Neutral by design.** Device, on-prem, any cloud; no lock-in to a hyperscaler or an appliance.
4. **Local-first, offline-capable.** Works without internet; cloud is optional augmentation, not a dependency.
5. **No license tax.** Open engines (vLLM/llama.cpp/SGLang) are free; sell governance, not inference licenses.
6. **15-minute time to value.** Detect hardware → install runtime → load model → start gateway → first API call → first receipt.
7. **Least privilege everywhere.** Per-tool, per-user, per-request authorization enforced in Rust, not just the UI.

---

## 6. Full feature plan

Organized into five pillars. Each feature lists the existing substrate, the gap, the business value, tier, and phase.

### Pillar 1 — CONNECT (device → on-prem → cloud)

| # | Feature | Existing substrate | Gap | Business value | Tier / Phase |
|---|---|---|---|---|---|
| C1 | **Private inference gateway** — `/v1/chat/completions` + `/v1/models`, SSE streaming, per-client hashed API keys, scopes, rate limits, token budgets | `team_host.rs` axum server, `RuntimeManager::stream_chat_completion`, `usage_tracker.rs` | Route missing; frontend calls it and 404s; permissive CORS; one shared UUID token | One private "OpenAI endpoint" for the whole company; existing tools work unchanged | **Team / P1** |
| C2 | **Provider abstraction** (`InferenceProvider` trait) — `LocalLlamaCpp`, `OpenAiCompatible`, `AwsBedrock`, `AwsSageMaker`, `AzureOpenAi`, `VertexAi`, `CompanyGateway` | `SharedInferenceEndpoint` already stores base_url/model/api_key/health_url; `InferenceBackend` enum | No trait; no auth modes; AWS/SigV4 absent | Neutral "works with what you have" story; cloud is an integration, not a rebuild | Enterprise add-on / P2 |
| C3 | **On-prem connection hardening** — mTLS, per-client certs via `cluster_tls.rs`, parsed-host allowlist, loopback bind, explicit receipt-logged fallback (no silent `eprintln!`) | `cluster.rs`, `cluster_tls.rs`, OS keychain | Binds `0.0.0.0`, permissive CORS, shared token, silent fallback | Safe to expose on a corporate LAN | Team / P1 |
| C4 | **VPC control-plane container** — Helm / ECS / Terraform templates to run the console + gateway inside the customer's own VPC | axum host, team client | No container/deploy artifacts | "Runs in your account, under your IAM roles; we can't read your data" | Enterprise / P2 |
| C5 | **Cloud model registry** — S3/S3-compatible signed model bundle store | `model_store.rs`, Notary work | No remote registry | Models distributed with verified hashes to all sites | Enterprise / P2 |
| C6 | **Remote chat + agent path unification** — frontend uses backend routing; agent calls remote too | Backend shared-endpoint routing exists | Frontend bypasses it; no agent remote path | Prerequisite for C1–C5 | Team / P1 |

### Pillar 2 — GOVERN (policy, identity, tools)

| # | Feature | Existing substrate | Gap | Business value | Tier / Phase |
|---|---|---|---|---|---|
| G1 | **Data classification + "Data Never Crosses" router** — label public/internal/confidential; policy matrix → allowed providers/models/tools; enforced in Rust at model-call time; route reason in receipt | `ModelRouter`, `force_local_only`, `allowed_models`, `blocked_cloud_providers`, residency config | Config is displayed, not enforced; router not wired to agent | PHI/PII provably stays local; answers the #1 compliance question | **Team / P1** |
| G2 | **Approved MCP registry + per-tool RBAC** — signed curated registry, pinned hashes/versions, role-aware effective policy in Rust, admin-only mutation | 23-entry marketplace, `marketplace_id`, exact namespaced permissions, one-shot 60s tokens | Unpinned `npx -y`; roles not enforced backend; admin spoofable via local profile email | 73% of MCP servers carry vulnerabilities; "approved tools only" | Team / P2 |
| G3 | **Real RBAC / tenant identity** — Owner/Admin/Member/Viewer, permission matrix, per-seat tokens, no local-email spoofing | `team_seats.rs` (Admin/Member/Viewer) | No Owner, no matrix, shared bearer token | Passes security review; audit receipts name a real actor | Team / P1 |
| G4 | **Hardened SSO** — persist config, state/PKCE, JWKS id_token verification, signed SAML, `enforce_sso` at startup, SCIM later | `sso.rs` OIDC/SAML scaffold | In-memory config, no verification, `enforce_sso` unused | Works with Okta/Entra/Okta; enterprise procurement checkbox | Enterprise / P3 |
| G5 | **Egress policy engine** — per-endpoint allowlist, admin toggle, no-egress proof | `check_url_allowed` (zero callers), `ChildNetworkPolicy` | No enforcement anywhere | Makes "air-gapped" a verifiable property | Enterprise / P2 |

### Pillar 3 — PROVE (the differentiator)

| # | Feature | Existing substrate | Gap | Business value | Tier / Phase |
|---|---|---|---|---|---|
| P1 | **Action Receipt ledger** — hash-chained + Ed25519-signed per tool call; correlation ID prompt→plan→tool→approval→result; approval decisions recorded; append-only triggers; `verify_audit_chain` | `audit_logger.rs`, `toolExecutor.executeToolWithLimits`, approval replay | Unkeyed per-row SHA-256, no chain, all IDs `None`, off for Free/Pro | "Every action has a signed receipt" — the core differentiator | **Pro+ / P1** |
| P2 | **Compliance Passport** — signed PDF + JSON bundle: asset inventory, network map, encryption/MFA posture, approved models, classification, BAA checklist, audit root, SBOM hash | `compliance_reports.rs`, `TeamCompliance.tsx` | JSON only, self-reported, unsigned | "We don't claim HIPAA compliance; we make it provable" | Pro / P1 |
| P3 | **Model & Runtime Notary** — SHA-256 + Ed25519 verification before unzip/model load, trust badges, quarantine, SBOM, signed manifest | R2 downloads, HF downloads, `runtime-binaries/manifest.json`, GGUF magic check | No verification; b9551/b10066 skew | Trusted open-weight supply chain | Pro / P2 |
| P4 | **Signed evidence packs** — sign SOC2/GDPR/HIPAA packs with device key, include chain root + failed-check count + provenance, `verify_evidence_package`, SIEM webhook, real custom templates | `it_admin::ComplianceSuite` | Unkeyed SHA-256, 4 hard-coded sections, ungated | Auditor-ready, independently verifiable evidence | Enterprise / P3 |
| P5 | **Alignment with emerging standards** — map receipts to NIST AI 600-1, EU AI Act Art. 9/72, ISO 42001; track Linux Foundation TRACE | docs | none | Future-proof; avoids being a proprietary artifact | All / P3 |

### Pillar 4 — OPERATE (efficiency and scale)

| # | Feature | Existing substrate | Gap | Business value | Tier / Phase |
|---|---|---|---|---|---|
| O1 | **Small-model-first dispatcher** — rank installed GGUFs, route routine subagent turns to 3–8B, escalate; policy in Settings | `modelSize.ts`, `machineFit.ts`, subagents, `OptimizationCalculator`, `ModelRouter` | Router not in agent loop; one active model with cold-start cost | 10–30× cheaper routine inference; uses hardware already owned | Team / P2 |
| O2 | **Fleet background agents** — `fleet_tasks` table, commands, `/fleet/tasks`, Agent Monitor page | `task`/`batch_task`, `subagents.ts`, cluster workers | Dead code — no table, commands, route, or UI | Automate reviews/sweeps across the fleet | Team / P3 |
| O3 | **GPU capacity pool** — verified model sync, schedule to free VRAM, utilization dashboard, chargeback | `cluster.rs`, `metrics_aggregator.rs`, `ClusterMode/*` | No verified sync, no failover, no chargeback | Attacks the 79%-idle-GPU problem | Enterprise / P3 |
| O4 | **Usage metering → billing** — local rollups, signed submission, seat/token overages, fleet rollups | `usage_tracker.rs` | Local only, no submission | Recurring revenue; per-department chargeback | Platform / P1 |
| O5 | **Fleet Console** — inventory, model versions, policy compliance, receipts, seat status, remote kill switch | `TeamAdminPage`, `ClusterMode` panels | Not a product | Central visibility for IT/CISO | Enterprise / P2 |

### Pillar 5 — ADOPT (time to value and GTM)

| # | Feature | Existing substrate | Gap | Business value | Tier / Phase |
|---|---|---|---|---|---|
| A1 | **Business Setup wizard (15 min)** — hardware detect → runtime → recommended GGUF → model load → gateway start → first API key → Quickstart | Hardware detection, model wizard, runtime manager, team host | Not connected | Solves skills/integration barrier; the "good service" differentiator | **Free / P1** |
| A2 | **Health / readiness dashboard** — "runtime OK / model loaded / gateway reachable / egress blocked / audit on / receipts flowing" | `DiagnosticsSection`, `sandbox_status`, metrics | No single view | Trust at a glance; support triage | Free / P1 |
| A3 | **Local-Readiness & ROI report** — fit, TCO vs cloud, break-even, regulatory fit, recommended model; PDF lead magnet | `HardwareInfoSection`, model wizard | Not a report | Lead capture and sales qualification | Free / P1 |
| A4 | **"No License Tax" calculator** — NIM $4,500/GPU/yr vs bare vLLM, rent-vs-buy | research | none | Marketing and sales tool | Free / P1 |
| A5 | **Vertical starter kits** — Healthcare (clinical docs/coding), Legal, Finance (17a-4), Gov (IL5/CMMC), with models + MCP + policies + audit config | Skills, MCP marketplace, compliance reports | No packaged workflows | Fast beachhead expansion | Team/Enterprise / P2 |
| A6 | **One canonical site + pricing + lead capture** — `/enterprise`, demo booking, real CTAs, AWS Marketplace listing | `site/` 4 pages, placeholder Whop URLs, 5 conflicting price lists | No billing backend, no leads, no sales page | Revenue infrastructure | Platform / P0 |

---

## 7. Improvement plan (fix before selling)

These are defects in the current product. They are P0/P1 and non-negotiable.

| Priority | Improvement | Files |
|---|---|---|
| P0 | Configure `OPENLLM_LICENSE_PUBKEY` in release CI; add offline Ed25519 issuer CLI | `license_manager.rs`, `.github/workflows/release.yml` |
| P0 | Turn gating on for paid builds; remove `ENFORCEMENT_LIVE=false` banner | `license_manager.rs:415`, `site/src/lib/site.ts:25` |
| P0 | Real checkout + signed webhook verification + license issuance; replace placeholder URLs | `commands.rs:2906,3012` |
| P0 | Add `/v1/chat/completions` and `/v1/models` to team host; fix CORS/bind/token | `team_host.rs:122,192` |
| P0 | Server-side gate + RBAC B2B commands (audit reads, seats, exports, IT admin) | `commands.rs`, `cluster_commands.rs`, `sso.rs` |
| P1 | Hash-chain + sign audit log; enable on all tiers; append-only triggers | `audit_logger.rs` |
| P1 | Enforce egress guard at every network path; parsed-host allowlist | `web_commands.rs`, `huggingface.rs`, `llama_binaries.rs`, `updater`, `mcp/transport.rs` |
| P1 | Verify signatures of runtime ZIPs and GGUFs; fix b9551/b10066 skew | `llama_binaries.rs`, `huggingface.rs`, `model_store.rs` |
| P1 | Never return all plaintext secrets to renderer; use backend/IAM credential resolution | `secret_vault.rs:537` |
| P1 | Remove hardcoded Cloudflare D1 token and Supabase anon JWT from source | `d1_client.rs:78`, `commands.rs:116` |
| P1 | Fix SSO persistence/verification; fix updater capability permission | `sso.rs`, `capabilities/default.json` |
| P1 | Log redaction for PHI/PII in general logs; crash-report retention/cleanup | `app_logging.rs` |
| P2 | Reconcile Rust/TS type drift (`SeatInfo`, `LicenseInfo`); remove stale docs (`archive/SUBSCRIPTION_GATING.md`) | `tauri.ts`, docs |
| P2 | Unify version numbers (0.1.7 vs 2.0.0 in CHANGELOG/roadmap) | `package.json`, `Cargo.toml`, `tauri.conf.json` |
| P2 | Pick one website (`site/`); retire `website/`, `website/marketing/`, `zcode/` pricing | repo |

---

## 8. Packaging, pricing, and channels

### 8.1 Packages (starting points — validate with design partners)

| Package | Price | Includes |
|---|---|---|
| **Individual / Free** | $0 | Local chat, 3 agent sessions/mo, 2 MCP servers, setup wizard, health dashboard |
| **Pro** | $20/mo · $192/yr | Unlimited sessions/MCP, cloud BYOK, semantic search, Compliance Passport, Action Receipts, Notary trust badges, no-telemetry toggle |
| **Team** | $39/seat/mo · $390/yr | All Pro + private gateway, data-never-crosses router, small-model dispatcher, approved MCP registry, RBAC, fleet agents, usage API |
| **Enterprise** | from $25,000/yr | All Team + VPC container, hardened SSO, IT admin/GPO, signed evidence packs, SIEM webhook, custom templates, GPU pool, SLA |
| Add-on: Fleet Console | $99/node/yr | Inventory, utilization, policy push, chargeback, kill switch |
| Add-on: Air-Gap Kit | $12,000/yr + hardware | Signed offline bundle, offline activation, update media |
| Add-on: Cloud Connect | $499/host/mo | Bedrock/SageMaker/Azure/Vertex adapters, S3 model registry |

Benchmarks: governance platforms $30k–$500k/yr plus 1.5–2× implementation; LiteLLM Enterprise ~$30k/yr reported; TrueFoundry Pro $499/mo; Langfuse Enterprise $2,499/mo; AirgapAI $35/mo or $697 perpetual. Our pricing is deliberately below governance-platform levels and above developer tools, because we deliver evidence, not just software.

### 8.2 Channels

1. **AWS Marketplace private offers** — buyers draw down EDP/PPA commitments; decisive for mid-market/enterprise. Also list on Azure/GCP marketplaces later.
2. **Design partners** — 5 paid pilots in healthcare and financial services; co-develop vertical starter kits.
3. **Self-serve Pro** — website + free readiness report + Local-Readiness PDF.
4. **Hardware/OEM partnerships** — bundle with DGX Spark, RTX PRO workstations, mini PCs; reference architecture with Dell/HPE/Nutanix rather than competing.
5. **Standards alignment** — publish receipt format; align with TRACE / NIST AI 600-1 to become the de facto evidence format.

---

## 9. Roadmap (startup phases)

### Phase 0 — Foundation (weeks 1–4) — "make it sellable"
- All P0 improvements.
- One canonical site + pricing + lead capture.
- **Exit criteria:** a paid license can be issued, verified, and enforced; gateway works; 2 design partners signed.

### Phase 1 — Beachhead (weeks 5–12) — "Private by Proof"
- Action Receipts, Compliance Passport, Egress Kill Switch, Business Setup wizard, Health dashboard, readiness report.
- Gateway hardening, RBAC, router enforcement, metering.
- **Exit criteria:** 5 design partners live; time-to-first-receipt < 15 min; 3 audit-ready evidence packs delivered; first $50k ARR.

### Phase 2 — Governance (months 4–6) — "One policy everywhere"
- Approved MCP registry, Notary, VPC container, Connectors (Bedrock/SageMaker), small-model dispatcher, Fleet Console.
- **Exit criteria:** customers running device + on-prem + cloud under one policy; 10 paying teams; $250k ARR.

### Phase 3 — Scale (months 7–12) — "Category leader"
- Hardened SSO/SCIM, signed evidence packs + SIEM, fleet agents, GPU pool, vertical kits, marketplace listings.
- **Exit criteria:** 25 paying orgs; $1M ARR; <10% churn; published evidence format adopted by an auditor or standards body.

### Phase 4 — Expansion (year 2)
- Azure/GCP parity, government/defense offering, partner channel, independent verification of evidence packs.

---

## 10. Success metrics

| Metric | Target |
|---|---|
| Time to first receipt (new install) | < 15 minutes |
| Design partners → paid conversion | ≥ 60% |
| Weekly active receipts per org | > 1,000 |
| Evidence packs delivered per quarter | ≥ 20 |
| Pro → Team upgrade rate | ≥ 20% in 6 months |
| ACV | Team $10k–$50k; Enterprise $25k–$150k |
| Net revenue retention | > 110% |
| Audit outcomes | 100% of design-partner audits accept the evidence pack |
| Security | Zero critical findings; published `verify_evidence_package` passing |

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| AWS/hyperscalers bundle evidence features | Stay neutral and cross-cloud; integrate with them; own the device layer they cannot reach |
| Category is new; buyers don't know they need it | Sell the problem ("pass the audit with proof") not the category; design partners; readiness report as lead magnet |
| TRACE/EQTY Lab become the standard | Align early; contribute; make our receipts exportable to those formats |
| "HIPAA compliant" claim liability | Never claim certification; ship disclaimers; language discipline in all marketing |
| Open-source community backlash to paid tiers | Keep Free tier genuinely useful; keep core engine open; sell governance only |
| Execution capacity | Sequence P0 → beachhead; do not build all 30 features at once; reuse existing code aggressively |
| Key management / signing security | Signing key in CI secrets + offline HSM; never in renderer; rotate |

---

## 12. Research sources (selected)

**Market / trends**
- Gartner: >20% enterprises local AI by 2028 (Gartner 2025 Market Guide for Hybrid AI Infrastructure); 60% regulated enterprises migrate local by 2028 (Express Computer, 18 Nov 2026); small models 3× by 2027 (Gartner, Apr 2025); >50% multinationals sovereign strategies by 2029 (Gartner, May 2025); $3.5T AI infra impairment risk (Gartner, 14 Oct 2026)
- IDC: 75% hybrid by 2028 (IDC predictions PDF); AI infra $497B→$1.21T (IDC blog); 84% on-prem/edge + cloud (IDC CIO Playbook via Lenovo)
- UK GOV.UK AI adoption survey 2026: 67%/78% skills barriers, 65% lack business case
- Cloudian: 93% repatriating workloads; VentureBeat: 79% GPUs idle ≥half the time

**Compliance**
- Fisher Phillips: "HIPAA Compliant Is Not a Certification" (2026); Medcurity: HIPAA Security Rule update status; NIST AI 600-1; Digital Omnibus / EU AI Act deadlines; FedRAMP 20x

**Competitors / landscape**
- Runtimes: vLLM security docs, SGLang docs, llama.cpp guides, Ollama pricing, VDF on Ollama multi-user
- Desktop: LM Studio, Jan, GPT4All, AnythingLLM comparisons (2026)
- Gateways: Open WebUI enterprise licensing, LiteLLM pricing, Portkey (acquired by Palo Alto May 2026), TrueFoundry pricing/deployment modes
- Governance: Holistic AI, Credo AI, Disseqt, Walled AI, Firefly, Kosmoy; governance pricing ~$30k–$500k/yr
- MCP: ToolHive/Stacklok, Docker MCP Gateway, IBM ContextForge, agentopsguide registry comparison (Oct 2026)
- Observability: Langfuse (acquired by ClickHouse Jan 2026), Arize (Dynatrace Aug 2026), Helicone (Mintlify Mar 2026, hosted in maintenance)
- Appliances: HPE Private Cloud AI, Nutanix Enterprise AI 2.8, Dell AI Factory, AirgapAI
- Cloud: Bedrock VPC/PrivateLink docs, SageMaker VPC docs, AgentCore release notes, VPC Lattice blog, AWS Marketplace blog

**Evidence standards**
- EQTY Lab Verifiable Compute/Runtime; Linux Foundation TRACE; C2PA limitations; Sigstore/SLSA; RFC 9334 (RATS); SCITT

---

## 13. Final note

The winning move is **not** to build another local AI tool. It is to own the **proof layer** for the local-AI shift that is already happening — and to make adopting it feel like plugging into existing infrastructure, not migrating to a new platform. Start with five design partners, fix the seven P0 defects, deliver signed receipts and a Compliance Passport, and let the evidence product pull the rest of the roadmap.

