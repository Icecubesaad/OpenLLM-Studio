# Pilot runbook: one regulated use case, action to replay

Use this for a design-partner demo. It follows the shipped code paths described in [`RECEIPT_AND_PASSPORT_SCHEMA.md`](RECEIPT_AND_PASSPORT_SCHEMA.md) and the gates in [`WEDGE_ACCEPTANCE.md`](WEDGE_ACCEPTANCE.md). It is a demonstration of evidence, not an audit or a certification.

## Prep

1. **Choose one use case and one decision to prove.** Example: a confidential intake note must be summarised locally; the cloud route must be refused. Write the scenario down before the demo; do not widen it mid-run.
2. **Use synthetic data only.** No PHI, client records or production prompts. The receipt stores a SHA-256 `prompt_hash`, not the prompt text (schema §1, "Identity-bound receipt fields").
3. **Two machines.** A producer machine with the app installed, and a clean machine with the Rust toolchain for the verifier CLI. The verifier never reads the app database or device key (`src-tauri/src/bin/verify.rs` module docs; schema §4, "Standalone verifier CLI").
4. **Pin the trust anchor out of band.** Obtain the 64-hex Ed25519 public key by a channel independent of the passport, and keep it ready for `--anchor`. Without it the verdict honestly reports `self-attested` (schema §3, "Verification contract", pinned-trust rule).
5. **Confirm append-only is on.** Startup should print `append-only audit receipts: ENABLED BY DEFAULT` (`src-tauri/src/lib.rs:914-933`). If `OPENLLM_DEV_ALLOW_AUDIT_EDIT` is set, do not generate evidence on that install.
6. **Confirm egress policy.** Egress is enforced in Rust before outbound requests, including cloud registry, cluster, D1 and web search (`src-tauri/src/egress.rs:34,398-404`; `src-tauri/src/cloud_registry.rs:42-43`). Air-gap mode persists the enforced policy (`src-tauri/src/commands.rs:3624-3636`).
7. **Get written consent** from the partner for the demo and for any screenshot of receipts. Decide in advance which fields may be shown.

## The five-step demo

1. **Set up — seven stages.** Run the first-run wizard: environment → use case → risk tier → sandbox key → integration → promotion → evidence. Point at the one use case, capture the risk tier and SLA, and show the approval artifact before the production key is issued (`src/components/Onboarding/PrivateAiSetup.tsx:105-110,79-91`).
2. **Force the refusal.** Send synthetic confidential text with a cloud provider selected. Show the signed `routing_decision` receipt with `decision: "deny"`, actor, model, `prompt_hash`, correlation id and any `identity_omitted` fields (`src-tauri/src/classification.rs` `enforce_model_call_routing_with_identity`; schema §1, "Identity-bound receipt fields"). Explain that a signed deny is part of the evidence.
3. **Answer locally.** Send the same text to the local model. Show the `agent_message` receipt with model, provider, sensitivity, decision and the same correlation id (schema §1, local / confidential → cloud routing bullets). On the legacy desktop chat path, **confidential → cloud is enforced**: a denial aborts the call and leaves a signed deny receipt. Only **non-confidential cloud** calls show `not_enforced` — observed, not blocked. Say which path you took; do not call the observed-only path a block, and do not say the whole legacy cloud path is unenforced.
4. **Export the pack.** Download the signed ledger as JSON or CSV and generate the Compliance Passport as JSON. Show the embedded `audit_ledger`, the signature, the SBOM status, the TRACE map and the disclaimer; show `open_ports: null` with `open_ports_status: "unavailable"` rather than an empty list (`src-tauri/src/evidence.rs` `build_compliance_passport`; schema §2, "Compliance Passport (JSON export)"). Also show the signed `use_cases`, `use_cases_status`, `audit_config` and `build_provenance` fields, and state plainly that they are generator-reported, not independently attested.
5. **Replay on the clean machine.** Run:

   ```text
   cargo run --bin verify -- \
     --passport exported-passport.json \
     --anchor <64-hex-ed25519-public-key> \
     --ledger exported-ledger.json \
     --json
   ```

   Read the verdict: `valid`, `signature_valid`, `chain_valid`, `chain_independently_verified`, `trust`, `anchor_status`, `sbom_generated`, `reasons` (schema §4, "Standalone verifier CLI"). Exit `0` with `chain_independently_verified: true` and `trust: "pinned"` is the pass. `--pdf <passport.pdf>` verifies a self-contained signed PDF and `--version` prints the verifier build/commit stamp; capture both outputs as artifacts. Then flip one byte **inside a JSON value** in a **copy** (not the JSON syntax) and show exit `1` while the original still passes; a file that fails to parse is a usage/parse error exit `2`, not a tamper-detection pass (schema §3–4, exit codes).

