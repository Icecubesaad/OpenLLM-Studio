# H200 Cluster Validation Gauntlet — 2026-09-27

## Objective
Prove the multi-GPU pool implementation works and one Qwen3.8-27B deployment
serves a 10-person team, with measured numbers for the capacity model (B2B
ship plan §5.1).

## Environment
- **Driver (this sandbox):** 2 vCPU / 8 GB — harness only (Node/tsx/vitest).
  No local GPU; all inference remote. Evidence: full vitest (1235 tests) +
  vite build ran here today.
- **Modal (auth verified, profile `icecubesaad`):** H200 141 GB on-demand
  ≈ $4.54/hr. **Budget: $30 hard cap, stop at $25.**

## Model + runtime (resolved)
- `unsloth/Qwen3.8-27B-GGUF` → `Qwen3.8-27B-UD-Q4_K_M.gguf` (15.7 GB).
  Fits one H200 with 32k ctx + 10 slots (~20 GB VRAM incl. KV).
- llama.cpp **b11205** prebuilt `ubuntu-cuda-12.8-x64` tarballs (no compile).
  Same quant across all phases for comparability.

## Phases
| Phase | GPUs | Window | ≈ Cost | What |
|---|---|---|---|---|
| P0 | 0 (CPU) | — | <$0.10 | image, volume, model cache, smoke `/v1/models` |
| A | 1×H200 | ≤60 min | ≤$4.5 | llama-bench pp512/2048/8192 tg128; loadgen c=1/4/10; harness gauntlet |
| B | 2×H200 | ≤45 min | ≤$3.5 | loadgen c=10/16; failover drill |
| C | 3×H200 | ≤30 min | ≤$2.3 | scaling confirm c=20 |

Commands: see `scripts/modal/llama_h200.py` header. Stop: `modal app stop openllm-h200`.

## Harness benchmark (open-source gauntlet)
- `tests/agent-performance/run-real-model-test.ts` — accepts any
  OpenAI-compatible baseUrl (argv[2]).
- QA gauntlet: `RUN_QA_LLM_EVALS=1` + `.env.qa` with `QA_BASE_URL` /
  `QA_MODEL` / `QA_API_KEY` (gitignored — never committed).
- AgentCli headless JSONL: steps-to-fix, tokens/run, wall time, pass rate.

## Team-of-10 verdict criteria
- c=10: aggregate decode ≥ 300 t/s (≈30 t/s per interactive coding agent),
  TTFT p95 < 3 s, prompt-cache hits on shared system prompts (--cache-reuse).
- Phase B: failover < 5 s, no dropped streams; 1→2 GPU scaling measurable.
- Gauntlet: pass rate ≥ recorded baseline, zero harness regressions.

## Risks / fallbacks
- `gpu="H200:2"` unavailable → Phase B via 2 containers + `@modal.tcp_server`
  rpc-server (mirrors cluster.rs RPC architecture).
- RTT sandbox↔Modal inflates TTFT; decode t/s unaffected. Record separately.
- $25 spend guard → A+B are must-have; C optional.
- Production parity: Rust `--mlock/--no-mmap` must migrate to `--load-mode`
  before pinning b11205 in `runtime-binaries/` (separate task).

## Results (fill in as phases complete)
- [ ] P0 smoke: ____
- [ ] A bench: pp512=__ tg128=__ | c=1/4/10: agg=__ t/s, TTFT p95=__
- [ ] B pool: agg=__ | failover=__ s
- [ ] C scale: agg=__
- [ ] Gauntlet: pass __/__
