# Performance Test Plan — H200 bench + multi-GPU pool (Sep 2026)

Goal: produce the GTM performance numbers for OpenLLM Studio's local-inference
claims, and validate the multi-GPU pool path with real hardware.

## Environment

| Piece | Where | Cost |
|---|---|---|
| Model: Qwen3.8-27B **Q8_0** (29.05 GB, `unsloth/Qwen3.8-27B-GGUF`) | Modal Volume | download once (CPU, cents) |
| llama.cpp b11205 prebuilt (ubuntu-cuda-12.8) | Modal image layer | free (build, CPU) |
| Bench GPU: 1x H200 (141 GB) | Modal | ~$4.54/hr, ~15 min ~= $1.14 |
| Pool GPUs: 2x H200 in one container | Modal | ~$9.08/hr, ~15 min ~= $2.27 |
| Harness (TS agent tests) | this sandbox | free |

Budget guard: stop condition = spend > $15 or any phase erroring twice.

## Phase 1 — Single-GPU bench (H200, Q8)

`scripts/perf/modal_bench.py::run_bench` — llama-server with the exact
RuntimeManager flag set (ngl 999, b 512, fa on, jinja, cache-prompt), then:
1. `llama-bench` (pp512/pp4096, tg128) — the open-source standard numbers.
2. Team-of-10 concurrent streaming load, 3 rounds + 1 long-prefill round
   (TTFT, per-stream tok/s, aggregate tok/s).

## Phase 2 — Harness on agent (H200 serving)

`modal serve scripts/perf/modal_bench.py::llama_serve` (10 slots) -> public URL ->
from this sandbox run the repo's real-model agent suite against it:
`npx tsx tests/agent-performance/run-real-model-test.ts Qwen3.8-27B-Q8_0 <url>`
(the harness takes model + baseUrl as args — no patching).

## Phase 3 — Multi-GPU pool (2x H200, one container)

`scripts/perf/modal_pool.py::run_pool_bench` — llama-server split across 2 GPUs
with our exact `build_gpu_split_flags` output. Runs **tensor mode vs layer mode
on identical hardware** (validates today's adaptive-split decision with data),
each with team-of-10 load. `pool_smoke` validates cheaply first (~$0.50).

Note: Modal 1.5.5 cannot provision cross-container TCP Proxies from code
(dashboard-only). True cross-machine `--rpc` (A100+H100+H200 across containers)
needs a 1-min dashboard step: create Proxy `rpc-pool`, then rerun with
`MODAL_PROXY_NAME=rpc-pool`. The product's LAN cluster path is unaffected —
this is a test-environment limitation, not a product gap.

## Success criteria (team of 10)

- Single H200 Q8 27B: per-stream median >= 20 tok/s at concurrency 10.
- Pool (2 GPUs) tensor mode: aggregate tok/s > single-GPU aggregate by >= 1.4x.
- Tensor mode >= layer mode on aggregate tok/s (validates adaptive split).
- Harness suite: all 5 test groups run; agent completes tool-use cases.

## What this does NOT prove

- Cross-WAN RPC numbers (product clusters are LAN; Modal containers are not).
- AMD/Intel/mixed-vendor splits (Modal is NVIDIA-only).
