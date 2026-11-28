# Market Attention & End-to-End Coverage Study

**Date:** 23 November 2026 · **Type:** read-only strategy study (no code changes) · **Companion doc:** `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md` (drafted 22 November 2026)

## 0. Scope, method and evidence discipline

**What was read (read-only):** `README.md`; the marketing surface in `site/` (`site/src/pages/Home.tsx`, `site/src/pages/Security.tsx`, `site/src/pages/Pricing.tsx`, `site/src/lib/site.ts`); `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md`; every component in `src/components/Enterprise/`; their mount points (`src/pages/SettingsPage.tsx:405-416`, `src/pages/TeamAdminPage.tsx:18,192-204`); and the enterprise E2E spec `e2e/enterprise.spec.ts`.

**Two different kinds of proof are kept separate in this document:**

1. **UI/shipping proof** — a panel exists, is wired, and its interactions are tested. `e2e/enterprise.spec.ts:4-13` states explicitly that the suite runs against the **browser build with a mocked `window.__TAURI_INTERNALS__`** and deterministic command responses. It proves the screens work; it does **not** prove that the Rust backend, a real gateway, a real IdP, or a real cloud endpoint behaves as the UI describes.
2. **Infrastructure proof** — a real signed chain, a real verifier on a second machine, a real enforced policy. This is the thing buyers pay for and the thing the product plan still lists as P0/P1 work (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:221-242`). Do not conflate (1) with (2) in marketing.

**Research figures** are cited in §6. Figures that could be attributed to a named source are marked **verified**; figures supplied in the strategy brief that could not be independently attributed during this study are marked **unverified — do not publish externally until sourced**. No customers, no pilot results and no performance numbers are invented here. The only product numbers quoted are the plan's *targets* (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:296-308`) and the in-app calculators' *stated assumptions* (`src/components/Enterprise/NoLicenseTaxCalculator.tsx:22-31`, `src/components/Enterprise/ReadinessReport.tsx:45-50`).

---

## 1. Positioning and narrative

### 1.1 One-liner

> **OpenLLM Studio — private AI with receipts: verifiable evidence for every action your models and agents take, on your laptop, your servers, or your cloud.**

Honest scoping note for sales: the local receipt + passport path is buildable today; the device→on-prem→cloud single-chain promise is the roadmap position from `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:94-97,112-114`. Say "one policy and one evidence chain across environments" only when §3.4 acceptance criteria actually pass.

### 1.2 30-second pitch

"Most companies did not get a model problem; they got a proof problem. AvePoint's 2026 survey of 750 IT, security and AI leaders found 86.9% delayed GenAI deployments because data security and governance were not ready — an average delay of about 5.9 months — and 89.5% reported at least one GenAI-related breach. MIT's NANDA initiative found 95% of enterprise GenAI pilots produced no measurable P&L return. The pilots stall at the same place: nobody can show an assessor what actually happened on a laptop, an on-prem server, and a cloud endpoint under one policy.

OpenLLM Studio is the trust layer for private AI. It runs alongside what you already use — llama.cpp, vLLM, Bedrock — and turns model calls, agent actions and approval decisions into hash-chained, signed receipts. Generate a Compliance Passport, verify it on a separate machine with only the public key, and hand the pack to an assessor. We do not claim HIPAA compliance; we produce evidence you can check. We are looking for five paid design partners to measure time-to-evidence in a real regulated deployment."

Sources for the figures: §6. Note the last sentence is an ask, not a claim.

### 1.3 Three differentiators

| # | Differentiator | Why it is defensible | Current status |
|---|---|---|---|
| 1 | **Signed runtime evidence, not policy documents** | Governance platforms produce inventory and control mappings; OpenLLM produces device-generated receipts with signatures, chain index and root hash. Tamper test is a live demo, not a slide. | Receipt panel, chain verification, signed exports and passport verification exist in UI: `src/components/Enterprise/ReceiptsPanel.tsx:69-173,237-309`; `src/components/Enterprise/CompliancePassportPanel.tsx:77-127,177-242,290-304`. Real chain/signature implementation must be re-verified against plan P1 (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:192`) before external claims. |
| 2 | **Integrate, do not migrate** | Register an OpenAI-compatible endpoint or Bedrock/SageMaker provider instead of replacing serving: `src/components/Enterprise/ConnectPanel.tsx:53-93,312-389`. This is the antidote to the "field-of-dreams platform" anti-pattern (build it and adoption will come). | UI registration, health check and chat probe exist. SigV4/credential resolution and the provider trait remain plan work (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:172, C2`). |
| 3 | **One control surface from device to cloud** | Same classification policy and same evidence format regardless of where inference runs; neutral to hyperscalers and appliances. | Only partially built: local classifier + policy `src/components/Enterprise/ClassificationPanel.tsx:22-26,141-266`; cloud registration `src/components/Enterprise/ConnectPanel.tsx:351-389`; a single cross-environment chain is the plan's stated whitespace (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:62-72`). |

### 1.4 Proof points we actually have

