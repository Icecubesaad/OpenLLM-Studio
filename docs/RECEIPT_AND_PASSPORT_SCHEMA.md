# Receipt & Compliance Passport schema

This document describes the **shipped** wire formats for signed action receipts
and the Compliance Passport, and the contract a verifier must implement. It is
evidence for an assessor, **not a certification**. Fields below are read from
the Rust sources (`audit_logger.rs`, `classification.rs`, `evidence.rs`,
`use_case_intake.rs`, `gateway.rs`, `commands.rs`, `bin/verify.rs`); no value is
illustrative.

## 1. Signed action receipts (`audit_events`)

Each row is one signed receipt. Legacy rows (before the receipt chain existed)
have `chain_index = NULL` and no `receipt_sig`; newer rows are chained.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | integer | Row id. |
| `event_type` | text | e.g. `routing_decision`, `agent_tool_call`, `evidence.delivered`. |
| `severity` | text | `info`, `warning`, `critical`. |
| `user_id` | text? | Legacy/free-form user label. **Not authoritative.** |
| `session_id`, `conversation_id` | text? | Session/conversation identity when the caller actually has one. |
| `details` | text | JSON string carrying event-specific fields (see below). |
| `ip_address` | text? | Optional source address. |
| `timestamp` | text | RFC 3339 timestamp. |
| `integrity_hash` | text? | SHA-256 over the canonical field concatenation. |
| `prev_hash` | text? | Previous row's `integrity_hash`; `GENESIS_HASH` for the first row. |
| `receipt_sig` | text? | Base64 Ed25519 signature over the **decoded bytes** of `integrity_hash`. |
| `chain_index` | integer? | Contiguous 1..N sequence; `NULL` for legacy rows. |
| `correlation_id` | text? | Shared identifier tying related receipts together. |
| `actor_id` | text? | Authoritative actor resolved from the signed licence / roster. |
| `tool_name` | text? | Tool or subsystem that produced the receipt. |
| `decision` | text? | `allow`, `deny`, `completed`, etc. |

### Identity-bound receipt fields

The model-call gate (`classification::enforce_model_call_routing_with_identity`)
writes a `routing_decision` receipt whose `details` JSON contains:

- `model_id` — the model actually selected for the call, or `null` when the
  trusted caller did not supply one.
- `prompt_hash` — SHA-256 of the classified request text. The prompt itself is
  never stored in the receipt.
- `correlation_id` — a caller-supplied shared id, or a freshly minted UUID when
  the caller has none, so later receipts can be tied to the decision.
- `identity_omitted` — array naming identity fields that were **not** available
  at the call site (`actor_id`, `gateway_key_id`, `session_id`,
  `conversation_id`, `model_id`). An unattributed receipt is therefore
  distinguishable from an attributed one.

`actor_id` is taken from the RBAC resolver (`rbac::resolve_authoritative_claim`)
or the authenticated gateway-key principal — **never** from renderer input.
The verifier must treat a missing actor as "unknown", not as a user-supplied
claim.

On the OpenAI-compatible gateway (`POST /v1/chat/completions`), the same gate is
called with `gateway_key_id` set from the authenticated `GatewayAuth.id` in the
auth middleware. The deprecated shared token (`via_legacy_token`) is a principal
but **not** a per-client key, so it is reported as `null` and `gateway_key_id`
appears in `identity_omitted`. Session and conversation ids are not available at
the backend layer and remain omitted truthfully; a verifier must not infer them
from the request id.

The desktop `send_chat_message` path writes an `agent_message` receipt through
the same signed `log_receipt` API. Its `details` carry `model`, `provider`,
`provider_data_class`, `sensitivity`, `routing_decision`, `routing_reason`,
`prompt_hash` (SHA-256 of the user message, never the prompt itself), the
minted `correlation_id`, and `routing_enforcement` (`"enforced"` or
`"not_enforced"`); `actor_id`, `conversation_id`, `tool_name=model_call`
and `decision` are populated on the receipt row itself.

- **Local** calls and **confidential → cloud** calls go through the enforced
  identity-aware routing gate. A policy denial aborts the call and leaves a
  signed `routing_decision` deny receipt with the same correlation id; an allow
  for confidential → cloud means an administrator explicitly opted in via the
  persisted routing policy. Both set `routing_enforcement: "enforced"`.
- **Non-confidential cloud** calls on this legacy path remain **observed, not
  blocked**: the default allowlist contains only local/on-prem classes, so
  enforcing it here would deny every cloud chat in a fresh install — a material
  product change. These set `routing_decision: "not_enforced"`,
  `routing_enforcement: "not_enforced"`, and `routing_reason` states what the
  persisted policy would have decided. A verifier must not interpret
  `not_enforced` as an enforced allow.

