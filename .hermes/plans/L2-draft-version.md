# L2 — multi-backend speed (verifiable subset)

Status: user said "go for it". Plan (grok-local-inference-optimization.md L2, lines 283-326)
says L2 is "1-3 weeks" and "only if product wants fastest per-silicon."

DEFERRED (not feasible on this Windows/NVIDIA host; require product approval per plan L498):
- L2.1 MLX (macOS-only, separate server)
- L2.2 exllamaV2 (separate model format/server)

IMPLEMENTING (operate on existing llama.cpp path; compile + structurally verifiable here):
- L2.4 Real draft/MTP speculative: replace blind ngram with a model-specific
  draft ALLOWLIST (--model-draft + optional --mtp). Default = no speculative
  (preserves L0 opt-in-off). optimization.rs: add DraftSpec + DRAFT_ALLOWLIST
  + resolve_draft_spec(model_path, model_root). local_runtime.rs spawn: if
  draft_spec Some -> --model-draft (+ --mtp), else nothing.
- L2.3 Binary update channel (safe part): capture + log llama-server version.
  Add parse_version() pure helper (unit-tested logic) + runtime_version() cmd.
  Full "Check for updates" (network) deferred.

VERIFY: cargo check (compiles + tests compile), optimization_check example 18/18,
npm run build. Rust unit tests can't RUN here (cargo test --lib -> 0xC0000139);
that blocker is environmental + pre-existing.
