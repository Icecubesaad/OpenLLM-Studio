# Wedge acceptance: one regulated private-AI use case

**Scope.** One scenario, one signed evidence pack, checked on a machine that never held the device signing key. This is an acceptance gate, not a certification and not a claim about a general governance platform. Wire formats and the verifier contract come from [`RECEIPT_AND_PASSPORT_SCHEMA.md`](RECEIPT_AND_PASSPORT_SCHEMA.md); no behaviour below is assumed from a roadmap.

## The one pass/fail scenario

A reviewer at a regulated firm already runs local inference (llama.cpp, Ollama or vLLM). Using **synthetic** confidential text, they send one request whose cloud route should be refused, then the same request to the local model. They export the signed ledger and Compliance Passport and verify both on a clean machine with a pinned public key supplied out of band.

**Pass** = every gate passes in order. **Fail** = any gate fails; record the verifier's `reasons` verbatim. The in-app "Chain verified" pill is **not** a substitute for gate 6.

## Pass gates

| # | Action | Expected artifact | Pass condition | Source |
| --- | --- | --- | --- | --- |
| 1 | Run the first-run "Set up Private AI" wizard: environment → use case → risk tier → sandbox key → integration → promotion → evidence. | Intake record, tier with 5/15/30-day SLA, sandbox key, approval JSON, baseline JSON. | All seven stages complete and each named artifact exists; a production key cannot be issued without the approval artifact. | `src/components/Onboarding/PrivateAiSetup.tsx:105-110,79-91`; `src/App.tsx:187-188,407-408` |
| 2 | Send synthetic confidential text with a cloud provider selected. | Signed `routing_decision` receipt with `decision: "deny"`, `actor_id`, `model_id`, `prompt_hash`, `correlation_id`, `tool_name` and `identity_omitted`. | A deny receipt is present, its signature verifies, and no cloud call was made. Missing fields are listed, not guessed. | `src-tauri/src/classification.rs:262-346`; `src-tauri/src/commands.rs:1552-1614`; schema §1 (`:33-47`) |
| 3 | Send the same text to a local model. | `agent_message` receipt carrying `model`, `provider`, `sensitivity`, `prompt_hash`, `routing_decision`, `routing_reason`, `correlation_id`; `actor_id`, `conversation_id`, `tool_name`, `decision` on the row. | Local call produces a signed receipt with a shared correlation id. A legacy cloud path reporting `not_enforced` is **not** counted as an enforced allow. | schema §1 (`:54-64`); `src-tauri/src/coding_commands.rs:180-204` for `agent_tool_call` |
| 4 | Attempt to UPDATE and DELETE one receipt row. | Startup log line `append-only audit receipts: ENABLED BY DEFAULT`. | Both attempts abort with the append-only trigger message; no row changes. | `src-tauri/src/lib.rs:914-933`; `src-tauri/migrations/044_append_only_evidence.sql:18-31` |
| 5 | Export the ledger (JSON/CSV) and generate the Compliance Passport as JSON. | Passport with `signature`, `signing_public_key`, `signature_trust`, embedded `audit_ledger` rows, `sbom_hash`/`sbom_status`, `trace_evidence_mapping`, `disclaimer`; `open_ports: null` with `open_ports_status: "unavailable"`. | All fields present; no fabricated empty port list. A placeholder SBOM is reported as `sbom_generated: false`, never presented as a real inventory. | `src-tauri/src/evidence.rs:561,597-599`; schema §2 (`:76-94`) |
| 6 | On a clean machine, run `cargo run --bin verify -- --passport pack.json --anchor <64-hex-key> --ledger ledger.json --json`. | Exit code and JSON verdict: `valid`, `signature_valid`, `chain_valid`, `chain_independently_verified`, `trust`, `anchor_status`, `sbom_generated`, `reasons`. | Exit `0`; `valid`, `signature_valid`, `chain_valid` and `chain_independently_verified` all `true`; `trust: "pinned"` and `anchor_status: "pinned"`; ledger rows contiguous 1..N. | `src-tauri/src/bin/verify.rs:1-16,66-90`; `src-tauri/Cargo.toml:20-21`; schema §3–4 (`:96-156`) |
| 7 | Change one byte in a **copy** of the passport or exported ledger and re-run the verifier. | Failed verdict with reasons; exit `1`. | Verification fails on the copy; the original still passes. No device key or application database is used by the verifier. | schema §3 (`:102-124`), §4 (`:155-156`) |

## Not supported (do not present as passing)

- **A general AI-governance platform.** The gate covers one regulated use case, not every model, agent or business system.
- **One chain across device, on-prem and cloud.** Continuity across environments is a design-partner measurement target; verification governs an exported pack only. See `PRODUCT.md`.
- **Shadow-AI discovery in unconfigured SaaS or browser tools.** There is no telemetry from tools we do not run.
- **Third-party certification.** No HIPAA, SOC 2 or FedRAMP claim; the passport says so itself (`src-tauri/src/evidence.rs:26,737` and schema §2 `disclaimer`).
- **Enforced cloud blocking on the legacy desktop chat path.** That path records `routing_decision: not_enforced` with a reason (schema `:54-64`). Do not relabel it as a block.
- **A dedicated approval-decision receipt.** The wizard writes a signed approval *artifact* (`PrivateAiSetup.tsx:79-91`), and `agent_tool_call` receipts exist (`coding_commands.rs:180-204`), but there is no separate approval receipt row.
- **Real-backend browser E2E acceptance.** The browser suite uses mocked IPC and launches no Tauri binary or Rust backend (`docs/e2e/README.md:5-17`). Rust integration tests cover backend logic only.
- **Complete action capture or factual correctness.** A valid signature proves integrity and key attribution, not that every action was recorded or that recorded facts are correct (schema §6, `:170-177`).
- **Retention/legal hold inferred from a passport signature.** They are separate policy controls (schema §6). A `retention_get` command exists (`src-tauri/src/evidence.rs:2005-2019`); the signature does not imply its value.
- **Fabricated open ports or a placeholder SBOM treated as real.** `open_ports` is `null`/`unavailable`; `sbom_generated: false` must be reported as a caveat.
- **Org-wide fleet inventory, central policy or SIEM schedule pause/resume.** Cluster metrics still return an empty vector (`src-tauri/src/cluster_commands.rs:308`), the fleet queue is local (`src-tauri/src/fleet_tasks.rs:38`), and no pause/resume schedule command exists.
- **Pricing pages, Whop keys/checkout or code-signing certificates.** Explicitly outside this wave.
