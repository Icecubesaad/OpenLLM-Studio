# OpenLLM Studio — B2B Production Audit & Ship Plan

**Document type:** Full production audit + implementation + test + launch plan  
**Product target:** Next-generation B2B software for company-hosted local LLMs  
**Audience:** Founders, eng, QA, security, GTM  
**Status of codebase (baseline):** Mid-stage B2B scaffold — Team host, admin UI, licensing, cluster registry/RPC flags exist (especially under `zcode` / `ver/B2B-Layer`); **not yet** a full multi-tenant inference gateway + fleets-proven multi-GPU product  
**Success definition:** After every gate in this document is **green**, you ship a paid Team (then Enterprise) SKU that companies can host on their own GPUs (workstations, multi-GPU boxes, rented CUDA hosts) and employees use through OpenLLM Studio with **smooth, reliable performance**.

**Related docs:**
- `docs/MONETIZATION_V3.md` — pricing / Pro–Team wedge  
- `docs/version-roadmap/v3.3-team-enterprise-plugin-mobile.md` — long-horizon enterprise vision  
- `docs/PRODUCTION_RELEASE_PLAN.md` — macOS/Linux packaging, signing, notarization  
- `grok-nvidia-workstations-local-llm.md` — DGX Spark / NVIDIA workstation platform gaps  
- `zcode/.kimchi/docs/B2B-LAYER-GAP-ASSESSMENT.md` — historical gap analysis  
- `zcode/.kimchi/docs/distributed-gpu-plan-july-2026.md` — cluster architecture direction  
- `zcode/.kimchi/docs/B2B-launch-readiness-audit.md` — gating/license integrity snapshot  
- `archive/SUBSCRIPTION_GATING.md` — temporary free-all mode notes  

---

## 0. Executive summary

### 0.1 What “next big B2B” means here

OpenLLM Studio wins B2B if it is the default way a company says:

> “Our models, our hardware (or our rented GPUs), our policies — every employee gets ChatGPT-class UX without data leaving our perimeter.”

That requires **five product pillars**, not just a desktop app:

| Pillar | Customer value | Ship bar |
|--------|----------------|----------|
| **P1 — Secure team host** | One (or few) GPU machines serve the company | OpenAI-compatible inference + auth + quotas |
| **P2 — Employee client** | Laptops connect; no multi-GB model on every desk | Remote mode default when joined to team |
| **P3 — Cluster / multi-GPU** | Pool VRAM; scale tok/s and capacity | Proven on ≥2 machines / multi-GPU, failover |
| **P4 — Trust & compliance** | IT will buy | SSO, audit, RBAC, air-gap option, license integrity |
| **P5 — Business system** | You get paid and support customers | Billing, seats, onboarding, SLA runbooks |

### 0.2 Current honest readiness (pre-plan)

| Area | Approx. readiness | Blocker for “full B2B ship” |
|------|-------------------|------------------------------|
| Solo / Pro desktop | High | Monetization re-enable, polish |
| Team metadata host (models/sessions/config) | Medium | No company-wide **inference** path as default product |
| Shared inference gateway | Low–medium | Need `/v1/chat/completions` + client remote routing everywhere |
| Multi-GPU / RPC cluster | Low–medium (scaffold) | Deploy, sync, queue, failover, security hard defaults |
| Enterprise SSO / air-gap / MDM | Low–medium | Depth + packaging |
| CI, typed FE, e2e green | Medium–low | Release pipeline must be green |
| High-end HW (DGX Spark ARM, cloud rentals) | Low | Platform binaries + worker agent |

### 0.3 After this plan is implemented

You may ship when **Ship Gates G0–G12** (Section 11) are all **PASS**, design partners complete **UAT** (Section 9), and **Go/No-Go** (Section 12) is signed.

**Recommended first GA SKU:** **Team** (LAN/VPN single host or small cluster)  
**Second SKU (90 days later):** **Enterprise** (SSO, air-gap build, advanced audit, CSM playbooks)  
**Do not claim on day-1 GA:** “Works on every DGX Spark out of the box” or “unlimited multi-region GPU mesh” unless those gates pass.

---

## 1. Scope, trees, and merge discipline

### 1.1 Source of truth

Today risk is **fragmentation**:

| Location | Role | Problem |
|----------|------|---------|
| Repo root / `opencode-parity` | Active agent UX work | Missing some B2B modules present in `zcode` |
| `zcode/` | Dense B2B + cluster + SSO/IT | Nested paid tree; not cleanly unified |
| `ver/B2B-Layer` | Historical B2B advance | Diverged from `opencode-parity` |
| `paid/*` remotes | Paid product remote | Must be the only release remote for B2B |

### 1.2 Merge plan (do this first — week 0)

1. **Pick one release branch:** `paid/release/b2b-ga` (or `paid/main` after freeze).  
2. **Inventory unique files** in `zcode` not in root:  
   `cluster.rs`, `cluster_commands.rs`, `cluster_tls.rs`, `sso.rs`, `it_admin.rs`, `audit_logger.rs`, `secure_key_storage.rs`, `metrics_aggregator.rs`, `prefix_cache.rs`, `tuner.rs`, expanded `team_host.rs` / `local_runtime.rs` / `license_manager.rs`.  
