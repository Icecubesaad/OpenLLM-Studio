# Environment reference — OpenLLM Studio

Source of truth: the `std::env::var` / `option_env!` call sites under
`src-tauri/src/`. A commented, copy-safe template lives in `.env.example` at the
repo root. **Never commit real values** — `.env` and `.env.*` are gitignored;
`.env.example` is deliberately re-included.

This document covers the 19 deployment-relevant variables called out by the
production audit and the evidence trust work. A handful of additional internal/test variables exist in the
source (`OPENLLM_D1_READ_TOKEN` legacy alias, `OPENLLM_CRASH_REPORT_URL`,
`OPENLLM_RPC_TLS`, `OPENLLM_DATA_REGION`, `OPENLLM_OPENROUTER_BASE_URL`,
`OPENLLM_NINEROUTER_BASE_URL`, `OPENLLM_LLAMA_BENCH_PATH`,
`OPENLLM_FORCE_FS_KEYSTORE`, `OPENLLM_MCP_INHERITED_SECRET` in a test); they are
not required for a standard deployment and are noted where relevant.

## Variable matrix

"Required for" means the feature degrades or is unavailable without the value —
the app itself still launches. "Failure mode" describes what an operator sees.

| Variable | Effect | Default | Required for | Failure mode | Startup log line to look for |
| --- | --- | --- | --- | --- | --- |
| `OPENLLM_TEAM_HOST_PUBLIC` | `"1"`/`"true"` (case-insensitive) makes the Team HTTP host bind `0.0.0.0` instead of `127.0.0.1`. | unset → loopback | Exposing the team REST API to other machines. **Security-sensitive.** | Wrong value → still loopback (silent). Public bind without keys/firewall exposes the API. | `[TeamHost][SECURITY] OPENLLM_TEAM_HOST_PUBLIC=1 — binding 0.0.0.0:<port>. Ensure per-client gateway keys and a firewall policy are in place.` then `[TeamHost] Starting on 0.0.0.0:<port>`. The bearer token is never logged — it is returned once to the `start_team_host` caller. |
| `OPENLLM_TEAM_HOST_ORIGINS` | Comma-separated extra CORS origins appended to the built-in Tauri/localhost list. | unset → built-in list only | Browser clients from non-default origins. | Invalid origins are dropped silently; a missing origin shows as a browser CORS error, not an app error. | None. |
| `OPENLLM_LEGACY_GATEWAY_TOKEN` | **Live but opt-in**: set to `1`/`true` to accept the deprecated shared team token at the gateway. The fallback is least-privilege — `models:read` scope only (it cannot spend inference budget). Per-client keys are the supported path. | unset/any other value → OFF | Temporary compatibility with old scripts that still send the shared token. | With the flag off (default) a shared bearer token is rejected as invalid; with it on, only model discovery is permitted. Never log the token. | None — the flag is read silently by `gateway::legacy_token_enabled()` (gateway.rs:33-40, 200). |
| `OPENLLM_D1_API_TOKEN` | Cloudflare D1 bearer token for the model catalogue/recommendations. Runtime → legacy `OPENLLM_D1_READ_TOKEN` → compile-time value. | unset → no token, fails closed | D1-backed catalogue/recommendations. | `Cloudflare D1 API token is not configured; set OPENLLM_D1_API_TOKEN at runtime or compile time` | No success line; check the error line above on first catalogue request. |
| `OPENLLM_D1_ACCOUNT_ID` | Cloudflare account ID used to build the D1 query URL. Runtime → compile-time (`option_env!`). | unset/empty → fails closed | D1-backed catalogue/recommendations. | `Cloudflare D1 account/database IDs are not configured; set OPENLLM_D1_ACCOUNT_ID and OPENLLM_D1_DATABASE_ID at runtime or compile time` | None; the error above appears on first catalogue request. |
| `OPENLLM_D1_DATABASE_ID` | D1 database UUID used to build the D1 query URL. Runtime → compile-time (`option_env!`). | unset/empty → fails closed | D1-backed catalogue/recommendations. | Same "account/database IDs are not configured" error. | None. |
| `OPENLLM_SUPABASE_URL` | Supabase project URL for the release-manifest service. Runtime wins over compile-time. | debug build: built-in project URL; release build: empty | Release-manifest / release checks. | `Release manifest service is not configured: set OPENLLM_SUPABASE_URL and OPENLLM_SUPABASE_ANON_KEY` | No success line; the error above appears when the manifest is requested. |
| `OPENLLM_SUPABASE_ANON_KEY` | Public anon key paired with the URL above. Runtime wins over compile-time. | empty | Release-manifest / release checks. | Same "Release manifest service is not configured" error. | None. |
| `OPENLLM_RECEIPT_KEY_DIR` | Overrides the directory holding the action-receipt Ed25519 key `receipt-signing.key` (test/CI override). | `<local app-data>/openllm-studio/` | Hermetic tests/CI, or relocating the receipt key. | Unreadable dir → key read/write errors during receipt signing; a new key is generated if absent. | None. |
| `OPENLLM_TRUSTED_SIGNING_PUBKEY` | 64-hex Ed25519 **public** key pinning passport/receipt signatures. Takes precedence over the on-disk anchor file. Empty/whitespace = no anchor (`self-attested`). | unset → check `<app_data>/openllm-studio/trusted-signing.pub` | Independently attributable passports; CI/offline verification. | Present-but-malformed (wrong length, non-hex, invalid curve point) → **fails closed**: verification errors / `unverifiable` verdict. Never silently downgraded to self-attested. | None on startup; the error appears on passport/PDF verification and in `anchor_status`. |
| `OPENLLM_TRUST_ANCHOR_DIR` | Test/CI override for the directory containing `trusted-signing.pub`. | unset → OS local app data | Hermetic tests that need a per-test anchor directory. | Unreadable/missing dir → `not_configured`; symlinked anchor file → `malformed` (refused). | None. |
| `OPENLLM_ENVIRONMENT` | `production`/`prod` requires every gateway client key to be bound to an approved use-case intake (`intake_id` + `approval_json`). | unset → sandbox (unbound developer keys allowed) | Production gateway key governance. | Missing binding in production → `Production gateway keys must be bound to an approved use-case intake…`; no key is issued. | None. |
| `OPENLLM_NOTARY_KEY_DIR` | Overrides the directory holding the shared notary `receipt-signing.key`. | `<data-dir>/com.openllm.studio/` | Relocating the notary key / coordinated tooling. | Unwritable dir → notary signing fails; a new key is generated if absent. | None. |
| `OPENLLM_DISABLE_AUDIT` | `"1"` disables **ordinary** audit events; security events (policy/credential/secret/tamper/tool_call/access_denied) still log. | unset/0 → auditing on | Debugging only. Leaving it on breaks the audit trail. | Missing audit rows; no error. | None. |
| `OPENLLM_SSO_REDIRECT_URI` | Pins the allowed SSO callback: `configure_sso` requires an exact normalized match. | unset → no pin (release still requires HTTPS or loopback) | Locking the IdP callback in production. | `redirect_uri must match the configured callback '<expected>'` | None on startup; emitted when SSO is configured. |
| `OPENLLM_ENFORCE_GATING` | `"1"`/`"true"`/`"yes"` turns on Rust-side license/subscription enforcement. Off = all gates pass through, no usage counted. Fallback: DB `enterprise_config.gating_enabled`. | unset/0 → gating off | Monetized / enterprise-enforced deployments. | With gating on and no valid license, features fall back to Free tier. | None. |
| `OPENLLM_LICENSE_PUBKEY` | Base64url, unpadded 32-byte Ed25519 **public** key for license tokens. Baked in at build time; runtime value honored in **debug builds only**. | built-in key at compile time, else none | Activating Pro/Team/Enterprise tiers. | `This build can't verify licence keys. Install the official release, then activate your key again.` | None on startup; the error appears on activation. |
| `OPENLLM_AIR_GAPPED` | `"1"`/`"true"` forces air-gapped launch; otherwise the stored `deployment_config.air_gap` is used. | unset/0 → stored config (default `false`) | Air-gapped appliances. | Wrong value flips only the app's air-gap *state flag*; it is not a network firewall — see OPS_RUNBOOK. | `Air-gapped launch: true` (tracing INFO — hidden in release unless `RUST_LOG=info`). |
| `OPENLLM_LLAMA_SERVER_PATH` | Absolute path to `llama-server` / `llama-server.exe`; overrides binary auto-detection. | unset → bundled/candidate binary | Custom/relocated inference binary. | Nonexistent path is ignored → auto-detection; if no binary is usable, model start fails. | None specific; a missing binary surfaces as a model-start error. |