### Integrity and signature

`compute_integrity_hash` SHA-256s these fields joined with a separator, in this
order: `event_type`, `severity`, `user_id`, `session_id`, `conversation_id`,
`details`, `ip_address`, `timestamp`, `actor_id`, `correlation_id`, `tool_name`,
`decision`, `prev_hash`, `chain_index`. `audit_logger::sign_hash` signs the
*decoded hash bytes* with Ed25519 and base64-encodes the 64-byte signature.
Changing any covered field (including the identity fields above) invalidates
both the hash and the signature.

## 2. Compliance Passport (JSON export)

`build_compliance_passport` produces a pretty-printed JSON object. Every field
except `signature` is covered by that signature.

| Field | Meaning |
| --- | --- |
| `generated_at`, `product`, `signature_trust` | Generation time, product name/version, trust level in force: `pinned`, `self-attested`, or `unverifiable` when a configured anchor is malformed. |
| `data_inventory`, `posture`, `controls` | Local runtime snapshots and control mappings. `posture.network.open_ports` is `null` with `open_ports_status: "unavailable"` and `open_ports_reason` — the app has no listener-port inventory, so an empty array would be fabricated. The real enforced egress facts are in `egress_policy` and `posture.network.egress_snapshot`. |
| `audit_chain` | The generator's `ChainVerification` verdict. **A verifier must not trust this alone.** |
| `audit_ledger` | The complete signed receipt rows embedded at generation time, sorted by `id`. This is what the verifier replays. |
| `sbom_hash`, `sbom_status`, `sbom_generated` | SBOM digest and whether a real, reproducible SBOM was produced. |
| `trace_evidence_mapping` | Map from receipt fields to TRACE / RATS / EAT concepts. |
| `use_cases`, `use_cases_status` | The full `use_case_intake::list_intakes` records captured at generation time, binding the pack to the regulated use case(s). `use_cases_status` is `captured` or `unavailable: <reason>`; an empty array with a non-`captured` status is **not** a claim that no use case exists. |
| `audit_config` | `append_only` (bool/null: migration 044 UPDATE/DELETE triggers installed), `audit_disabled` (bool: `OPENLLM_DISABLE_AUDIT=1` at generation time), `legacy_unhashed_rows` (int/null: rows whose `integrity_hash` is NULL or empty), and `status` (`captured` or `partial: …`). Null means the fact could not be read, never "false". Append-only triggers are enabled by default at startup for all installs except the `OPENLLM_DEV_ALLOW_AUDIT_EDIT=1` escape hatch (see `lib.rs`). |
| `build_provenance` | `git_sha` (build-time `git rev-parse HEAD`, 40 hex chars), `binary_sha256` (SHA-256 of the executable actually running at generation time, read from `std::env::current_exe()`), `rustc_version` (build-time `rustc --version`), `binary_sha256_source`, and `status`. Unavailable values are `null`; the verifier must not substitute plausible values. |
| `disclaimer` | Required text stating this is not a certification. |
| `signature` | Base64 Ed25519 signature over `sha256(canonical_json(unsigned))`. |
| `signing_public_key` | Hex Ed25519 public key that produced `signature`. |

Canonical JSON sorts object keys and preserves array order; the unsigned form
is the document with `signature` set to `null`.

## 3. Verification contract

`evidence::verify_passport_with_anchor(json, pinned_anchor)` implements the
contract; `verify_passport` is the app-local form that uses the configured
anchor. A conforming verifier must:

1. **Signature.** Recompute the canonical digest with `signature` nulled and
   verify `signature` against `signing_public_key`. Any missing key/signature
   is a failure, not a neutral result.
2. **Pinned trust.** When an out-of-band anchor is supplied, require the signer
   to be exactly that key, and check that the document's `signature_trust`
   claim says `pinned`. An absent anchor yields `self-attested` trust — the
   verdict says nothing about who signed. A **present but malformed** anchor
   (`pinned_anchor_status() == Malformed`) is a configuration error: the
   app-local `verify_passport` returns an explicit error, and
   `verify_passport_with_anchor` reports `trust: "unverifiable"` with a
   `malformed: …` reason and `valid: false`. It is never downgraded to
   `self-attested`. `anchor_status` reports `provided`, `pinned`,
   `not_configured`, or `malformed: <reason>`.