## Expected artifacts

- Intake record with tier, SLA, review target and approval JSON from setup (`PrivateAiSetup.tsx:79-91`).
- Signed `routing_decision` deny receipt with a correlation id. Confidential → cloud is enforced on this path; non-confidential cloud calls are `not_enforced` (observed only).
- Signed `agent_message` (and any `agent_tool_call`) receipts carrying the same correlation id (`src-tauri/src/coding_commands.rs` `agent_tool_call`).
- Signed ledger export, JSON and/or CSV.
- Compliance Passport JSON with embedded ledger rows, `signing_public_key`, `signature`, `signature_trust`, SBOM status and TRACE mapping; optional signed PDF for readability. It also carries the signed fields `use_cases`, `use_cases_status`, `audit_config` and `build_provenance`.
- **Disclosure on those signed fields:** `use_cases`, `use_cases_status`, `audit_config` and `build_provenance` are **SIGNED BUT GENERATOR-REPORTED, not independently attested** by the verifier. `build_provenance.binary_sha256` is the SHA-256 of the executable that was running when the passport was generated, not a build-server artifact; unavailable values stay `null` and must not be filled in with plausible guesses.
- Verifier JSON verdict from the clean machine, plus the verifier `--pdf` signed-PDF verdict and `--version` build/commit stamp outputs, plus the failed tamper-copy verdict. For the tamper gate, flip a byte **inside a JSON value** in a copy: a valid-JSON tamper fails verification with exit `1`; a file broken so it no longer parses is a usage/parse error with exit `2` and is not tamper detection.
- A timing note: action → verified pack, measured by the partner, not asserted by us.

## Disclosure conditions

**Say:**

- Evidence is generated by the customer's device, signed there, and checked by the verifier on a clean machine with a pinned key.
- Fields are self-reported and device-signed; the passport states it is not a certification. `use_cases`, `use_cases_status`, `audit_config` and `build_provenance` are signed but generator-reported, not independently attested; `binary_sha256` hashes the running executable.
- Legacy rows are unsigned; omitted identity fields are listed in `identity_omitted`.
- A valid signature proves integrity and key attribution, not that every action was recorded or that the recorded facts are correct (schema §6, "What verification does not prove").
- On the legacy desktop chat path `not_enforced` means observed, not enforced, and applies only to non-confidential cloud calls; confidential → cloud is enforced with a signed deny. Open ports are reported as unavailable, not as an empty list.
- Anything still open: no real-backend browser E2E acceptance (`docs/e2e/README.md:5-17`), no dedicated approval receipt, no cross-environment single chain, no fleet-wide inventory.

**Do not say:**

- "HIPAA / SOC 2 / FedRAMP certified", or that compliance attaches to the product rather than to the deployment.
- "We verified it in the app, so the assessor is covered." The in-app pill is not the independent replay.
- "All actions are captured" or "the facts are correct because they are signed".
- "One chain across laptop, on-prem and cloud" as a shipped feature; that is the design-partner measurement.
- "Cloud routes are blocked" for the legacy desktop chat path: only confidential → cloud is enforced; non-confidential cloud calls report `not_enforced` and are observed, not blocked.
- Anything involving pricing pages, Whop checkout or code-signing certificates.

**Handling:** keep the anchor out of band, never share the device signing key or the production database, and send no pilot pack to a third party without the partner's written consent.
