# OpenLLM Studio — B2B Layer Gap Assessment
## How far from production-level, including distributed GPU / shared compute

Date: 2026-06-29
Branch: `ver/B2B-Layer`
Source draft: "OpenLLM Studio Version 2.1 — B2B Layer Full Feature Draft, June 2026"

---

## TL;DR

| Question | Answer |
|---|---|
| Are the v2.1 draft B2B features built? | **~35%.** Skeletons exist for licensing, team host, compliance, admin UI — but no payment integration, no real inference sharing, no SSO, no air-gap build. |
| Does the current framework support **distributed GPU / shared compute** to power a whole company? | **No.** There is zero distributed-inference infrastructure. The draft itself doesn't even propose it — it proposes single-host LAN model serving, and even *that* is not wired to inference. |
| How far from a production-level B2B layer? | **Pro tier: ~3 weeks of work. Team tier: ~8-10 weeks. Enterprise: ~3-4 months. Distributed GPU compute: not in scope of v2.1 — it's a v3.0-scale effort (6-12 months).** |

The single most important finding: **the draft oversells what exists.** It repeatedly claims infrastructure "already exists" and is "just plumbing." In reality, the shared model registry stores *file paths*, not served inference; the team host has no `/v1/chat/completions` proxy; and the runtime manager is hard-bound to `127.0.0.1` with a single loaded model at a time.

---

## 1. What Actually Exists (mapped to the draft)

### 1.1 Licensing & Payments (Draft §2) — ~40% done

**Exists:**
- `license_manager.rs` (485 lines): Full `LicenseTier` enum (Free/Pro/Team/Enterprise), `Feature` enum (14 features), `require_feature()` gating, `check_usage()` monthly quota (3 agent sessions for Free), `get_feature_flags()` for frontend, offline grace period (14 days), seat limits (Team=25, Enterprise=9999), `licenses_v2` + `licenses` + `usage_counts` tables.
- `src/components/LicenseActivation.tsx`: License key entry UI.
- `src/components/UpgradeModal.tsx`, `PrioritySupportBadge.tsx`: Upgrade UX.