3. **Three-way merge:** `opencode-parity` (UX) + `ver/B2B-Layer` + `zcode` disk delta.  
4. **Delete or demote nested `zcode` as a second full tree** after merge — single tree only.  
5. **CI required** on every PR: Rust lib tests + vitest unit + `tsc --noEmit` + smoke e2e.  
6. **Feature flags:** `team_host`, `cluster_rpc`, `remote_inference`, `sso`, `air_gap` — ship with flags default on for Team builds, off for Free OSS if needed.

**Exit criteria (G0):** One branch builds; one installer; no “which tree has cluster?” confusion.

---

## 2. Architecture target (what you are building)

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Employee clients (OpenLLM Studio)                                         │
│  Chat · Agent · Settings · Team join (token / SSO)                        │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ HTTPS / LAN TLS (Bearer seat token)
                                ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Team Host / Control Plane (OpenLLM host mode or headless)                 │
│  Auth · RBAC · Seats · Quotas · Audit · Policy · Usage · Model catalog    │
│  OpenAI-compatible: /v1/models · /v1/chat/completions · /v1/embeddings*   │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │
                                ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Cluster Runtime Manager                                                   │
│  Inventory · Health · Placement · Queue · RPC flags · Prefix cache        │
└───────┬───────────────────────────────┬──────────────────────────────────┘
        │                               │
        ▼                               ▼
