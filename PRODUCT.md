# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

All personas use the same product in role-scoped views: regulated-enterprise IT/security admins (CISO, GRC, IT admin), platform/AI engineers, developers working locally, business users, and non-human agent identities. **Confirmed by the user for this redesign** (answer: "all").

Typical situations in this wedge: one regulated private-AI use case on one GPU or a small team server — a confidential document to a local model — recorded as a signed evidence pack and handed to an assessor. Standing up a runtime/gateway and onboarding that use case from sandbox to production are in service of that one pack. "All personas" describes who reads the pack, not a broad governance platform claim.

## Product Purpose

OpenLLM Studio is a local-first private-AI evidence tool for **one regulated use case**. It runs alongside existing inference (llama.cpp, vLLM, SGLang, Ollama, AWS Bedrock/SageMaker, Azure, Vertex) and turns that use case's model calls, tool actions and routing decisions into hash-chained, signed receipts. A Compliance Passport bundles the receipt rows into a pack a reviewer can replay independently. Success = one named use case can answer "who used which model with which data, and can you prove it?" with a signed pack, without migrating the serving stack. It is not a general AI-governance platform.

**Source:** repository implementation and the user's product brief (inference confirmed in `src-tauri/src/`; positioning from `docs/OPENLLM_MARKET_READY_PRODUCT_PLAN.md`, used as product-history evidence only — not as visual authority).

## Positioning

**The signed evidence pack for one regulated private-AI use case.** Device-generated receipts, identity-bound at the model-call gate, and a verifier that replays the ledger with a pinned public key on a machine that never held the device key. The wedge is narrow on purpose: one scenario, one pack, one pass/fail gate ([`docs/WEDGE_ACCEPTANCE.md`](docs/WEDGE_ACCEPTANCE.md)).

One chain spanning device, on-prem and cloud is a **design-partner measurement target**, not a shipped claim. Neighbouring platforms produce policy documents or govern only traffic through their gateway; OpenLLM produces independently checkable proof for one use case.

**Inferred from confirmed code and research** (`docs/MARKET_ATTENTION_AND_E2E_COVERAGE_STUDY.md`), labelled as inference rather than user-stated fact.

## Operating Context

- Desktop app (Tauri 2 + React + TypeScript) with a Rust backend; browser/headless admin host also exists.
- Workflows: 7-stage first-run setup (`src/components/Onboarding/PrivateAiSetup.tsx`), use-case intake and risk tiering (5/15/30 business-day SLA), sandbox → production promotion, gateway key management, receipt inspection and tamper test, passport generation/verification, access reviews/JIT, fleet and GPU pool, evidence templates, scheduled evidence export.
- Environments: one local GPU/machine; small team server; company VPC/on-prem/cloud. Cross-environment single-chain continuity is measured with design partners, not asserted here.
- Evidence discipline: no "HIPAA certified" or invented metrics; research targets are labelled as targets, never shown as current values.

## Capabilities and Constraints

- Confirmed in code: signed receipts with actor/model/decision/correlation id at the model-call gate, append-only receipt triggers on by default, standalone verifier CLI with pinned anchor and independent ledger replay, egress enforcement in Rust, retention read command, SIEM webhook delivery with retry, admin write tier with a separate token, signed JSON/PDF passport, SBOM generation with a labelled placeholder on failure, TRACE mapping, gateway with per-client keys/scopes/budgets, provider adapters, data-classification routing, RBAC, OIDC+PKCE+JWKS, signed SAML with claim-scope checks, SCIM 2.0, approved MCP registry, fleet tasks, GPU pool, usage attestation, vertical starter kits, metrics dashboard, persona views, scheduled evidence export. See [`docs/RECEIPT_AND_PASSPORT_SCHEMA.md`](docs/RECEIPT_AND_PASSPORT_SCHEMA.md).
- Local demo preview uses the process-env override `OPENLLM_DEV_TIER`; shipped builds use signed keys.
- Full test suite is green at the start of this redesign: 616 Rust lib tests, all integration suites, 1355 Vitest tests, 14/14 Wdio specs.
- Open decisions: design system is being replaced in this run; `docs/DESIGN.md` is explicitly out of scope and must not be consulted.

## Brand Commitments

- Product name: **OpenLLM Studio**.
- Honest language: produce evidence, never claim certification. Research figures are labelled as research.
- No existing visual direction is binding; the user requested new colours, new typography and new layouts.
- The user confirmed all personas and this priority order: **proof → speed to first value → operational calm**.

## Evidence on Hand

- Real product surfaces in `src/components/`: 12 ADOPT panels, 7 persona views, metrics dashboard, onboarding wizard.
- Verified backend commands in `src-tauri/src/`.
- Research studies in `docs/PRIVATE_AI_GAP_AUDIT.md` and `docs/MARKET_ATTENTION_AND_E2E_COVERAGE_STUDY.md` (product research, not visual references).
- No customer logos, testimonials or case studies exist — future work must not invent them.

## Product Principles

1. Proof over claim — every governance assertion has verifiable evidence behind it.
2. Integrate, don't migrate — the product works with infrastructure the customer already runs.
3. Progressive disclosure — one machine, small team and enterprise share a system; complexity appears by role and need.
4. Baseline before build — capture the pre-state before issuing a production key so ROI and evidence time are provable.
5. Named artifacts at every gate — each onboarding stage emits a file or receipt the next stage consumes.

## Accessibility & Inclusion

Role-scoped, keyboard-operable interfaces; focus-visible on every control; reduced-motion support; contrast at least 4.5:1 for body text; ≥44px touch targets in onboarding; no reliance on colour alone for status.

_Inferences in this record are labelled. No visual-world decisions are recorded here._
