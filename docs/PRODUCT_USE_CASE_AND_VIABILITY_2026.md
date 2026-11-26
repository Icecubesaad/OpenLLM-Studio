# Product use cases and company viability (27 Nov 2026)

Evidence-based synthesis of three independent product reviews: market/AI-infra research, use-case/ICP analysis from the implemented code, and a critical viability review. Source code was read at commit `b03e7af`; all 1,376 unit tests and 14 E2E specs passed at that point.

## Verdict

**CONDITIONAL YES.** Useful now as a *paid design-partner wedge* for a narrow, high-pain scenario; **not yet** as a general "AI governance platform" or a category claim.

The credible core is the evidence engine: hash-chained Ed25519 signed receipts (default-on append-only ledger), Rust-enforced classification/egress refusal, a signed Compliance Passport with SBOM/TRACE, and an implemented intake → risk tier → sandbox/production key → passport workflow. The gap between story and buyer-ready product is still material: receipts do not bind actor/model/prompt, trust is self-attested by default, verification trusts the passport's own flag, E2E uses mocked IPC, and there is no customer or auditor acceptance.

## Why the market context is favourable but not decisive

- AI Act transparency duties began **2 Aug 2026** (fines to €15M/3%); high-risk obligations moved to **2 Dec 2027** (AI Omnibus). The 2026 buying trigger is AI inventory/transparency, not full high-risk audit packs. Sources: European Commission regulatory framework and Article 50 FAQ (updated Nov 2026).
- NTT DATA *2026 Global AI Report*: 51% call sovereign/private AI extremely important; 37% see competitive advantage; execution gap is widening.
- Flexential *2026 State of AI Infrastructure* (27 Oct 2026): cloud GPU deployment 30%→54% while cloud AI data storage 59%→26%; 96% report network-related AI performance issues; returns expected within a year fell 51%→36%. Placement evidence matters, but ROI scrutiny is rising.
- Verizon *2026 DBIR* (19 May 2026): frequent employee AI use 15%→45%; 67% on non-corporate accounts; shadow AI is the third most common non-malicious data-leakage activity. This is the strongest tailwind, and also the largest gap we do not cover (we cannot discover unconfigured SaaS/browser AI).
- AvePoint *State of AI 2026*: 86.9% delayed GenAI rollouts (~5.9 months) over data-security readiness; 86% delayed agent rollouts. Governance readiness, not model quality, is the bottleneck.
- Okta Agent SSO (GA Apr 2026) and IBM+Langfuse/Arize (12 Nov 2026) are folding agent identity and runtime evidence into platforms buyers already own. NHI inventory and runtime logs alone are no longer defensible wedges.

## Strongest company use cases (implemented features only)

1. **Prove sensitive data stayed local.** Buyer: CISO / security architect at a 200–5,000-person regulated firm whose engineers already run Ollama/LM Studio/vLLM. Trigger: customer security questionnaire or audit finding. Workflow: 7-stage setup → confidential classification (Tier 3 / 30-day SLA) → cloud route refused with signed denial → local inference → gateway key with scope/budget → passport + SBOM + TRACE + signed PDF → verify chain and export. Value: signed answer to "who used which model with which data" without replacing the inference stack.
2. **Turn a stalled AI pilot into a governed intake.** Buyer: Head of AI Governance / IT ops. Trigger: several unmanaged use cases, no owner or approval trail. Workflow: submit intake → risk tier → 5/15/30-day SLA → approved sandbox/production decision, each emitting a signed artifact. Value: an assessable trail from day one while the AvePoint-style delay is still being resolved.
3. **Accountability for coding agents in a regulated repo.** Buyer: platform/AI engineering lead facing a security gate on an agentic pilot. Workflow: plan → approval → diff → test receipts, plus JIT/NHI registry with owner and expiry. Value: attributable, tamper-checkable actions on a machine the vendor does not control.

## Persona value today

- **Most value: IT admin** — approves JIT requests with a signed decision, manages NHIs with expiry, reads access reviews and identity status.
- **Broadest workflow: platform engineer** — provider registration, discovery, deployment-bundle generation, fleet task queue, GPU pool scheduling (mostly read/generate only).
- **Well served:** business user (real intake + two working wizards) and developer (real gateway keys, budgets, usage).
- **Underserved: CISO** — only chain/signature status, two enforcement flags and a *static* code-inventory count; cannot answer the ungated-command or posture question. **Agent/NHI** is second: an admin inventory, not a usable identity, and gated behind `access:read`.

## Capability vs story gaps that block a broad sale

- Receipts at the routing gate carry `user_id=None`, `session_id=None`, `conversation_id=None`, `correlation_id=None`, no prompt hash and no model ID. The headline question is therefore **not** answered.
- No tool-call/approval receipts; `correlation_id` is only used in tests, not production callers.
- Signing key is device-generated and shipped inside the passport; verification accepts the passport's `audit_chain.valid` flag instead of re-verifying rows. No standalone verifier binary; no pinned external trust anchor by default.
- `open_ports: []` is hard-coded in the passport; posture fields are self-reported.
- Runtime evidence delivery is local-only; scheduled exports write files, with no SIEM/assessor destination and no pause/resume command.
- Browser admin bridge allowlists only 7 read-only commands; no central administration.
- Retention policy is setter-only (no read command); SSO UI offers OIDC only although Rust validates signed SAML; approved-MCP governance exists in Rust with no approval UI.
- Cluster telemetry command returns an empty vector; fleet is a local task queue, not an org-wide inventory.
- Two onboarding flows (3-step first run vs separate 7-stage setup) tell one story inconsistently; README still leads with "local workshop for open-source models".
- No customer logos, auditor acceptance, measured time-to-evidence, or working checkout/licensing (`ENFORCEMENT_LIVE=false`).

## Why local-first is the right architecture but the wrong product shape

Local generation of signed evidence is the defensible edge: a hyperscaler cannot produce a receipt for a developer's laptop running llama.cpp. But enterprise adoption in 2026 is a control-plane game (browser admin, central policy, fleet inventory, no-install evaluation, SSO/SCIM, procurement). The existing headless VPC host with admin bridge is the correct hedge. **Keep desktop as the evidence producer; ship a browser control plane.**

## The wedge to fund

**"Signed evidence pack for one regulated private-AI use case"**, sold to the Head of AI Governance / clinical or financial AI lead at a 1,000–5,000-person regulated company already running Ollama/vLLM plus a cloud provider. Make it pass/fail on a clean machine: synthetic PHI → classified confidential → cloud route refused with signed denial → local inference → scoped key → passport + SBOM + TRACE + signed PDF → independent verification.

Required before calling this product-ready (≈6–10 weeks):

1. Bind `GatewayAuth.id`, a prompt hash, model ID and a shared correlation ID into routing receipts; emit receipts for agent tool calls and approvals under that ID.
2. Standalone verifier CLI with an out-of-band pinned public key that re-verifies the ledger rather than trusting `audit_chain.valid`; publish the receipt schema.
3. Wire already-built intake/JIT/access-review/evidence-schedule commands into one first-run flow; embed the use-case registry in the passport.
4. Replace mocked E2E with real-backend acceptance; measure time-to-evidence; get one assessor to accept a pack.
5. Fix commercial surface (real checkout/licensing, Marketplace private offer, consistent positioning).

**STRONG YES requires:** identity-bound receipts, pinned trust anchor plus independent verifier, real-backend acceptance, and one auditor-accepted pack. Until then, pursue five paid design partners on the narrow wedge rather than the broad category claim.