| Proof point | Where it lives | What it proves — and what it does not |
|---|---|---|
| Local agent with plan, approvals, diffs, tests, checkpoints, subagents | `README.md:73-81`; `site/src/pages/Home.tsx:16-52` | Working product narrative for developers. Does not prove receipt correlation: plan says all correlation IDs were `None` (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:192`). |
| Action receipts: list/filter, chain status, root hash, JSON/CSV export | `src/components/Enterprise/ReceiptsPanel.tsx:69-113,151-162,237-309` | UI + verification plumbing. Legacy rows show "Unsigned" (`:283-289`), so "every action is signed" is not yet universally true. |
| Compliance Passport: generate, verify, download; SBOM, PDF, TRACE bundle, usage attestation; PDF signature verification | `src/components/Enterprise/CompliancePassportPanel.tsx:89-164,177-242,244-347` | The evidence pack workflow is real in the UI. The panel's own disclaimer says fields are **self-reported and signed by this device's key** (`:74`, `:258`, `:335-343`). |
| Custom evidence templates with control IDs, rendered from live device snapshots | `src/components/Enterprise/EvidenceTemplatesPanel.tsx:24-42,82-99,230-465` | Assessor-facing customisation exists. Six hard-coded sources only; plan P4 flags 4 hard-coded sections and ungated access (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:195`). |
| Local classification + closed default policy + PHI warning | `src/components/Enterprise/ClassificationPanel.tsx:22-26,141-266`; E2E `e2e/enterprise.spec.ts:865-877` | Classification runs in Rust per UI copy; E2E uses mocked IPC, so enforcement is not proven end-to-end. |
| Cloud refusal probe ("Data Never Crosses") | `src/components/Enterprise/ConnectPanel.tsx:196-236,426-430`; E2E `e2e/enterprise.spec.ts:880-896` | Strong demo of intent. Needs a real network-level test before "nothing leaves" is a claim. |
| Business setup wizard → gateway key → curl/Python/OpenAI SDK quickstart | `src/components/Enterprise/BusinessSetupWizard.tsx:40,53-54,386-445` | Concrete time-to-value story. Plan P0 says the team inference route the frontend calls does not exist (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:171,230`) — re-verify before demoing a live call. |
| Health/readiness snapshot (runtime, gateway `/v1/health`, egress, chain, 4 setup milestones) | `src/components/Enterprise/HealthDashboard.tsx:34-49,119-235` | Excellent "trust at a glance" screen. It explicitly shows **Notary trust badges: Not available** and says no command exposes badge state (`:229-235`). |
| Fleet queue, GPU pool registry, chargeback, SCIM toggle, starter kits, readiness/ROI and no-license-tax calculators | `src/components/Enterprise/FleetConsole.tsx:47-48`; `src/components/Enterprise/GpuPoolPanel.tsx:28-34`; `src/components/Enterprise/ScimPanel.tsx:11-53`; `src/components/Enterprise/StarterKitsPanel.tsx:25-26,109-115`; `src/components/Enterprise/ReadinessReport.tsx:38-82`; `src/components/Enterprise/NoLicenseTaxCalculator.tsx:15-31,224-231` | Enough surface to support an enterprise story. All are local/registry views; the calculators label their numbers as estimates with a source date, not as measured savings. |
| Security page that already refuses third-party certification claims | `site/src/pages/Security.tsx:100-107,62-95` | Existing language discipline we should extend, not reinvent. |

### 1.5 Claims to avoid

| Do not say | Why | Say instead |
|---|---|---|
| "HIPAA compliant", "SOC 2 certified", "FedRAMP ready" | No product certification exists; plan §1.2 explains compliance attaches to the deployment (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:42-45`); site already says it claims no third-party certification (`site/src/pages/Security.tsx:104-107`). | "Device-generated evidence for your assessor; not a certification." This exact disclaimer is already in `src/components/Enterprise/CompliancePassportPanel.tsx:74`. |
| "Every action has a signed receipt" today | Legacy/unsigned rows are visible in the UI (`src/components/Enterprise/ReceiptsPanel.tsx:283-289`); plan P1 says receipts are off for Free/Pro (`:192`). | "Signed receipts on actions recorded after enrolment, once enabled" — and only after re-verifying tiers. |
| "Air-gapped" as an enforced property | Plan §0: "air-gap mode is config with no enforcement" (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:11`); egress guard exists as a snapshot (`src/components/Enterprise/HealthDashboard.tsx:169-172`). | "Egress allow-list and deny-all controls you can verify in the passport" — after real egress enforcement tests pass. |
| "Fleet-wide policy and inventory" today | Fleet/GPU panels are local registries with mocked E2E (`src/components/Enterprise/FleetConsole.tsx:175-176`; `e2e/enterprise.spec.ts:4-13`); plan O5 says Fleet Console is "not a product" (`:206`). | "Fleet task queue and node registry now; central console on the roadmap." |
| "Verified supply chain / signed models" | HealthDashboard shows badges unavailable (`src/components/Enterprise/HealthDashboard.tsx:229-235`); plan P3 lists no verification (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:194`). | "Hashing and signing primitives exist; trust badges are not shipped." |
| "One chain from laptop to Bedrock" | No evidence of a cross-environment chain; this is the category whitespace the plan aims at (`:62-72`). | "One evidence format, with adapters; cross-environment chain is our design-partner goal." |
| "Auditors accepted our evidence packs" / named customers / measured ROI | No customers or audit outcomes exist in any file read. Plan's 100% audit acceptance is a *target* (`:307`). | "Five paid design partners will measure this; results published with consent." |
| Pricing and checkout claims | `site/src/lib/site.ts:15-25` has placeholder Whop URLs and `ENFORCEMENT_LIVE = false`; pricing page shows "every feature is unlocked" (`site/src/pages/Pricing.tsx:53-60`). | Fix these before any commercial CTA (§4.1). |
| "End-to-end tested" | Enterprise E2E is explicitly mocked (`e2e/enterprise.spec.ts:4-13`). | "UI workflows regression-tested; real-backend acceptance tests in progress." |