3. **Independent chain replay.** Verify every embedded `audit_ledger` row:
   chained hash, `prev_hash` link, Ed25519 receipt signature, legacy-row
   fallback, and contiguous 1..N `chain_index`. The generator's `audit_chain`
   is only compared against the recomputed result; `chain_valid` requires the
   two to agree. A passport with no embedded rows is reported as
   self-reported and `chain_independently_verified = false`.
4. **Honesty checks.** Require the disclaimer and the TRACE/RATS/EAT mapping
   and at least one control. Report `sbom_generated = false` as a placeholder
   caveat; it does not by itself mark the document tampered, but the digest
   must not be treated as a real software inventory.

`PassportVerification` reports `valid`, `signature_valid`, `chain_valid`,
`chain_independently_verified`, `trust`, `anchor_status`, `sbom_generated` and
`reasons`. `valid` is the cryptographic integrity verdict — consumers must
also read `anchor_status`, `sbom_generated` and `reasons`.

`use_cases`, `audit_config` and `build_provenance` are covered by the passport
signature but are **generator-reported facts**, not independently attested by
the verifier. In particular, a signed `append_only: true` proves only that the
generator read two trigger names at generation time; it does not prove the
triggers were effective for the whole ledger lifetime. Cross-check these fields
against the ledger and the deployment when making an assessment.

## 4. Standalone verifier CLI

```text
cargo run --bin verify -- \
  --passport exported-passport.json \
  --anchor <64-hex-ed25519-public-key> \
  --ledger exported-ledger.json \
  [--pdf exported-passport.pdf] [--json]

# Self-contained PDF only (the JSON export is not required):
cargo run --bin verify -- --pdf exported-passport.pdf \
  --anchor <64-hex-ed25519-public-key> [--json]

cargo run --bin verify -- --version
```

- `--passport` is the exported passport JSON; `-` reads stdin. It is required
  unless `--pdf` is supplied. `--ledger -` also reads stdin; when both flags are
  `-` stdin is consumed once and reused for both documents.
- `--anchor` is the out-of-band trust anchor. Without it the verifier falls
  back to the process environment and honestly reports `self-attested` trust
  (or `unverifiable` when that anchor is malformed). The JSON verdict's
  `anchor_source` mirrors `anchor_status` for the passport. It is threaded into
  PDF verification too: an explicitly supplied anchor makes the PDF verdict
  `pinned`, and a mismatched key or manifest trust claim fails closed.
- `--ledger` is optional and accepts **either** a bare JSON array of receipt
  rows **or** the exported wrapper `{ "events": [...] }` (as emitted by
  `export_signed_receipts` / `export_audit_events`, including their `root_hash`
  and `export_integrity` fields). Rows are independently verified with the
  anchor, or with the passport's own signer when no anchor is supplied; in the
  latter case a passport (or `--anchor`) is required to source the key.
- `--pdf` verifies the self-contained signature block of a signed PDF passport
  (PDF body hash, embedded payload hash, manifest hash, both Ed25519 signatures
  and trust anchor). It may be used alone or together with `--passport` and
  `--ledger`; all supplied documents must verify for exit code `0`.
- `--json` emits a machine-readable report with `valid`, `anchor_source`,
  `passport`, `ledger` and `pdf` keys (absent documents are `null`).
- `--version` prints `verify <crate-version>` plus `(git <commit>)` when the
  commit was available at build time, then exits `0`.

Exit codes: `0` valid, `1` verification failed, `2` usage or I/O error. A
document that parses but fails verification (including a tampered PDF) is `1`;
an unreadable file or malformed argument is `2`.

The verifier does not read the application database or the device signing key;
it relies only on the supplied files and anchor.

## 5. Scheduled evidence delivery rows

`evidence_export_schedules` records intent plus run state. Alongside
`last_run_at`, the scheduler defensively adds `delivery_status` (`local_file`,
`sent`, `failed`, `skipped`) and `next_retry_at` (RFC 3339). A failed or skipped
SIEM POST sets `next_retry_at` to a fraction of the configured interval (5–60
minutes), and the due predicate includes that earlier time — a failed network
delivery is retried before the next full interval. A successful delivery clears
`next_retry_at`. The signed `evidence.delivered` receipt remains the durable
record of the outcome; the columns are only scheduling state, never evidence of
a successful delivery.

## 6. What verification does not prove

- A valid signature proves integrity and key attribution, not correctness of
  the recorded facts or that every action was recorded.
- `actor_id` is only as trustworthy as the resolver that produced it; missing
  identities are listed in `identity_omitted`.
- Retention, legal holds and egress decisions are separate policy controls and
  are not inferred from a passport's signature.
