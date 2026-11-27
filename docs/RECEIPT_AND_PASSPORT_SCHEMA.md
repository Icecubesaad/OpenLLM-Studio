# Receipt & Compliance Passport schema

This document describes the **shipped** wire formats for signed action receipts
and the Compliance Passport, and the contract a verifier must implement. It is
evidence for an assessor, **not a certification**. Fields below are read from
the Rust sources (`audit_logger.rs`, `classification.rs`, `evidence.rs`,
`it_admin.rs`); no value is illustrative.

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

The desktop `send_chat_message` path writes an `agent_message` receipt through
the same signed `log_receipt` API. Its `details` carry `model`, `provider`,
`provider_data_class`, `sensitivity`, `routing_decision`, `routing_reason`,
`prompt_hash` (SHA-256 of the user message, never the prompt itself), and the
minted `correlation_id`; `actor_id`, `conversation_id`, `tool_name=model_call`
and `decision` are populated on the receipt row itself. Local calls go through
the identity-aware routing gate, so a policy denial aborts the call and leaves
a signed `routing_decision` deny receipt with the same correlation id. Cloud
calls on this legacy path are **observed, not blocked**: `routing_decision` is
`not_enforced` and `routing_reason` states what the persisted policy would have
decided. A verifier must not interpret `not_enforced` as an enforced allow.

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

## 4. Standalone verifier CLI

```text
cargo run --bin verify -- \
  --passport exported-passport.json \
  --anchor <64-hex-ed25519-public-key> \
  --ledger exported-ledger.json \
  [--json]
```

- `--passport` (required) is the exported passport JSON; `-` reads stdin.
  `--ledger -` also reads stdin; when both flags are `-` stdin is consumed once
  and reused for both documents.
- `--anchor` is the out-of-band trust anchor. Without it the verifier falls
  back to the process environment and honestly reports `self-attested` trust
  (or `unverifiable` when that anchor is malformed). The JSON verdict's
  `anchor_source` mirrors `anchor_status`.
- `--ledger` is an optional JSON **array** of receipt rows, independently
  verified with the anchor (or the passport's own signer when no anchor is
  supplied).
- `--json` emits a machine-readable report.

Exit codes: `0` valid, `1` verification failed, `2` usage or I/O error.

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