┌───────────────────┐         ┌───────────────────┐
│ llama-server head │──RPC──▶ │ rpc-server workers│  (multi-GPU / multi-box)
│ (coord + local)   │         │ CUDA/Metal/Vulkan │
└───────────────────┘         └───────────────────┘
```

### 2.1 Non-negotiable product rules

1. **Inference is the product** — catalog of file paths is not Team.  
2. **Backend enforces every paid feature** — frontend hide is UX only.  
3. **Default-secure** — no unauthenticated RPC; no open `0.0.0.0` without token; TLS or VPN documented.  
4. **Graceful degradation** — host down → clear client error + optional local fallback (policy-controlled).  
5. **Observable** — every request has request-id; host exposes metrics; admin sees queue depth & VRAM.  
6. **Cross-platform truth** — Windows + macOS + Linux clients; host primarily Linux/Windows GPU boxes first.

---

## 3. Production implementation workstreams

Complete these in order. Do not open Enterprise marketing until WS-A–WS-D are done.

### WS-A — Shared inference gateway (Team MVP core)

| ID | Work item | Done when |
|----|-----------|-----------|
| A1 | Team host exposes **`POST /v1/chat/completions`** (stream + non-stream) proxying to local `llama-server` | Curl against host returns tokens; SSE works |
| A2 | Team host **`GET /v1/models`** lists **loaded / allowed** models, not only registry paths | Clients can select real IDs |
| A3 | Optional **`POST /v1/embeddings`** if you advertise RAG | Same auth model |
| A4 | Auth: Bearer seat/session token; rotate host bootstrap token; revoke seats | Unauthorized → 401 |
| A5 | Rate limits + concurrent request caps per seat and global | One heavy user cannot starve team |
| A6 | Request queue with fair scheduling (optional priority for admins) | Backpressure with 429 + Retry-After |
| A7 | Usage metering: tokens in/out, model, seat, latency, errors → SQLite + export | Admin Usage tab matches reality |
| A8 | Audit every admin + inference metadata (not necessarily full prompt body by default; enterprise flag to store prompts) | Compliance export works |
| A9 | Health: `/v1/health` includes version, queue, loaded models, GPU free | Orchestrators / clients can probe |

**Code touchpoints:** `team_host.rs`, `local_runtime.rs`, `team_client.rs`, Team Admin UI, agent + chat runners.

### WS-B — Employee client remote mode

| ID | Work item | Done when |
|----|-----------|-----------|
| B1 | Join team: host URL + token (and later SSO) | Connection status reliable |
| B2 | Chat path always uses remote base URL when joined | No silent localhost |
| B3 | Agent / coding path same base URL + same auth | Agent works over host |
| B4 | Model picker shows host models | Empty state if host offline |
| B5 | Policy: `force_local_only` vs `force_remote_only` enforced client **and** server | Cannot bypass with DevTools |
| B6 | Offline UX: clear banner, retry, last-error | No infinite spinners |
| B7 | Hybrid mode (optional Pro): light local + heavy remote | Documented; feature-flagged |

### WS-C — Single-host multi-user performance (before multi-machine)

| ID | Work item | Done when |
|----|-----------|-----------|
| C1 | llama-server flags: `--parallel N`, cont-batching, flash-attn, KV cache types | Benchmarked defaults per VRAM class |
| C2 | Context budgets per seat (max `num_ctx`) | Admin-configurable |
| C3 | Model load/unload API + “warm models” list | Cold start < policy SLA |
| C4 | Prompt / prefix cache for agent loops | Measurable TTFT drop on turn 2+ |
| C5 | Hardware profiles: 12GB / 24GB / 48GB+ / multi-GPU single box | Auto-recommended flags |
| C6 | Memory safety: refuse load if free VRAM insufficient | No silent OOM kill loops |

### WS-D — Cluster / multi-GPU pooling (B2B differentiator)

| ID | Work item | Done when |
|----|-----------|-----------|
| D1 | Worker lifecycle: install/start/stop `rpc-server` with auth | Documented 15-min setup |
| D2 | Manual add node + mDNS discovery (Team) | Both paths tested |
| D3 | `local_runtime` always passes correct `--rpc` / TLS material | Integration tests |
| D4 | Model placement + **actual model file sync** (not plan-only) | Worker has weights before route |
| D5 | Router: prefer loaded model → free VRAM → health | Unit + integration tests |
| D6 | Failover: drop dead node mid-session → next request reroutes | Chaos test pass |
| D7 | Single-node multi-GPU: `--split-mode layer`, tensor-split, main-gpu | Bench on 2× consumer GPUs |
| D8 | Metrics aggregator UI: tok/s, VRAM, queue, node status | Admin can debug without logs |
| D9 | Security default: RPC bind LAN, token required, TLS optional-but-recommended; WireGuard guide | Security checklist green |

### WS-E — Licensing, seats, monetization

| ID | Work item | Done when |
|----|-----------|-----------|
| E1 | Re-enable subscription gating intentionally (remove “all free” temporary mode) | Free cannot call Team cmds |
| E2 | Whop (or chosen provider) **required** in production builds | Prefix-only keys disabled in prod |
| E3 | Offline grace documented (e.g. 14 days) + revalidate cadence | Tests for both paths |
| E4 | Seat invite / activate / revoke / transfer | Seat limit enforced hard |
| E5 | License row tamper-evidence (HMAC whole row or signed blob) | Offline tamper test |
| E6 | Checkout URL + upgrade UX + failed payment states | Manual + automated smoke |
| E7 | Enterprise offline license file (air-gapped activation) | ENT-only path tested |

### WS-F — Identity, RBAC, compliance

| ID | Work item | Done when |
|----|-----------|-----------|
| F1 | Roles: Owner, Admin, Member, Viewer | Permissions matrix tested |
| F2 | OIDC SSO (Okta / Entra / Google) for Enterprise | Design partner login works |
| F3 | SAML if promised — or explicitly “OIDC first” in marketing | No false claims |
| F4 | Audit log immutable append + export (JSON/CSV) | SIEM webhook optional |
| F5 | GDPR export / delete user data across tables | Right-to-erasure test |
| F6 | Air-gap mode: block non-allowlisted egress | Network test |
| F7 | Compliance report packages (SOC2 evidence pack lite) | Generates without crash |

### WS-G — Security hardening (B2B purchase order blocker)

| ID | Work item | Done when |
|----|-----------|-----------|
| G1 | Threat model document (host, client, RPC, license) | Reviewed |
| G2 | Dependency audit (npm + cargo) + pinned SBOM | CI job |
| G3 | Path sandbox remains hard for agent tools | Existing policy tests expand |
| G4 | Secret storage only OS keychain / secure storage | No plaintext API keys in SQLite |
| G5 | CORS not `permissive` in production team host | Explicit origins or LAN mode |
| G6 | Rate limit brute-force on tokens | Lockout / backoff |
| G7 | Penetration checklist (Section 8.4) | Findings closed or accepted |
| G8 | Supply chain: signed installers, checksums, update channel | Matches PRODUCTION_RELEASE_PLAN |

### WS-H — Platform packaging & high-end hardware

| ID | Work item | Done when |
|----|-----------|-----------|
| H1 | Windows x64 + NVIDIA CUDA installers first-class | CI artifacts |
| H2 | Linux x64 GPU host package (deb/AppImage or docker compose for headless host) | Host installs in <30 min |
| H3 | macOS signed/notarized client | PRODUCTION_RELEASE_PLAN complete |
| H4 | Auto-update (Tauri updater) with signature verify | Staged rollout |
| H5 | **DGX Spark / ARM64** as Phase-2 SKU: aarch64 app + sm_121 binaries + unified memory | Separate gate |
| H6 | **Rented GPU worker** guide (GCP/AWS): open ports, auth, WireGuard, model cache | Runbook + video |
| H7 | Headless host mode (no GUI) for servers | systemd / Windows service |

### WS-I — Reliability, observability, supportability

| ID | Work item | Done when |
|----|-----------|-----------|
| I1 | Structured logs with request-id | Support can correlate |
| I2 | Crash reports opt-in (Pro+) vs air-gap off | Policy-respecting |
| I3 | In-app diagnostics pack (versions, GPU, host latency) | One-click export |
| I4 | Runbooks: host down, OOM, slow tok/s, seat full, license fail | Support folder |
| I5 | Status page + known issues for GA | Public URL |

### WS-J — Product, GTM, and “next big B2B” motion

| ID | Work item | Done when |
|----|-----------|-----------|
| J1 | Positioning: “Company-hosted AI workspace” not “another chat UI” | Website + sales deck |
| J2 | 3 vertical playbooks: software eng team, legal/privacy, ops/IT | One-pagers |
| J3 | Design partner program (5–10 teams from 300 users) | Written success criteria |
| J4 | Pricing: seat-based Team + Enterprise ACV | Consistent with MONETIZATION_V3 |
| J5 | Onboarding: 30-minute “first token on host” wizard | Time-to-value measured |
| J6 | Competitive matrix vs LM Studio Team, Ollama enterprise stories, private GPT | Sales enablement |
| J7 | Security questionnaire pack (SIG Lite / CAIQ lite answers) | Shared with buyers |
| J8 | SLA definitions: best-effort Team vs Enterprise support hours | Contract template |

---

## 4. Detailed test strategy (how you test before shipping)

Testing is **layered**. Shipping without every layer green is how B2B products die in the first enterprise POC.

### 4.1 Test pyramid

```
                    ┌─────────────────┐
                    │  Design partner │  real companies, 2–4 weeks
                    │  UAT / pilots   │
                ┌───┴─────────────────┴───┐
                │  Load / soak / chaos    │  multi-user GPU stress
            ┌───┴─────────────────────────┴───┐
            │  E2E (desktop + host + clients) │
        ┌───┴─────────────────────────────────┴───┐
        │  Integration (Rust + HTTP + llama mock) │
    ┌───┴─────────────────────────────────────────┴───┐
    │  Unit (router, license, policy, queue, RBAC)    │
    └─────────────────────────────────────────────────┘