**Missing (load-bearing):**
- **No payment provider integration.** `license_manager.rs:235`: "payment integration via Whop comes later." `commands.rs:1708`: "Stores locally — payment integration via Whop planned." Key activation is a *local string-prefix check* (`PRO-`/`TEAM-`/`ENT-`) with zero server validation. Anyone can type `PRO-anything` and get Pro.
- No webhook handler for Lemon Squeezy / Paddle / Whop.
- No license key generation backend.
- No license status polling on a 24h cycle (there's `refresh_license()` but it only re-reads the local DB, never calls a remote API).
- Seat invite/revocation/transfer is entirely unimplemented — `seat_limit` is stored but never enforced at the seat level.

### 1.2 Pro Tier Features (Draft §3) — ~60% done (gating only, no enforcement depth)

**Exists:**
- Agent session counter (`usage_counts` table, `check_usage` in `license_manager.rs`).
- MCP server count gating (`max_active_mcp_servers()`).
- Cloud provider feature flag (`Feature::CloudProviders`).
- `gdpr_reporter.rs`, `hipaa_reporter.rs` exist as report generators.

**Missing:**
- Backend enforcement is *present* in `license_manager.rs` but **not consistently called**. The gating functions exist but I found no evidence in `coding_commands.rs` or `local_runtime.rs` that `require_feature()` / `check_usage()` is actually invoked before creating agent sessions or routing to cloud providers. The draft explicitly warns "Never enforce only on the frontend" — this needs an audit of every privileged code path.
- No "Pro Support" link implementation.
- GDPR/HIPAA reports exist but are not wired to a paywall.

### 1.3 Team Tier (Draft §4) — ~30% done, and the core premise is broken

**This is where the gap between the draft and reality is largest.**

#### Shared Model Registry (Draft §4.1) — BROKEN PREMISE

The draft states: *"one machine hosts the models... exposes a local HTTP endpoint that serves the OpenAI-compatible llama.cpp API... the existing local_runtime.rs already handles the OpenAI-compatible API surface — this is plumbing, not architecture."*

**This is false.** What actually exists:
- `team_host.rs` (592 lines): An axum server with routes for `/v1/models`, `/v1/models/publish`, `/v1/sessions`, `/v1/prompts`, `/v1/config`, `/v1/usage`, `/v1/validate_token`, `/v1/health`.
- The `shared_models` table stores `{id, name, path, published_by, published_at}` — **only file paths and metadata.**
- **There is NO `/v1/chat/completions` route on the team host.** It does not proxy inference. It does not run llama-server. It does not serve the OpenAI-compatible API.
- `local_runtime.rs:18`: `const DEFAULT_RUNTIME_PORT: u16 = 12434;` and inference URLs are hardcoded to `http://127.0.0.1:{port}` — localhost only. There is no code path that routes inference to a remote team host.
- `team_client.rs` (145 lines): Can fetch model *metadata* from the host (`fetch_models`), but there is **no `fetch_inference()` or chat proxy method.** A client connecting to the team host can *see* what models exist on the host machine, but cannot *run inference* against them.

**What this means:** The "shared model registry" as implemented is a catalog of file paths, not a shared compute endpoint. A team member would still need to download the multi-GB model file to their own machine and run llama-server locally. The core value proposition — "one machine hosts the models, everyone else connects over LAN" — is **not implemented for inference.** Only model *discovery* is shared; model *execution* is not.

To make the draft's claim true, you need:
1. The team host to actually run llama-server and expose `/v1/chat/completions` (currently it doesn't).
2. `local_runtime.rs` to support a `remote_host` mode that routes inference to `{host}/v1/chat/completions` instead of `127.0.0.1` (currently hardcoded to localhost).
3. A fallback mechanism (client falls back to local model if host unreachable) — does not exist.

#### Team Admin Dashboard (Draft §4.2) — UI exists, wiring partial

**Exists:**
- `src/components/TeamAdmin/` — 9 components: `TeamDashboard`, `TeamMembers`, `TeamModels`, `TeamPrompts`, `TeamSessions`, `TeamUsage`, `TeamAuditLog`, `TeamCompliance`, `TeamHostControl`.
- `src/pages/TeamAdminPage.tsx` — full page with tab navigation.
- `team_host.rs` `/v1/usage` endpoint returns session counts + model breakdown.
- `audit_logger.rs` (112 lines) — append-only audit event log with filtering.

**Missing:**
- Seat management UI calls backend that doesn't exist (no seat invite/revocation endpoints — `TeamMembers.tsx` is likely a shell).
- Settings enforcement (`/v1/config/push`) exists but is not consumed by clients at runtime — no code reads `disabled_features` and actually disables features locally.
- Compliance snapshot (one-click team-wide GDPR/HIPAA) is not wired.

#### Shared Prompt Library (Draft §4.3) — ~50% done

**Exists:** `prompt_library` table, `/v1/prompts` GET endpoint, `TeamPrompts.tsx`.
**Missing:** No POST/PUT endpoint to create/edit prompts (read-only), no version history, no permission levels, no MCP server bundles.

#### Shared Agent Sessions (Draft §4.4) — ~20% done

**Exists:** `/v1/sessions/share` endpoint, `/v1/sessions` list, `shared_sessions` table.
**Missing:** Session serialization is just a metadata pointer (`session_id`, `title`). No conversation history transfer, no workspace snapshot handoff, no context reconstruction, no permission model beyond hardcoded `"view"`.

#### Team License Management (Draft §4.5) — 0% done

Seat invite tokens, seat activation, seat revocation, seat transfer — **none of this exists.** `seat_limit` is stored in the license but there is no seat-token generation, no `/v1/seats` endpoint, no member-facing seat activation flow.

### 1.4 Enterprise Tier (Draft §5) — ~15% done

**Exists:**
- `compliance.rs` (94 lines): `ComplianceSuite` with `air_gapped_mode` AtomicBool flag, `record_network_call()`, `generate_data_residency_report()`.
- `audit_logger.rs`: Append-only event log.
- `gdpr_reporter.rs`, `hipaa_reporter.rs`: Report generators (95-106 lines each — likely thin).
- `Feature::Sso`, `Feature::AirGap` in the enum.

**Missing (all load-bearing):**
- **Air-gapped deployment:** The `air_gapped_mode` flag is a boolean that does nothing — nothing checks it. No build pipeline flag to disable external calls. No bundled llama.cpp + model pack installer. No offline MCP servers. No MDM/SCCM silent installer.
- **SSO:** Zero SAML/OIDC code. No identity provider integration. No token validation. No group-based licensing mapping. The `Feature::Sso` enum variant exists but no backend implements it.
- **Compliance packaging:** Reports exist as raw functions but are not exposed as a polished, customer-facing product. No custom report templates. No access control report (combining tables). No PDF generation.
- **IT Administration:** No silent installer, no config file deployment, no auto-update control, no proxy support, no GPO templates, no usage reporting API (the `/v1/usage` endpoint exists but is not IT-pollable in a structured way).
- **MDM support:** None.

---

## 2. The Real Question: Distributed GPU & Shared Compute

You asked specifically about *"distributed GPU hardwares and shared compute for models to power the whole companies."*

**This is not in the v2.1 draft at all, and it does not exist in the codebase.** The draft's "shared model registry" (§4.1) is the closest thing, but it is:
- Centralized (one host machine), not distributed.
- Metadata-only (file paths), not compute-sharing.
- Not wired to inference even for the single host.

### What "distributed GPU / shared compute for a company" actually requires

To power a whole company's LLM inference across distributed GPU hardware, you need an infrastructure layer that does not exist anywhere in this codebase:

| Capability | What it does | Current status |
|---|---|---|
| **Multi-node inference** | Run a single model across multiple GPU machines (tensor parallelism, pipeline parallelism, or RPC sharding via llama.cpp's `--rpc` mode) | **Not present.** `local_runtime.rs` spawns a single `llama-server` on `127.0.0.1`. |
| **Cluster scheduler** | Route inference requests to the best available GPU node based on load, VRAM, model affinity | **Not present.** No scheduler, no node registry, no load balancer. |
| **Node discovery & health** | Machines register their GPU resources; cluster knows who's alive, who's loaded, who has spare VRAM | **Not present.** Hardware detection (`hardware.rs`) is local-only. |
| **Model placement / sharding** | Decide which model lives on which node; shard large models across nodes | **Not present.** |
| **Inference proxy / gateway** | A gateway that accepts `/v1/chat/completions` and fans out to the right node | **The team host is the natural place for this but it has no chat route.** |
| **GPU resource negotiation** | Clients request N-layer model, system finds a node with enough VRAM | **Not present.** |
| **Failover & redundancy** | If a GPU node dies, requests reroute to another | **Not present.** |
| **Queueing / backpressure** | When all GPUs are busy, queue requests rather than OOM | **Not present.** |

### The architectural reality

`local_runtime.rs` is architected for **single-node, single-model, localhost-only** inference:
- Line 18: `const DEFAULT_RUNTIME_PORT: u16 = 12434;` — fixed port, localhost.
- `ActiveRuntime` struct holds one `Child` process, one `model_name`, one `port`.
- `state: Arc<Mutex<Option<ActiveRuntime>>>` — exactly one model loaded at a time.
- Inference URL is `format!("http://127.0.0.1:{}", active.port)` — hardcoded loopback.

There is no abstraction for "a model endpoint at a remote address." To support distributed compute, `RuntimeManager` would need to be refactored from "spawn and manage one local process" to "route to a fleet of endpoints," which is a fundamental architectural change, not plumbing.

### What the draft's §4.1 actually is vs. what you're asking for

| Draft §4.1 (Shared Model Registry) | What you're asking for (distributed GPU compute) |
|---|---|
| One machine hosts model files | Multiple machines contribute GPU compute |
| Others connect over LAN to *discover* models | Others connect to *run inference* on shared GPU pool |
| Each client still runs llama-server locally | Inference is served from the distributed pool |
| No GPU sharing — each client uses its own GPU | GPUs are pooled across the company |
| Centralized host | Distributed cluster |

**The draft does not propose distributed GPU compute. It proposes centralized LAN model hosting — and doesn't even implement the inference-serving half of that.**

---

## 3. Verdict: How Far Off Is Production?

### Production-level B2B layer (as described in the draft)

| Tier | Draft estimate | Realistic estimate | Status |
|---|---|---|---|
| **Pro** | Week 1-2 | 2-3 weeks | 60% — needs payment integration + enforcement audit. Gating logic exists but isn't called consistently. |
| **Team** | Weeks 3-10 | 8-10 weeks | 30% — shared inference is unimplemented (the core feature), seat management is 0%, admin dashboard UI exists but backend is thin. |
| **Enterprise** | Months 3-5 | 3-4 months | 15% — air-gap is a boolean flag that does nothing, SSO is zero, compliance reports are raw functions not products. |

### Distributed GPU / shared compute (your actual question)

**Not in the draft. Not in the codebase. Not achievable with the current framework without a major architectural effort.**

Realistic estimate to add true distributed GPU compute: **6-12 months** as a separate v3.0 workstream. This requires:
1. Refactoring `RuntimeManager` from local-process-manager to remote-endpoint-router.
2. Building a cluster coordinator (node registry, health checks, GPU inventory sharing).
3. Adding a multi-node inference layer (llama.cpp RPC mode, or a gateway that load-balances across single-node llama-server instances).
4. Building model placement and scheduling logic.
5. Adding failover, queueing, and backpressure.

### Is the current framework enough?

**For the v2.1 draft B2B layer:** The *skeleton* is enough — the pieces (license tiers, team host, audit, compliance, admin UI) exist as scaffolding. But the *load-bearing implementations* are missing: payment validation, inference sharing, seat management, SSO, air-gap builds. The framework is a good starting point but needs 8-10 weeks of focused Team-tier work and 3-4 months of Enterprise work to reach production.

**For distributed GPU / shared compute:** **No, the current framework is not enough.** The `RuntimeManager` is fundamentally single-node. There is no cluster layer, no scheduler, no inference gateway, no multi-node abstraction. This would be a new subsystem, not an extension of what exists.

---

## 4. Recommended Next Steps (prioritized)

### Immediate (makes the draft's claims true)
1. **Wire the team host to actually serve inference** — add `/v1/chat/completions` proxy route to `team_host.rs` that forwards to the local llama-server. This makes "shared model registry" real instead of a metadata catalog.
2. **Add remote-host mode to `local_runtime.rs`** — let inference URL be `http://{team_host_ip}:{port}/v1/chat/completions` instead of hardcoded `127.0.0.1`.
3. **Integrate a payment provider** (Whop/Lemon Squeezy) — replace the string-prefix license activation with real server validation.
4. **Audit every privileged code path** for `require_feature()` / `check_usage()` calls.

### Medium-term (Team tier to production)
5. Implement seat management (invite tokens, activation, revocation).
6. Wire settings enforcement (clients consume `disabled_features` at runtime).
7. Build shared prompt library write endpoints + versioning.
8. Implement shared session handoff with context reconstruction.

### Long-term (Enterprise + your distributed GPU vision)
9. Air-gap build pipeline (disable external calls, bundle binaries + models).
10. SSO (SAML 2.0 + OIDC).
11. **Distributed GPU compute layer** (v3.0 scope) — cluster coordinator, node discovery, inference gateway, multi-node sharding, scheduler.