## Bootstrapping the signing trust anchor

The app signs action receipts and Compliance Passports with a device Ed25519
key. To move a verifier from `self-attested` to a pinned, attributable verdict:

1. Generate and export the first passport on the device that produces evidence.
2. Copy **only** `signing_public_key` (64 hex characters) out of that JSON.
   Never copy `receipt-signing.key` or any other private material; no private
   key is generated or shipped by this procedure.
3. Configure the pin on every verifier:
   - write the hex value to `<app_data>/openllm-studio/trusted-signing.pub`
     (one line, no PEM header), or
   - set `OPENLLM_TRUSTED_SIGNING_PUBKEY=<same-hex>` in the environment.
   Environment wins over the file. `OPENLLM_TRUST_ANCHOR_DIR` relocates the file
   only for tests/CI. Deployment wiring: `deploy/docker-compose.yml`,
   `deploy/helm/values.yaml`, `deploy/ecs/task-definition.json` and
   `deploy/terraform/variables.tf`.
4. Verify: `verify --passport passport.json --anchor <same-hex>`, or call the
   app verifier and read `trust`, `anchor_status` and `reasons`.

A missing anchor is honestly reported as `self-attested`. A present but
malformed anchor is a configuration error: verification fails closed with an
explicit reason (`anchor_status: "malformed: …"`) and is never downgraded.