---

## 2. The market attention wedge

### 2.1 The single capability to lead with

**Lead with signed evidence / time-to-evidence — concretely: "from a completed action to a verifiable, signed receipt pack, on a machine we do not control."**

Not "another local LLM", not "AI gateway", not "governance platform". The demo is: perform an action → show the signed chain → export the pack → **verify it on a second machine with only the public key** → tamper with a copy and watch verification fail. That single loop is:

- **Demonstrable in under a minute** with shipped UI: `src/components/Enterprise/ReceiptsPanel.tsx:130-162,305-309` and `src/components/Enterprise/CompliancePassportPanel.tsx:110-127,204-214,290-304`.
- **Rooted in the buyer's actual blocker:** 86.9% delayed GenAI deployments ~5.9 months over data security/governance readiness; MIT NANDA's 95% no-return finding says the failure is integration and value, not model quality (§6).
- **Economically legible:** manual evidence collection is commonly quoted at 200–400 hours per cycle versus 20–40 with automation (vendor figures, §6) — so "time-to-evidence" is a CFO-legible metric, not an abstract security feature.
- **Hard to bundle away:** a hyperscaler can produce CloudTrail/Artifact for its own stack; it cannot sign a receipt for the developer's laptop running llama.cpp under a neutral format. The plan's competitive whitespace analysis says exactly this (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:49-72`).
- **The natural bridge out of pilot purgatory:** instead of asking "is our pilot innovative?", the buyer asks "can we produce evidence for the controls we claim?" — which is a pass/fail gate, not a vibe.

**Metric to instrument (do not publish a number yet):** define `time-to-evidence` as the elapsed time from (a) a completed model/agent action to (b) an independently verified pack containing that action's receipt. Track separately: *time-to-first-receipt* (plan target <15 min, `:300`) and *time-to-verified-pack*. Both must be measured in design partners before any figure appears in marketing.

### 2.2 Five concrete content/demo ideas that show the product working

1. **"A receipt in 60 seconds" (screen recording + GIF).** Run a small local task, open Settings → Team & Enterprise → Receipts (`src/pages/SettingsPage.tsx:405-407`), show chain badge `Chain verified · N checked` + root hash (`src/components/Enterprise/ReceiptsPanel.tsx:151-162,237-242`), export JSON, then flip one byte in a copy and show verification fail. Caption: *"Signed by the device. Verified anywhere."* No customer, no invented numbers.
2. **"Before / after audit pack" (two-column static page + PDF).** Left: a generic manual evidence checklist (screenshots, spreadsheet cells — labelled *illustrative*). Right: one generated pack — passport JSON, signed PDF, SBOM, TRACE bundle, usage attestation (`src/components/Enterprise/CompliancePassportPanel.tsx:177-242`) — with the verification result visible (`src/components/Enterprise/CompliancePassportPanel.tsx:290-304`). Keep the on-screen disclaimer (`:74`). Tie to the 200→20–40h vendor estimate with the "vendor figure, directional" label from §6.
3. **"Data Never Crosses" interactive probe (short video + try-it-yourself steps).** Paste **synthetic** PHI text ("Patient Jane Doe, MRN: 884219, ICD-10 E11.9"), watch the Rust classifier return `confidential` (`src/components/Enterprise/ClassificationPanel.tsx:164-208`), select a cloud provider and show the refusal before any request (`src/components/Enterprise/ConnectPanel.tsx:196-236,426-430`), then select local and show the successful routed probe. The repo already has this exact E2E flow at `e2e/enterprise.spec.ts:865-923` — re-run it with a real backend for the recording.
4. **"The receipt travels" (independent verification demo).** Export the signed ledger and passport on machine A; on a clean machine B with only the public key, run the verifier (`verifyAuditChain`, `verifyPassportJson` — `src/lib/tauri.ts:1417-1434`) and show a pass; tamper with one receipt and show a fail. This is the single most persuasive asset because it tests the *claim*, not the UI. Requires the verifier packaging in §4.1.
5. **"Measure your own time-to-evidence" (open methodology + lead magnet).** Publish the runbook and a small instrumented script, plus the shipped Local Readiness & ROI report (`src/components/Enterprise/ReadinessReport.tsx:38-82,176-187`) and no-license-tax calculator (`src/components/Enterprise/NoLicenseTaxCalculator.tsx:110-233`) as downloadable/printable tools. Explicitly state: planning estimates and stated assumptions, not quotes or financial advice (`:224-231`). Lead capture goes on a canonical `/enterprise` page, which the plan already calls P0 (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:217`).