```

### 4.2 Environment matrix (must cover)

| Env ID | Hardware | OS | Role |
|--------|----------|-----|------|
| E-DEV | Any laptop CPU | Win/Mac | Unit + mock inference |
| E-1GPU | 1× RTX 3090/4090/50xx class | Windows or Linux | Single-host multi-user |
| E-2GPU | 2× GPU same machine | Linux preferred | split-mode layer |
| E-2BOX | 2 machines on LAN | Mix Win+Linux if possible | RPC cluster |
| E-VPN | Host in DC / cloud GPU, clients remote | WireGuard/Tailscale | “rented GPU” story |
| E-MAC | Apple Silicon client | macOS | Client-only remote mode |
| E-AIR | No internet | Linux host + client | Air-gap ENT |

**Minimum for GA Team:** E-DEV + E-1GPU + E-2BOX + E-MAC client + E-VPN one successful pilot.  
**Minimum for Enterprise claim:** + E-AIR + SSO on real IdP.

### 4.3 Continuous automation (CI)

| Suite | Command (illustrative) | Gate |
|-------|------------------------|------|
| Rust unit/integration | `cargo test --lib` in `src-tauri` | Must be 0 fail |
| Cluster/license/gating | Existing `command_gating_tests` + new gateway tests | Must expand coverage |
| Frontend unit | `npx vitest run` (not full WDIO in CI unless headed runners exist) | 0 fail on unit projects |
| Typecheck | `npx tsc --noEmit` | **0 errors** before GA |
| Lint | project standard | 0 new high |
| Security | `cargo audit` / `npm audit` policy | No critical unfixed |
| Artifact smoke | Installer builds on CI | Upload checksums |

**Rule:** `tsc` and Rust tests red = **release blocked**. Fix pre-existing TS debt as workstream **WS-K** (Section 4.10).

### 4.4 Unit tests (write these if missing)

| Module | Cases |
|--------|-------|
| `ClusterRouter` | Prefers loaded model; prefers free VRAM; ignores Offline/Busy; empty → None |
| License | Free rejected for Team cmds; seat limit; tamper hash; Whop mock 200/401/timeout → grace |
| Team host auth | Missing Bearer 401; wrong token 401; public health OK |
| Queue / quota | Seat over limit 429; global cap; fairness across seats |
| Policy | Path escape rejected; air-gap blocks URL |
| RBAC | Viewer cannot invite; Admin can; Member cannot push enforcement |
| Remote URL builder | Never falls back to 127.0.0.1 when remote mode forced |

### 4.5 Integration tests (local, no real GPU required if mocked)

1. **Mock llama-server** (tiny HTTP server returning OpenAI stream chunks).  
2. Start team host against mock.  
3. Client `TeamClient` chat completion stream reassembles correctly.  
4. Publish model metadata + list.  
5. Enforcement config push → client applies.  
6. Invite seat → activate → revoke → old token fails.  
7. Cluster registry add node with dead TCP → router skips.  

### 4.6 Hardware integration tests (manual + scripted)

Use a fixed **model set** so results are comparable:

| Model class | Example | Purpose |
|-------------|---------|---------|
| Tiny | 1–3B Q4 | CI-ish on weak GPU |
| Workhorse | 7–14B Q4_K_M | Default team coding |
| Heavy | 32B+ or MoE | Capacity / offload |

**Scripted metrics to capture (JSON log):**

- Time to first token (TTFT)  
- Tokens/sec decode  
- Peak VRAM  
- Error rate  
- p50/p95 latency for short prompts  
- Concurrent users N = 1, 2, 4, 8, 16  

### 4.7 Multi-user load test protocol (required before ship)

**Goal:** Prove “smooth performance” under realistic concurrency, not single-chat demos.

#### Setup

1. Host: E-1GPU with workhorse model loaded.  
2. Clients: N scripted clients (can be `curl`/k6/custom Node hitting `/v1/chat/completions`).  
3. Mix: 70% short chat (≤512 out), 20% medium (2k out), 10% agent-like multi-turn with tools disabled first.

#### Scenarios

| Scenario | N concurrent | Duration | Pass criteria |
|----------|--------------|----------|---------------|
| S1 Smoke | 2 | 10 min | 0 errors, TTFT p95 < 3s (GPU-class dependent — record baseline) |
| S2 Small team | 8 | 30 min | Error rate < 1%, no host crash, queue drains |
| S3 Peak | 16 | 30 min | Error rate < 2%, 429s only under documented cap, no OOM death loop |
| S4 Soak | 4 | **8 hours** | No memory leak >20% RSS growth; no ghost processes |
| S5 Agent storm | 4 agent sessions | 1 hour | Tool path stable; no orphan chats; cancel works |
| S6 Fail host restart | mid-load restart host | — | Clients recover with clear UX < 60s after host up |

**Document absolute numbers** for your reference GPU in `docs/perf/baselines/<gpu>-<model>.json`.  
“Smooth” is **relative to baseline + no UX freezes**, not “as fast as GPT-4o cloud.”

### 4.8 Multi-GPU / cluster test protocol

| Test | Steps | Pass |
|------|-------|------|
| C-RPC-1 | 2-box RPC, one model split or remote layers | Completion succeeds; tok/s logged |
| C-RPC-2 | Kill worker mid-load | Next request fails closed then reroutes or clear error; no hang forever |
| C-RPC-3 | Wrong auth token | Connection refused / auth fail |
| C-RPC-4 | Model not on worker | Sync path runs or explicit error “model not present” |
| C-RPC-5 | Heterogeneous backends (if claimed) | CUDA+Vulkan path documented or explicitly unsupported in GA |
| C-MGPU-1 | 2 GPUs one box layer split | Larger model loads that single GPU cannot |
| C-MGPU-2 | Tensor split experimental | **Not required for GA** unless marketed |

### 4.9 Security test protocol

| Test | How | Pass |
|------|-----|------|
| SEC-1 Unauth inference | Call completions without token | 401 |
| SEC-2 Token leak | Rotate bootstrap token; old fails | OK |
| SEC-3 Path traversal | Agent write outside workspace | Denied |
| SEC-4 SSRF / air-gap | Air-gap on; fetch public URL | Blocked |
| SEC-5 License bypass | Edit SQLite tier without key | Free or reject |
| SEC-6 RPC exposure | Port scan from non-LAN if bind restricted | Not reachable |
| SEC-7 Dependency CVE | Audit tools | No critical open |
| SEC-8 Secrets in logs | Grep logs for API keys / tokens | None |
| SEC-9 CORS | Browser from random origin | Not allowed in prod config |
| SEC-10 Malicious model path | Publish path to sensitive file | Host does not serve arbitrary FS as weights without checks |

Optional but high-status for “big B2B”: third-party pentest before Enterprise GA.

### 4.10 Quality debt gate (WS-K)

From prior audits: TypeScript project errors and flaky e2e block a professional release.

| Task | Pass |
|------|------|
| Drive `tsc --noEmit` to **0** | CI green |
| Isolate WDIO e2e from unit `npm test` | Unit always green in CI |
| Fix TeamAdmin component test mocks | Vitest green |
| Golden-path Playwright/Webdriver smoke: install → activate license → start host → second client chat | Nightly |

### 4.11 Manual QA checklist (human, every RC)

Printable / Notion-friendly:

#### License & tiers

- [ ] Free: Team Admin hidden; start_team_host command fails with upgrade error  
- [ ] Pro: cloud providers OK; team host fails  
- [ ] Team: host starts; invite seat up to limit; +1 seat rejected  
- [ ] Enterprise: SSO config visible; air-gap toggle works  
- [ ] Offline grace: disconnect network; still works until grace ends  
- [ ] Invalid key: clear error; no crash  

#### Team host golden path (two machines)

1. Machine A (GPU): install, activate Team license, download workhorse model, load model, start host, copy join token.  
2. Machine B (laptop): install, join team, **do not** download model.  
3. On B: open chat, select host model, stream a 200-token answer.  
4. On B: run short agent task (read file in workspace).  
5. On A admin: usage increments; audit shows join + inference metadata.  
6. Stop host on A: B shows clear offline state.  
7. Start host: B reconnects without reinstall.  

#### Cluster golden path

1. Register worker on second GPU machine with token.  
2. Health green in Cluster UI.  
3. Load model requiring pooled VRAM **or** route to worker.  
4. Inference succeeds; metrics show both nodes.  
5. Stop worker service: UI shows Offline; no infinite hang.  

#### UX polish (B2B buyers feel this)

- [ ] No default screen flash while loading  
- [ ] Session switch spinner correct  
- [ ] Errors actionable (“Host unreachable — check VPN”)  
- [ ] First-run wizard ≤ 30 minutes to first remote token  

### 4.12 Acceptance test suite (formal AT for release)

Store as `docs/b2b-acceptance/` or TestRail later. Each AT has ID, steps, expected, owner.

| AT ID | Title | Priority |
|-------|-------|----------|
| AT-INF-001 | Remote streaming chat | P0 |
| AT-INF-002 | Concurrent 8-user load | P0 |
| AT-INF-003 | Cancel in-flight generation | P0 |
| AT-AGT-001 | Agent tools over remote host | P0 |
| AT-AUTH-001 | Seat revoke kills access | P0 |
| AT-AUTH-002 | Wrong token denied | P0 |
| AT-ADM-001 | Usage report accuracy ±5% | P1 |
| AT-ADM-002 | Enforcement disables cloud on clients | P1 |
| AT-CLU-001 | Two-node RPC success | P1 |
| AT-CLU-002 | Worker death recovery | P1 |
| AT-SEC-001 | Air-gap blocks egress | P1 (ENT) |
| AT-SEC-002 | License tamper resistance | P0 |
| AT-PKG-001 | Clean install Windows | P0 |
| AT-PKG-002 | Clean install macOS notarized | P0 |
| AT-PKG-003 | Linux host headless | P1 |
| AT-PERF-001 | Soak 8h | P0 |
| AT-SSO-001 | OIDC login ENT | P1 (ENT GA) |

**Ship rule:** All **P0** ATs pass on RC build. **P1** pass or explicitly waived with risk owner signature.

---

## 5. Performance & capacity planning (so companies trust you)

### 5.1 Capacity model (publish to customers)

Provide a simple calculator in docs:

```
Concurrent interactive users ≈ f(GPU VRAM, model size, ctx, parallel slots)
```

Example guidance (tune with your benches; do not ship fake numbers):

| Host | Model | Suggested concurrent interactive | Notes |
|------|-------|-----------------------------------|-------|
| 24GB | 14B Q4 | 2–6 | Depends on ctx |
| 48GB | 32B Q4 | 2–8 | |
| 2×24GB RPC | 70B Q4 split | 1–4 | Higher TTFT possible |
| Cloud A100 40GB | 32B–70B | 4–12 with batching | VPN latency matters |

### 5.2 SLOs (internal, then optional customer)

| Metric | Team GA target (internal) |
|--------|---------------------------|
| Host availability (pilot) | 99% weekly |
| Failed inference rate | < 1% under S2 load |
| p95 TTFT short prompt | Recorded baseline +20% max regression between RCs |
| Support first response | < 1 business day Team |

### 5.3 Performance regression gate

- Store baselines in git.  
- On every RC, re-run S1–S3 on **same** E-1GPU reference machine.  
- Fail RC if tok/s or TTFT regresses >20% without explanation.

---

## 6. Security & compliance production audit

### 6.1 Audit checklist (complete before GA)

- [ ] Data flow diagram (prompts, embeddings, models, telemetry)  
- [ ] Data residency statement (all local vs optional crash reports)  
- [ ] Encryption in transit (TLS/VPN for non-LAN)  
- [ ] Encryption at rest (disk encryption guidance; DB secrets)  
- [ ] Access control matrix  
- [ ] Logging / retention defaults  
- [ ] Vulnerability disclosure policy (SECURITY.md live)  
- [ ] Dependency SBOM published for Enterprise  
- [ ] Incident response runbook (key leak, host compromise)  

### 6.2 What you can claim after gates

| Claim | Requires |
|-------|----------|
| “Runs fully on your hardware” | E-AIR + no mandatory cloud for inference |
| “SSO” | AT-SSO-001 on real IdP |
| “SOC2” | **Do not claim** until real audit — offer “SOC2-ready controls” only if true |
| “HIPAA” | BAA + real controls; reporters alone ≠ HIPAA |

---

## 7. Reliability & chaos engineering

Run before GA on staging cluster:

| Chaos | Expectation |
|-------|-------------|
| Kill llama-server process | Host restarts or marks unhealthy; clients error cleanly |
| Fill disk | Model load fails with clear message |
| Network partition client↔host | Timeout + banner |
| Clock skew | License validation still sane |
| Rapid session switch | No orphan agent tasks (known past bug class) |
| Double start host | Second bind fails gracefully |

---

## 8. Release engineering

### 8.1 Versioning

- `2.x.0-team-ga` — first Team GA  
- Semver: breaking host API bumps major or version negotiation header `X-OpenLLM-Host-Version`

### 8.2 Channels

| Channel | Who | Stability |
|---------|-----|-----------|
| nightly | Internal | Broken OK |
| beta | Design partners | Feature complete |
| stable | Paying Team | Gates green |

### 8.3 Release candidate process

1. Freeze features (bugfix only).  
2. Build RC.N signed artifacts.  
3. Run full AT P0 + load S1–S4 + security SEC-* .  
4. 48h dogfood on your own company workspace.  
5. Partner pilot week.  
6. GA tag + changelog + migration notes.

### 8.4 Rollback

- Previous stable installer always downloadable.  
- Host API backward compatible for N-1 client.  
- DB migrations reversible or forward-fix documented.

---

## 9. Design partner / UAT program (real-world proof)

### 9.1 Recruit 5–10 teams from the ~300 user base

**Ideal profile:**  
- 5–50 employees  
- Already care about data privacy  
- Have ≥1 gaming/workstation GPU or willingness to rent one GPU for 30 days  

### 9.2 Pilot success criteria (per partner)

| Metric | Target |
|--------|--------|
| Time to first remote token | < 1 hour with your help; < 30 min unassisted by end of pilot |
| Weekly active employees on host | ≥ 5 |
| CSAT / NPS question | “Would miss this if removed” ≥ 40% yes |
| Sev-1 bugs | 0 open at pilot end |
| Willing case study | ≥ 2 partners |

### 9.3 Pilot test script (partner-facing)

1. Install host on GPU machine.  
2. Join 3 laptops.  
3. Day 1–2: chat only.  
4. Day 3–5: agent on a sample repo.  
5. Day 6–10: real team workflow.  
6. Exit interview: performance, trust, missing admin features.

---

## 10. Phased timeline (implementation + audit)

Adjust staffing; assumes 2–4 eng.

| Phase | Duration | Focus | Exit |
|-------|----------|-------|------|
| **0** | 1 week | Merge trees, CI green start, branch freeze policy | G0 |
| **1** | 2–3 weeks | WS-A + WS-B inference gateway + remote client | Demo: laptop chats via host without model file |
| **2** | 2 weeks | WS-C multi-user + quotas + metering + ATs | S2 load pass |
| **3** | 2–3 weeks | WS-E seats + billing prod + gating | Paid path real |
| **4** | 2–3 weeks | WS-D cluster MVP + chaos | C-RPC-* pass |
| **5** | 2 weeks | WS-G security + WS-H packaging | Installers + SEC-* |
| **6** | 2–4 weeks | Design partners UAT + soak + polish | Pilot criteria |
| **7** | 1 week | RC → GA | All G0–G12 green |

**Rough calendar:** ~12–16 weeks to **Team GA** if focused.  
**Enterprise GA:** +6–10 weeks (SSO depth, air-gap installer, questionnaires, pentest).

Parallelize J (GTM) from Phase 1.

---

## 11. Ship gates (G0–G12) — all must PASS

| Gate | Name | Evidence |
|------|------|----------|
| **G0** | Single source tree | One branch; zcode not a second product tree |
| **G1** | Build green | `cargo test`, `tsc --noEmit`, unit vitest CI |
| **G2** | Inference gateway | AT-INF-001/002/003 |
| **G3** | Agent remote | AT-AGT-001 |
| **G4** | Auth & seats | AT-AUTH-* |
| **G5** | Multi-user perf | S2 + S4 soak |
| **G6** | Cluster (if marketed) | AT-CLU-* or marketing removes cluster claim |
| **G7** | Security | SEC-* + no open critical CVE |
| **G8** | License/billing | Real provider; no prod prefix bypass |
| **G9** | Packaging | AT-PKG-* signed where required |
| **G10** | Support readiness | Runbooks + diagnostics pack |
| **G11** | Design partner | ≥1 success story or 3 pilots without Sev-1 |
| **G12** | Go/No-Go signed | Founder + eng lead + (optional) design partner |

**If any P0 gate fails → no ship.**  
**Cluster claim is optional for Team GA** only if marketing language is reduced to “single-host team inference”; then G6 can be deferred explicitly.

---

## 12. Go / No-Go meeting agenda

1. Demo golden path live (2 machines).  
2. Show load test report + baseline JSON.  
3. Show security checklist.  
4. Open Sev-1 / Sev-2 list (must be zero Sev-1).  
5. Support on-call assigned for first 14 days.  
6. Rollback plan read aloud.  
7. Vote: **SHIP** / **SHIP WITH WAIVERS** / **NO-GO**.

---

## 13. Post-GA: path to “next big B2B”

Shipping Team GA is the start. The category-defining moves:

| Horizon | Move |
|---------|------|
| 0–30 days | Crush onboarding friction; instrument funnel; fix top 10 pilot issues |
| 30–90 days | Enterprise SSO GA; headless host; cluster GA; marketplace of approved models |
| 90–180 days | MDM/silent install; SIEM webhooks; SCIM seat provisioning; private model registry |
| 180–365 days | Multi-site federation; cost chargeback; GPU autoscaler for rented cloud workers; certifications |

**Moat checklist (product + distribution):**

1. Best **time-to-first-token on customer LAN** among desktop tools.  
2. **Agent that works on private code** without cloud.  
3. **Admin that IT understands** (usage, seats, audit).  
4. **Cluster that actually pools GPUs** cross-OS (your wedge vs pure cloud).  
5. Trust: security page, pen test summary, clear data map.  
6. Community OSS free tier feeding paid Team (open core discipline).

---

## 14. Week-by-week test calendar (example for final 4 weeks)

### Week −4 (feature complete)

- Freeze features.  
- Full unit + integration.  
- Golden path manual on E-1GPU.  
- Start S4 soak overnight.

### Week −3

- Multi-user S2/S3.  
- Cluster C-RPC matrix.  
- Security SEC-*.  
- Fix all P0 bugs.

### Week −2

- RC1 to design partners.  
- Package AT-PKG.  
- License/billing production keys (not sandbox).  
- Docs: host runbook, VPN guide.

### Week −1

- RC2 only regressions.  
- 48h dogfood.  
- Go/No-Go.  
- Prepare GA tag, website pricing live, support mailbox.

### Ship day

- Publish artifacts + checksums.  
- Enable paid checkout.  
- Monitor error telemetry / support for 72h elevated watch.

---

## 15. Concrete pre-ship test scripts (copy/paste)

### 15.1 Host health + inference (PowerShell / bash)

```bash
# Health
curl -sS "http://HOST:9876/v1/health"