## Resolution rules worth knowing

- **Runtime beats compile-time.** Most cloud settings are resolved as
  `std::env::var(...)` → `option_env!(...)` → built-in/default. `OPENLLM_LICENSE_PUBKEY`
  is the exception: release builds ignore the runtime value entirely.
- **Truthy spellings differ.** Team-host, air-gap and the legacy gateway token
  accept `"1"` or `"true"`; gating also accepts `"yes"`; audit disable accepts
  only `"1"`. Values that don't match are treated as "off" — never rely on an
  unrecognized spelling.
- **Empty values are usually treated as unset.** Several resolvers filter empty
  strings; `.env.example` keeps every line commented for exactly this reason.
- **Two independent key directories.** Action receipts (`OPENLLM_RECEIPT_KEY_DIR`)
  and notary receipts (`OPENLLM_NOTARY_KEY_DIR`) default to different locations.
  Back up both — see `docs/OPS_RUNBOOK.md`.

## Verifying settings at startup (release builds)

Look for this sequence in the app log file (`[SETUP] Log file: <path>`) or stderr:

```
=== TAURI APP STARTING ===
[SETUP] Log file: <path>            # release only
[SETUP] App data directory: <path>
[SETUP] Database path: <path>/openllm_studio.db
Air-gapped launch: <true|false>     # only with RUST_LOG=info, or in debug
[SETUP] step: LicenseManager::new...
[SETUP] step: license loaded
[TeamHost] Starting on <ip>:<port>                      # only if the host was started
```

If a cloud-backed feature is unavailable, capture the exact error strings in the
table above before escalating — they identify the missing variable directly.
For container/service deployment, also see `.env.example` (the copy-safe
template) and `docs/OPS_RUNBOOK.md` (rollback, air-gap, egress and key loss).
