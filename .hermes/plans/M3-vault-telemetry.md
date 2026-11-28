# M3 completion — secret vault + opt-in telemetry

User: "if there is any other phase, go for it." Remaining host-independent phases:
- M3.1 secret vault: encrypt MCP `env` secrets at rest (currently plaintext in
  ~/.openllm/mcp.json). KISS AES-256-GCM, machine-local key at
  ~/.openllm/.vault_key (32 random bytes, 0600). Spawn decrypts before passing
  env to child. Commands mcp_encrypt_secret / mcp_decrypt_secret.
- M3.3 telemetry: opt-in only. Count MCP server start success/fail in
  ~/.openllm/telemetry.json when opted in. Commands set_telemetry_opt_in /
  get_telemetry_summary.

R2 (notarization/signing/CI) is infra-gated; not code-verifiable here — defer.

Verify: cargo check + npm run build (Rust unit tests blocked by 0xC0000139).