# Models (with token)
curl -sS -H "Authorization: Bearer $TOKEN" "http://HOST:9876/v1/models"

# Non-streaming completion
curl -sS -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Say hello in 5 words"}],"max_tokens":32}' \
  "http://HOST:9876/v1/chat/completions"

# Streaming
curl -sS -N -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Count 1 to 10"}],"stream":true,"max_tokens":64}' \
  "http://HOST:9876/v1/chat/completions"
```

### 15.2 Unauthorized must fail

```bash
curl -sS -o /dev/null -w "%{http_code}" \
  -H "Content-Type: application/json" \
  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"x"}]}' \
  "http://HOST:9876/v1/chat/completions"
# Expect: 401
```

### 15.3 Lightweight concurrency (k6 sketch)

```javascript
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = { vus: 8, duration: '10m' };

export default function () {
  const res = http.post(
    `${__ENV.HOST}/v1/chat/completions`,
    JSON.stringify({
      model: __ENV.MODEL,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 32,
    }),
    { headers: { Authorization: `Bearer ${__ENV.TOKEN}`, 'Content-Type': 'application/json' } },
  );
  check(res, { 'status 200': (r) => r.status === 200 });
  sleep(1);
}
```

Record: request rate, failure rate, latency histograms.

### 15.4 Soak watcher

- Sample process RSS + VRAM every 60s for 8h.  
- Fail if RSS grows >20% after warmup or llama-server restarts >3 times.

---

## 16. Definition of Done — “we can ship right after”

You are done when **all** of the following are true:

1. **G0–G12** checked PASS in a written release record.  
2. **P0 acceptance tests** pass on the RC build that will be tagged.  
3. **Load S2 + soak S4** reports attached.  
4. **Security SEC-1–10** pass; critical CVEs fixed.  
5. **Billing** works with real money on a test purchase.  
6. **Two-machine golden path** recorded (loom/video) for support.  
7. **Marketing claims** match tested features (no DGX/cluster lies).  
8. **Support runbooks** published internally.  
9. **Go/No-Go** decision is **SHIP**.  
10. Tag, artifacts, checksums, changelog, pricing page live.

Until then, call it **beta** or **design partner only** — not GA.

---

## 17. Risk register (track until empty)

| Risk | Impact | Mitigation |
|------|--------|------------|
| Tree divergence (zcode vs root) | Ship wrong bits | G0 merge first |
| Gateway never finished; ship catalog-only | Customer churn | G2 hard gate |
| Multi-GPU overpromised | Trust death | Market single-host first if needed |
| License prefix bypass in prod | Revenue loss | E2 |
| RPC security incident | Enterprise block | D9 + SEC-6 |
| tsc/e2e forever red | Slow iteration | WS-K |
| Spark/ARM assumed ready | Bad enterprise demo | H5 Phase-2 only |
| One heavy user starves GPU | “Not smooth” reputation | A5–A6 |
| No design partner | Build in vacuum | Section 9 |

---

## 18. Appendix A — Feature marketing matrix (truth table)

| Feature | Free | Pro | Team GA | Enterprise GA |
|---------|------|-----|---------|-----------------|
| Local chat / agent | ✓ | ✓ | ✓ | ✓ |
| Cloud BYOK | — | ✓ | ✓ | ✓ |
| Team host inference | — | — | ✓ | ✓ |
| Seats / admin | — | — | ✓ | ✓ |
| Usage / audit | — | partial | ✓ | ✓ |
| Cluster RPC | — | — | beta or GA if G6 | ✓ |
| SSO | — | — | — | ✓ |
| Air-gap build | — | — | — | ✓ |
| SLA / CSM | — | — | — | ✓ |

Update this table when gates complete; **website must match**.

---

## 19. Appendix B — Owner template

| Workstream | Owner | Target week | Status |
|------------|-------|-------------|--------|
| G0 merge | | | |
| WS-A gateway | | | |
| WS-B client remote | | | |
| WS-C multi-user | | | |
| WS-D cluster | | | |
| WS-E billing | | | |
| WS-F SSO/compliance | | | |
| WS-G security | | | |
| WS-H packages | | | |
| WS-I support | | | |
| WS-J GTM | | | |
| WS-K quality debt | | | |
| Design partners | | | |
| Go/No-Go | | | |

---

## 20. Document control

| Version | Date | Author | Notes |
|---------|------|--------|-------|
| 1.0 | 2026-07-12 | Production audit plan | Initial full ship + test plan |

**Next action:** Execute **Phase 0 (G0 merge)** immediately, then open Phase 1 gateway tickets from WS-A/WS-B as the only P0 engineering track until AT-INF-001 passes on two machines.