**Distribution order:** demos 1 and 3 first (they work with today's UI); demo 4 becomes available only after §4.1; demo 2 is the case-study asset; demo 5 is the top-of-funnel magnet.

---

## 3. End-to-end private-infrastructure coverage matrix

**Environments**

- **E1 — Solo GPU:** one workstation, local llama.cpp, offline after model/runtime download.
- **E2 — Small team:** shared model host on a LAN, 2–50 seats, no central IdP required.
- **E3 — Company VPC / on-prem / cloud:** regulated mid-market, identity integration, multiple sites, assessor in the loop.

**Personas** (buying committee from the brief + the plan's champion/economic-buyer split at `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:129`): P1 CISO (with security architect), P2 GRC/compliance, P3 IT admin, P4 platform engineer, P5 AI/ML platform owner (emerging), P6 developer, P7 business user.

All acceptance criteria below assume **synthetic data only**, a **real backend** (not the mocked `window.__TAURI_INTERNALS__` of `e2e/enterprise.spec.ts:4-13`), and a **clean machine** for verification.

### 3.1 E1 — Solo GPU

| Persona | E2E scenario that must pass | Existing surface | Gap to close | Acceptance criteria |
|---|---|---|---|---|
| P1 CISO / security architect | Classify synthetic PHI on a laptop, confirm the request never reaches a network, generate a signed receipt + passport, and verify it on a second machine. | `src/components/Enterprise/ClassificationPanel.tsx:91-105`; `src/components/Enterprise/CompliancePassportPanel.tsx:89-127` | No packaged independent verifier; receipts may be off on Free/Pro (plan P1, `:192`); egress enforcement unverified. | Chain badge `valid && signature_valid`; root hash displayed; verification passes on machine B with public key only; zero outbound requests observed during local inference. |
| P2 GRC / compliance | Build an assessor pack from one device — inventory, control mappings, SBOM, PDF, TRACE — then prove tamper-evidence. | `src/components/Enterprise/CompliancePassportPanel.tsx:177-242,317-328`; `src/components/Enterprise/EvidenceTemplatesPanel.tsx:24-42` | Fields self-reported (`:74`); template sources limited to six; no auditor acceptance yet. | All five exports download; JSON and PDF verification both pass; a single-byte edit of a copy fails verification; the "not a certification" disclaimer is present on the artefact. |
| P3 IT admin | Enrol one laptop: hardware detect → model → team host → client key → health dashboard fully green. | `src/components/Enterprise/BusinessSetupWizard.tsx:40,110-190`; `src/components/Enterprise/HealthDashboard.tsx:119-124,239-263` | Setup is six manual steps; no enrolment automation/GPO at E1. | 6/6 wizard steps complete; 4/4 setup milestones green; `GET /v1/health` returns 200 (`src/components/Enterprise/HealthDashboard.tsx:34-49`); key shown once and never echoed (`src/components/Enterprise/BusinessSetupWizard.tsx:386-409`). |
| P4 Platform engineer | Start the local gateway, create a scoped key, call `/v1/chat/completions` from curl, Python and OpenAI SDK, then find the matching receipt. | `src/components/Enterprise/BusinessSetupWizard.tsx:414-453`; plan substrate `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:171` | Plan P0 says the team inference route does not exist and the frontend 404s (`:171,230`). **Blocker — re-verify before demo.** | Real HTTP 200 (and SSE for streaming); per-client hashed key with scopes `inference:chat`, `models:read`; out-of-scope call denied; receipt contains actor, timestamp and route reason. |
| P5 AI/ML platform owner | Register a local vLLM/llama.cpp-compatible endpoint, check health, run the classification probe and record the routing decision. | `src/components/Enterprise/ConnectPanel.tsx:312-349,391-447` | No `InferenceProvider` trait / auth-mode coverage at E1 (plan C2, `:172`). | Provider health OK; synthetic confidential prompt classified locally and routed to the local provider; receipt records provider ID, model and sensitivity; no silent fallback. |
| P6 Developer | Agent plans an edit, asks approval for a file write, shows a diff, runs checks, snapshots a checkpoint; one receipt covers the whole chain. | `README.md:73-81`; `site/src/pages/Home.tsx:16-52`; plan P1 (`:192`) | Correlation IDs `prompt→plan→tool→approval→result` not yet populated (plan P1). | Single correlation ID visible across all five events; approval decision recorded; chain link verification passes; rewind restores the pre-change state. |
| P7 Business user | Attach a synthetic document and ask a question while offline; confirm nothing leaves the machine and history stays local. | `README.md:82-86`; `site/src/pages/Security.tsx:4-9,129-171` | Offline claim not formally tested; egress guard is config-level per plan §0. | With network disabled, response completes; `egressSnapshot` shows deny-all or allow-list; no external DNS/HTTP observed; conversation stored only in local DB. |

### 3.2 E2 — Small team (shared host)

| Persona | E2E scenario that must pass | Existing surface | Gap to close | Acceptance criteria |
|---|---|---|---|---|
| P1 CISO / security architect | Set "local only for confidential" once; from a *member* device attempt to route synthetic PHI to a cloud provider; confirm refusal and a receipt naming the real actor. | `src/components/Enterprise/ClassificationPanel.tsx:211-266`; `src/components/Enterprise/ConnectPanel.tsx:196-236` | Plan G3: no real per-seat RBAC, shared bearer token, local email spoofing (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:183-185`); backend enforcement needs real test. | Refusal occurs on the member device **before** any outbound request; receipt actor comes from seat identity/IdP, not a typed local email; policy change itself is receipted. |
| P2 GRC / compliance | Export a signed receipt ledger + passport from the shared host covering all seats; activate a custom template with control IDs; verify as an assessor. | `src/components/Enterprise/ReceiptsPanel.tsx:305-309`; `src/components/Enterprise/EvidenceTemplatesPanel.tsx:208-226`; `src/pages/TeamAdminPage.tsx:192-204` | Actor attribution spoofable via local profile (plan G2/G3); pack lacks failed-check count/provenance (plan P4, `:196`). | Pack includes chain root, failed-check count and provenance; every section has a control ID and live snapshot; template activation is receipted; tamper test fails. |
| P3 IT admin | Manage seats, toggle SCIM, issue gateway keys, create a fleet task, and see the node registry. | `src/components/Enterprise/ScimPanel.tsx:11-53`; `src/components/Enterprise/FleetConsole.tsx:47-48,119-166`; `src/pages/TeamAdminPage.tsx:18,192-204` | Inbound SCIM endpoint and "recorded in signed chain" are UI claims (`:53`) needing real proof; no kill switch artifact. | SCIM provision/deprovision events appear in the signed chain; revoked seat loses gateway access immediately; gateway bind is loopback or explicit LAN with mTLS (plan C3, `:173`). |
| P4 Platform engineer | Point an existing tool (OpenAI SDK) at the team gateway, verify metering and model sharing, and confirm the frontend uses the same route. | `src/components/Enterprise/BusinessSetupWizard.tsx:414-453`; plan C1/C6/O4 (`:171,176,204`) | Plan C6: frontend bypasses backend routing; metering local only. **Blocker.** | Three SDKs work against the shared host; per-client keys and scopes enforced; usage rollup is signed; every frontend call traverses the backend route. |
| P5 AI/ML platform owner | Register an on-prem vLLM endpoint with mTLS, route by sensitivity, and read TTFT P99 and GPU utilisation. | `src/components/Enterprise/ConnectPanel.tsx:327-347`; `src/components/Enterprise/GpuPoolPanel.tsx:136-144,167-198` | No TTFT P99 or utilisation telemetry in UI today (GPU panel shows nodes, VRAM, chargeback only). | Health OK over mTLS; sensitive prompts never routed to cloud; dashboard exposes TTFT P99 and GPU utilisation; receipt records the route decision; chargeback totals reconcile with signed usage. |
| P6 Developer | Use a shared model with a personal key; agent tool call is attributed to that person; approvals and diffs work as at E1. | `README.md:73-81`; `src/components/Enterprise/BusinessSetupWizard.tsx:386-409` | Per-seat identity not enforced in backend (plan G3). | Receipt actor equals the developer's seat identity; another member cannot replay the key; full prompt→plan→tool→approval→result correlation. |
| P7 Business user | Ask a question against a confidential document on the shared host; confirm the response came from local/on-prem inference, not a cloud provider. | `src/components/Enterprise/ConnectPanel.tsx:196-236`; `src/components/Enterprise/ClassificationPanel.tsx:211-266` | Egress enforcement across every network path is plan P1 work (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:233`). | Classification is `confidential`; route line reads local provider; receipt shows local route; zero cloud-provider calls in the gateway log; response generated on-prem. |

### 3.3 E3 — Company VPC / on-prem / cloud

These are **design-partner acceptance criteria**, not current-shipping claims. Every row is gated on the plan's P0/P1/P2 work (`docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:221-242, 273-289`).

| Persona | E2E scenario that must pass | Existing surface | Gap to close | Acceptance criteria |
|---|---|---|---|---|
| P1 CISO / security architect | One policy, one evidence chain across a laptop, an on-prem server and Bedrock; hand a signed pack to an assessor and verify independently. | `src/components/Enterprise/ConnectPanel.tsx:351-389`; passport exports `src/components/Enterprise/CompliancePassportPanel.tsx:177-242`; plan C4 (`:174`) | No VPC control-plane artefacts; no cross-environment chain; no hardware root. Plan calls this the unoccupied whitespace (`:62-72`). | Single policy enforced in all three environments; one chain root spans all three; verifier on a clean machine passes; negative test (confidential→cloud) refused in all three; written auditor outcome recorded **only if actually obtained**. |
| P2 GRC / compliance | Render custom evidence sections with NIST AI 600-1 / EU AI Act / ISO 42001 control IDs; pack includes SBOM hash and failed-check count; auditor signs off. | `src/components/Enterprise/EvidenceTemplatesPanel.tsx:34-42,432-459`; `src/components/Enterprise/CompliancePassportPanel.tsx:317-328`; plan P5 (`:197`) | Standards mapping is future work (P5); no real auditor acceptance; pack sections still device snapshot. | Each section has a control ID and live data; SBOM hash and chain root present; tampered copy fails; auditor acceptance documented with consent before any marketing use. |
| P3 IT admin | Deploy console + gateway **inside the customer VPC** under customer IAM roles; enforce SSO/SCIM at startup; confirm no OpenLLM-side data access. | `src/components/Enterprise/ScimPanel.tsx:11-53`; plan G4/C4 (`:163,186`) | No Helm/ECS/Terraform artefacts; SSO config in-memory and verification missing (plan G4, `:186`); P0 SSO/updater issues (`:237`). | Deploy artefacts exist and are tested in a partner VPC; `enforce_sso` blocks unauthenticated startup; SCIM events in signed chain with IdP actor; network egress from the control plane is provably zero. |
| P4 Platform engineer | Register Bedrock and SageMaker with role ARN / env credentials behind one OpenAI-compatible endpoint; no stack migration. | `src/components/Enterprise/ConnectPanel.tsx:163-194,351-389` | Real SigV4/invoke integration proof needed (plan C2, `:172`); cloud data class capped to Internal is a UI claim (`:379-384`). | Real invoke succeeds with env/instance role; cloud provider cannot be registered for Confidential data; receipt records endpoint, model, actor and route reason; existing tool needs only a base-URL change. |
| P5 AI/ML platform owner | Route routine turns to a small local model, escalate sensitive/complex turns to on-prem, and report cost per successful outcome plus GPU utilisation. | `src/components/Enterprise/GpuPoolPanel.tsx:28-34,136-144`; plan O1/O3 (`:202,204`) | Small-model dispatcher not in agent loop; cost per successful outcome not computed (plan O1). | Policy-driven dispatch observable in receipts; escalation path tested; cost per successful outcome derived from signed usage; utilisation dashboard and chargeback reconcile. |
| P6 Developer | Agent works in a regulated repo: plan → approval → diff → tests, with no egress and a signed receipt; remote calls traverse backend routing. | `README.md:73-81`; `site/src/pages/Security.tsx:62-95`; plan C6 (`:176`) | Frontend bypasses backend routing; no silent-fallback proof; notary badges unavailable (`src/components/Enterprise/HealthDashboard.tsx:229-235`). | All remote agent calls go through the backend; denied egress attempts are logged; every tool call has a signed receipt with correlation ID; no silent fallback (`eprintln!`) in the path. |
| P7 Business user | Apply an approved vertical starter kit (healthcare/legal/finance) with PHI-safe defaults; intake a document; confirm nothing leaves the environment. | `src/components/Enterprise/StarterKitsPanel.tsx:25-26,109-115,312-329`; `src/components/Enterprise/ClassificationPanel.tsx:211-266` | Applying a kit writes a manifest + checklist only — no models downloaded, no servers started (`:114`); policy fragment must be proven enforced in Rust. | Kit applies with confirmation and actor recorded; checklist completed; policy fragment enforced at model-call time; zero cloud calls during document intake; kit files and README inspectable (`src/components/Enterprise/StarterKitsPanel.tsx:200-247`). |

### 3.4 What counts as "E2E coverage passed" (cross-cutting gate)

A scenario in §3.1–3.3 is **not** covered until all of the following hold:

1. **Real backend**, real gateway, real IdP where applicable — not the mocked IPC used by `e2e/enterprise.spec.ts:4-13`.
2. **Receipt integrity**: `ChainVerification.valid && signature_valid`, root hash recorded, failed indexes zero (`src/components/Enterprise/ReceiptsPanel.tsx:151-162`).
3. **Independent verification**: pack verifies on a second machine with public key only; a one-byte tamper fails.
4. **Real actor**: actor comes from seat/IdP identity, never a freely typed local email.
5. **Negative test**: confidential content routed to a cloud provider is refused before the request; egress deny-all is visible in the pack.
6. **No silent fallback**: every denied/blocked path is receipted.
7. **Timing instrumented**: first-receipt and verified-pack latencies recorded (no external number until measured).
8. **Zero console errors** in the views exercised — the existing suite already records them (`e2e/enterprise.spec.ts:15-26`).

---

## 4. Launch sequence

### 4.1 Build first (before attention)

Ordered by dependency, not by feature count:

1. **Truth-in-marketing blockers.** One canonical site (`site/`; retire pricing drift per plan `:241`), real checkout/webhook/license issuance instead of `https://whop.com/checkout/...` placeholders (`site/src/lib/site.ts:15-19`), decide and flip `ENFORCEMENT_LIVE` with the pricing notice (`site/src/lib/site.ts:25`; `site/src/pages/Pricing.tsx:53-60`), put the evidence wedge on the homepage above the agent demo (`site/src/pages/Home.tsx:110-139`). Plan A6/P0 (`:217,227-230`).
2. **The verifier artefact.** Package `verifyAuditChain` / `verifyPassportJson` (`src/lib/tauri.ts:1417-1434`) and PDF verification (`src/components/Enterprise/CompliancePassportPanel.tsx:204-214`) into a standalone verifier usable on a clean machine. Without it, demo 4 and the whole "independently verifiable" position are theatre.
3. **Real-backend E2E for the three hero flows**: (a) action → receipt → export → verify → tamper-fail; (b) synthetic PHI → classify → cloud refusal → local route; (c) passport + SBOM + PDF + TRACE pack → independent verify. Extend the structure of `e2e/enterprise.spec.ts` but replace the mock with real fixtures.
4. **Re-verify, then close or explicitly descope the P0/P1 defects** in `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:221-242` — gateway route, hash-chain/signing on all tiers, egress enforcement, RBAC/actor identity, artefact verification, SSO persistence. The Enterprise UI is clearly further along than the plan's snapshot, so verify rather than assume; but do not market what is still a gap.
5. **Instrument time-to-evidence** in-app (first receipt, pack generated, pack verified) and add the `/enterprise` lead-capture page with one price list.

### 4.2 Stage 1 — Paid design partners

- **Who:** regulated mid-market, the primary ICP at `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:120-130` (200–5,000 employees, healthcare/financial services/legal/gov, 1–20 people already on local models, existing AWS EDP commitment). CISO or Head of AI Governance sponsors; platform/IT ops engineer champions.
- **Ask:** five paid pilots, not free trials; each commits to one real E2E scenario from §3.3 and to measuring time-to-evidence.
- **Deliver:** signed receipts, one Compliance Passport per deployment, a custom evidence template, the independent verifier, and a written "accepted / not accepted" outcome from their assessor (if one is involved).
- **Exit criteria** (from the plan, `:276-281`): 5 partners live; time-to-first-receipt <15 min; 3 audit-ready evidence packs delivered; first $50k ARR. Add: 3/3 independent verifications pass on a clean machine and 3/3 PHI-refusal negative tests pass with a real backend.

### 4.3 Stage 2 — One case study, only when true

Publish **one** case study before a broader launch. Required content: the buyer's actual blocker (in their words, with consent), what was deployed (environment, tier), measured time-to-evidence (before/after, with the measurement method), which evidence artefacts were handed over, and the assessor's actual outcome. Use the structure of demo 2 (§2.2). Never fill a missing number with a market statistic; keep them in separate sections. If an audit outcome was not obtained, say "evidence pack delivered; assessor outcome pending" — do not imply acceptance.

### 4.4 Stage 3 — Broader launch

- Repoint the site to the case study; add `/enterprise`, demo booking, AWS Marketplace private offer (plan §8.2, `:261-267`).
- Ship the content set from §2.2 in order; demo 4 only after the verifier exists.
- Publish the receipt/evidence format and align with TRACE / NIST AI 600-1 / EU AI Act mapping (plan P5, `:197`; `:267`).
- Gates from the plan's success metrics (`:296-308`): ≥60% design-partner→paid conversion, weekly active receipts per org >1,000, ≥20 evidence packs/quarter, zero critical security findings, published verifier passing, 100% of design-partner audits accepting the pack — each only when actually measured.

---

## 5. Risks and counter-messaging

| Risk / buyer objection | Counter-message | Support |
|---|---|---|
| "We don't need another local LLM app; LM Studio/Ollama are free." | "We are not a runtime. We sit beside yours and produce signed evidence for what it did. Integrate your AI; don't migrate it." | Competitive table `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:51-60`; provider UI `src/components/Enterprise/ConnectPanel.tsx:312-389`. |
| "Why not just use AWS CloudTrail / Bedrock Artifact?" | "That proves what AWS saw. It does not prove what happened on a developer laptop or an on-prem server under one neutral policy. We connect to AWS rather than competing with it." | Plan §2.1 `:62-72`, §2.2 `:74-84`. |
| "Are you HIPAA compliant?" | "No product is certified by HHS OCR. We make your deployment's controls provable with device-generated evidence — and we say so on the artefact." | Plan §1.2 `:42-45`; `site/src/pages/Security.tsx:104-107`; `src/components/Enterprise/CompliancePassportPanel.tsx:74`. |
| "A device-signed receipt is self-attested — why trust it?" | "Correct: the passport fields are self-reported. The value is the hash chain, the signature, and the fact that **you** can verify it offline on a machine we do not control. Tamper with a copy and verification fails." | Own disclaimer `:74`; verifier demo §2.2. Do not overclaim hardware roots. |
| "Governance already slows us down" (brief: 44% say too slow; OneTrust: 47% reactive/fragmented/slow/manual, §6) | "Retrofitted governance is the expensive path. Evidence is generated by the actions you already take — the control becomes a by-product, not a review meeting." | Plan principle "15-minute time to value" `:158`; receipt panel workflow `:69-173`; ISG/IT Pro qualitative finding §6. |
| "We already have an observability or governance platform." | "Keep it. Those tools answer 'what did we decide and what did we trace?' We answer 'what actually executed, who approved it, and can an independent party verify it?'" | Plan competitive table `:55-60`; receipts vs templates split `src/components/Enterprise/ReceiptsPanel.tsx` / `src/components/Enterprise/EvidenceTemplatesPanel.tsx`. |
| "This will be a field-of-dreams platform / another pilot that dies." | "One workflow first: a signed receipt and a pack for one real audit question. Five paid design partners define the success metric before we build the rest." | MIT NANDA 95% and pilot-purgatory figures §6; plan ICP `:120-130`; launch sequence §4.2. |
| "Your E2E tests say everything works." | "They test the UI with mocked backend responses (`e2e/enterprise.spec.ts:4-13`). Real-backend acceptance is the gate in §3.4, and we will publish which scenarios have passed it." | Honesty here prevents a security reviewer from finding the mock and discrediting everything else. |
| Open-source/community backlash to paid tiers | Keep Free genuinely useful (local chat, agent, setup, health, readiness report); sell governance/evidence only, per plan principle `:157` and BSL terms `README.md:362`. | `site/src/pages/Home.tsx:116-119`; `README.md:360-363`. |
| Execution capacity / too many P0–P2 items | Sequence §4.1 → 4.2 → 4.3 → 4.4; do not build all 30 features. Plan P0 first, then the three hero E2E flows. | Plan risks `:312-323` and phases `:273-289`. |
| Checkout/licensing undermines trust at the first commercial touch | Fix placeholders and enforcement flag before any broad launch; until then, use design-partner contracts, not self-serve checkout. | `site/src/lib/site.ts:15-25`; `site/src/pages/Pricing.tsx:53-60`. |

---

## 6. Research ledger (sources and verification status)

Figures are quoted only as market context; none are OpenLLM results.

| Figure used | Source | Status |
|---|---|---|
| 86.9% delayed GenAI assistant deployments; avg 5.88 months (agents 5.92) | [AvePoint, *State of AI 2026*](https://www.avepoint.com/blog/manage/state-of-ai-2026-report) and [AvePoint blog](https://www.avepoint.com/shifthappens/blog/ai-deployment-delay-risk-management); survey of 750 IT/security/AI leaders | **Verified** (publisher primary) |
| 89.5% experienced ≥1 GenAI-related security breach | AvePoint *State of AI 2026*, as quoted in [secondary coverage](https://www.facebook.com/WasabiCloud/posts/avepoints-2026-state-of-ai-report-found-that-895-of-organizations-experienced-at/1081216634265987) | **Secondary attribution** — confirm in the primary report before external use |
| 95% of enterprise GenAI pilots show no measurable P&L return | MIT NANDA, *The GenAI Divide: State of AI in Business 2025*, reported by [Fortune/Yahoo Finance](https://finance.yahoo.com/news/mit-report-95-generative-ai-105412686.html); study basis: ~150 leader interviews, 350-employee survey, 300 deployments | **Verified** (reputable secondary reporting of named report); note the study's small qualitative base when challenged |
| >40% of agentic AI projects cancelled by end of 2027 | [Gartner press release, 25 Jun 2025](https://www.gartner.com/en/newsroom/press-releases/2025-06-25-gartner-predicts-over-40-percent-of-agentic-ai-projects-will-be-canceled-by-end-of-2027) | **Verified** (primary) |
| 29% of cybersecurity leaders reported an attack on enterprise GenAI app infrastructure in prior 12 months | [Gartner press release, 22 Sep 2025](https://www.gartner.com/en/newsroom/press-releases/2025-09-22-gartner-survey-reveals-generative-artificial-intelligence-attacks-are-on-the-rise) | **Verified** (primary); useful backup for the 89.5% claim |
| Manual evidence collection 200–400 h/cycle → 20–40 h with automation | Vendor content: [Superkind](https://superkind.ai/blog/ai-compliance-audit-tools), [Cisogenie](https://www.cisogenie.com/blogs/evidence-collection-manual-vs-automated-audits), [Scan Ninja](https://scanninja.ai/blog/soc-2-evidence-automation-comparison) | **Directional only** — vendor marketing, not an independent benchmark. Label as such in all collateral |
| Retrofitting governance adds months; consulting governance path ~3–5× a purpose-built platform | [IT Pro / ISG commentary](https://www.itpro.com/technology/artificial-intelligence/the-hidden-cost-of-ai-is-now-governance); [Monitaur internal analysis (2025)](https://www.monitaur.ai/blog-posts/build-vs-buy-ai-governance-what-the-real-cost-comparison-looks-like) | **Qualitative verified / numeric directional** — 3–5× is a vendor's internal analysis, not an industry benchmark |
| 47% describe AI governance as reactive, fragmented, slow or manual; only 17% embedded by design | [OneTrust 2026 AI-Ready Governance Survey](https://www.onetrust.com/resources/onetrust-2026-ai-ready-governance-report) | **Verified** (publisher primary). Use instead of the brief's unconfirmed "44% too slow" |
| 44% of technical leaders — governance-as-bottleneck | [Retool, *State of AI Governance 2026*](https://retool.com/blog/ai-governance-report-2026) | **Snippet-level** — exact wording not confirmed; cite OneTrust's 47% until verified |
| Shadow AI: 66% of product managers used unapproved tools; 78% of employees use non-provided AI tools; ISACA: 81% use AI whether permitted or not | [General Assembly via Business Wire](https://finance.yahoo.com/news/product-managers-ai-skills-gaps-140100525.html); [WalkMe via Yahoo Finance](https://finance.yahoo.com/news/employees-left-behind-workplace-ai-125900282.html); [ISACA via Boston S&D](https://www.bostonsd.com/insights/ai-governance-challenges) | **Verified for the cited populations** — the brief's generic "45–66%" range is plausible but should be replaced with these attributed figures |
| Pilot stalls ~4.7 months; only 14% reach org-wide production | Supplied in strategy brief | **Unverified** — no primary source found in this study. Do not publish externally |
| 12% vs 48% of AI spend with a documented business case (mature orgs) | Supplied in strategy brief | **Unverified** — no primary source found. Adjacent sourced fact: 65% of non-adopters lack a business case (UK GOV.UK survey, cited in `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:38,331`) |
| Payback 13–24 months for private AI infrastructure | Supplied in strategy brief | **Unverified** — use the in-app, assumption-driven calculators instead (`src/components/Enterprise/ReadinessReport.tsx:45-50,160-173`; `src/components/Enterprise/NoLicenseTaxCalculator.tsx:22-31,224-231`) |
| Market/trend figures used in the companion plan (Gartner local-AI 2028, IDC hybrid 75%, 79% idle GPUs, etc.) | `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md:326-349` | **Inherited from that plan's research section** — re-check before external reuse |

---

## 7. Bottom line

The attention wedge is not "a better local AI tool" — it is **provable, independently verifiable evidence for private-AI actions**, compressed into a demo anyone can watch and a pack an assessor can check. The product already has most of the UI for that story (`src/components/Enterprise/ReceiptsPanel.tsx`, `src/components/Enterprise/CompliancePassportPanel.tsx`, `src/components/Enterprise/EvidenceTemplatesPanel.tsx`), but the marketing surface still leads with "put an open model to work in your repo" (`site/src/pages/Home.tsx:120`). Before buying attention, make the claim true at the infrastructure layer (§3.4), make the verifier a standalone artefact, and fix the commercial surface (§4.1). Then let five paid design partners supply the only numbers worth publishing.
