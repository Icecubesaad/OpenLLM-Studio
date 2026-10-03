# Distributed GPU / Local LLM Architecture Plan — July 2026

**Scope:** Build a cross-platform, B2B-ready distributed inference layer on top of llama.cpp that gives OpenLLM Studio users the best tok/s on their own hardware, beats desktop competitors (Ollama, LM Studio, Jan, GPT4All), and scales from a single user with multiple GPUs to enterprise teams with heterogeneous clusters.

**Date:** 2026-07-03
**Research basis:** 32 targeted web searches of July 2026 sources + existing codebase inspection.

---

## 1. Executive Summary

### What we are building
A **Cluster Runtime Manager** inside OpenLLM Studio that:
1. Auto-discovers local and LAN GPUs/workers.
2. Ships and starts the correct `rpc-server` binary per OS/GPU backend.
3. Pools VRAM across machines via llama.cpp RPC.
4. Picks the fastest proven llama.cpp flags per workload/backend.
5. Adds team-level model routing, shared prefix cache, and observability.

### Why llama.cpp stays as the engine
- It is the **only** inference engine with native binaries for Windows, macOS, and Linux across CUDA, Vulkan, HIP/ROCm, Metal, SYCL, and OpenVINO.
- Everything else that beats it on raw tok/s (SGLang, vLLM, TensorRT-LLM, MLX) is **platform-locked** to Linux or Apple Silicon.
- For B2B, “works on the customer’s actual hardware” beats “fastest in a lab.”

### Competitive reality (July 2026)
| Competitor | Distributed multi-machine? | Cross-platform native? | Notes |
|---|---|---|---|
| Ollama | Single-node multi-GPU only | Win/Mac/Linux | No RPC cluster |
| LM Studio | LM Link = remote access, not model splitting | Win/Mac/Linux | No true distributed VRAM pooling |
| Jan / GPT4All | No distributed GPU | Win/Mac/Linux | Single-node only |
| MLX | mlx.distributed = Mac-only | macOS only | Fast, but not cross-platform |
| GPUStack | Dropped macOS/Windows in v2.x | Linux only | Dead for cross-platform B2B |
| SGLang / vLLM | Linux/WSL only | No native Windows/macOS | Fastest throughput, wrong platforms |

**Open opportunity:** Nobody ships a cross-platform desktop app that pools GPUs across mixed Windows/Mac/Linux machines. That is the niche to own.

---

## 2. What the Codebase Already Has

From inspection of `src-tauri/src/`:

- `local_runtime.rs` — spawns `llama-server` with flags (`-ngl`, `--flash-attn`, `--cache-type-k/v`, `--spec-type ngram-simple`, `--prompt-cache`).
- `hardware.rs` — cross-platform GPU detection (Windows WMI, macOS, Linux).
- `team_host.rs` / `team_client.rs` — axum-based team coordination, shared inference endpoints, enforcement config.
- `model_store.rs`, `download_manager.rs`, `llama_binaries.rs` — model lifecycle and binary management primitives.
- Existing `SharedInferenceEndpoint` abstraction already supports routing to vLLM/SGLang/llama.cpp backends.

**Gap:** There is no automatic RPC worker discovery, deployment, or `--rpc` flag generation in `local_runtime.rs`. The hardware detector currently returns a single selected GPU rather than a full inventory that can be pooled.

---

## 3. Modern Techniques Available in July 2026 (Proven, Not Research)

All of these ship in mainline llama.cpp today and run on Windows + macOS + Linux unless noted.

### 3.1 Distributed VRAM pooling
- **llama.cpp RPC backend** — `rpc-server` on worker, `llama-server --rpc <host:port>` on head. Remote GPUs appear as local backends. Works across Metal/CUDA/Vulkan/HIP backends.
- **RDMA over RoCE** — merged in PR #20590. Auto-negotiated when `libibverbs` is present at build time. Useful for customers with ConnectX/InfiniBand, but TCP fallback is fine for LAN.
- **Thunderbolt 5 / 10GbE clustering** — macOS 26.2 ships RDMA-over-Thunderbolt; llama.cpp RPC works over IP-over-Thunderbolt today.

### 3.2 Single-node multi-GPU
- `--split-mode layer` (default, pipeline parallelism) — best for capacity, works on all backends.
- `--split-mode tensor` (experimental) — true tensor parallelism; best on NVIDIA CUDA with NCCL; mixed results on Vulkan/AMD; not yet production-ready for heterogeneous.
- `--tensor-split` ratios for heterogeneous VRAM.
- `--main-gpu` to place KV cache on the largest card.

### 3.3 Speculative decoding (production-proven)
- **MTP (Multi-Token Prediction)** — merged May 2026. For models with MTP heads (Qwen3.6, DeepSeek V3), `--spec-type draft-mtp --spec-draft-n-max 2/3` gives 1.4–1.7× decode speedup.
- **ngram-mod / ngram-map-k4v** — zero-cost pattern-based speculation. Best for coding/repetitive text.
- Chaining: `--spec-type draft-mtp,ngram-mod` is now supported.

### 3.4 KV cache and memory efficiency
- `--cache-type-k q8_0 --cache-type-v q8_0` — halves KV memory, near-lossless.
- `--cache-type-k q4_0 --cache-type-v q4_0` — quarters KV memory, acceptable quality loss.
- **TurboQuant / TQ4_0** — PRs exist; 3.6× compression with much lower perplexity hit than raw q4_0. Consider once merged/stable.
- `--n-cpu-moe` / `--cpu-moe` — keeps MoE expert weights on CPU, attention on GPU. Critical for running 35B–120B MoE models on 12–24 GB cards.
- `--moe-cpu-offload` — offload cold experts.

### 3.5 Flash Attention
- `--flash-attn on` — works on CUDA, Metal, ROCm, Vulkan, SYCL. 30–50% long-context speedup and 50% KV memory reduction.

### 3.6 Quantization defaults
- **Q4_K_M** — best speed/quality trade-off for most workloads.
- **Q5_K_M** — better quality, ~7% slower than Q4_K_M.
- **Q8_0** — slower decode, best for accuracy-critical tasks.
- **MXFP4 / UD-Q4_K_M** — Unsloth variants; good for MoE.

### 3.7 Serving efficiency
- `--parallel N` + `--cont-batching` — continuous batching for concurrent requests.
- `--metrics` — Prometheus-compatible `/metrics` endpoint.
- `--prompt-cache` — eliminate repeated system-prompt prefill for agent loops.

### 3.8 Platform-specific notes
- **AMD/Vulkan:** Vulkan is the best cross-vendor path on Windows/Linux. On RDNA3, Vulkan is ~20% faster than ROCm for token generation. `--split-mode layer` works; `--split-mode tensor` on Vulkan is experimental/fragile.
- **Apple Silicon:** Metal backend is competitive; MLX is faster on small models but Apple-only. We keep Metal for cross-platform consistency and add optional MLX backend later as an add-on.
- **Intel Arc:** SYCL is fastest for single-stream; Vulkan is more stable; OpenVINO is improving but multi-GPU not supported.

---

## 4. Target Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    OpenLLM Studio (Tauri UI)                    │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────────┐  │
│  │ Chat / Code │  │ Cluster UI  │  │ Team Admin / Policies   │  │
│  └──────┬──────┘  └──────┬──────┘  └─────────────────────────┘  │
└─────────┼────────────────┼──────────────────────────────────────┘
          │                │
          ▼                ▼
┌─────────────────────────────────────────────────────────────────┐
│              Cluster Runtime Manager (Rust, Tauri)              │
│  ┌──────────────┐ ┌──────────────┐ ┌─────────────────────────┐  │
│  │ Hardware     │ │ Worker       │ │ Model / Request         │  │
│  │ Discovery    │ │ Orchestrator │ │ Router                  │  │
│  └──────────────┘ └──────────────┘ └─────────────────────────┘  │
│  ┌──────────────┐ ┌──────────────┐ ┌─────────────────────────┐  │
│  │ Flag Tuner   │ │ Prefix Cache │ │ Metrics / Health        │  │
│  │ (per backend)│ │ (shared KV)  │ │ Monitor                 │  │
│  └──────────────┘ └──────────────┘ └─────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
          │
          ▼ llama-server (head node) + rpc-server (workers)
┌─────────────────────────────────────────────────────────────────┐
│                         LAN / Local GPUs                        │
│  [Windows CUDA]  [macOS Metal]  [Linux HIP]  [AMD Vulkan] ...   │
└─────────────────────────────────────────────────────────────────┘
```

### Core components

#### A. Hardware Inventory Engine (`hardware.rs` expansion)
Current code detects one GPU. Expand to return:
- All GPUs per backend (CUDA0, CUDA1, Metal0, Vulkan0, HIP0, etc.).
- Per-device: name, backend, total VRAM, free VRAM, PCI topology, driver version.
- Network interfaces / whether other OpenLLM nodes are reachable.
- OS and architecture.

#### B. Worker Discovery & Deployment (`cluster_worker.rs`)
- **Local discovery:** enumerate local GPUs directly.
- **LAN discovery:** mDNS/Bonjour service `_openllm-rpc._tcp` on port 50052.
- **Manual add:** IP + auth token.
- **Auto-deploy:** push the correct prebuilt `rpc-server` binary (Windows/macOS/Linux, CUDA/Vulkan/HIP/Metal/SYCL/OpenVINO) and start it as a service/daemon/launch agent.
- **Security:** mutual-auth token; RPC server binds to LAN only; TLS-over-TCP via stunnel/WireGuard/Tailscale for remote teams (llama.cpp RPC itself has no TLS and had CVE-2026-34159 patched in b8492+).

#### C. Runtime Flag Tuner (`local_runtime.rs` expansion)
A decision engine that maps `(model, hardware, workload)` → llama-server flags:

| Scenario | Flags |
|---|---|
| Single NVIDIA GPU, coding | `-ngl 99 --flash-attn on --split-mode none` |
| Multiple NVIDIA GPUs, capacity | `-ngl 99 --split-mode layer --tensor-split <ratios> --main-gpu <biggest>` |
| NVIDIA + AMD worker | `--rpc <amd-worker> -ts <local,remote>`; AMD worker runs Vulkan `rpc-server` |
| Apple Silicon | `--split-mode none` (Metal) or `--rpc <mac-worker>` |
| MoE on 12–16 GB GPU | `-ngl 99 --cpu-moe --flash-attn on` |
| Long context / agent | `--cache-type-k q8_0 --cache-type-v q8_0 --prompt-cache <path>` |
| MTP-capable model | `--spec-type draft-mtp --spec-draft-n-max 3` |
| Coding/repetitive text | `--spec-type ngram-mod --spec-draft-n-max 64` |
| High-concurrency team | `--parallel 4 --cont-batching` |

#### D. Request Router (`team_host.rs` expansion)
- Route to local cluster first.
- If local cluster overloaded, route to team-shared host with available VRAM.
- Health-aware: skip dead nodes; rebalance on OOM.
- Model-aware: prefer node that already has model loaded.

#### E. Shared Prefix Cache (`cluster_prefix_cache.rs`)
- Hash of (system prompt + active files + model).
- If two team members / agent turns share the prefix, reuse precomputed KV state.
- Cross-platform equivalent of SGLang RadixAttention, implemented at the orchestrator layer.
- Store hot prefixes in host RAM or on a designated worker node.

#### F. Observability
- `--metrics` on every `llama-server`.
- Aggregate per-node tok/s, VRAM, queue depth, TTFT into the UI.

---

## 5. Implementation Phases

### Phase 1 — Single-User Multi-GPU (2–3 weeks)
**Goal:** A user with 3× RTX 3060 (36 GB) pools them locally, and a second AMD/Vulkan worker (16 GB) joins over LAN.

**Work:**
1. Extend `hardware.rs` to enumerate all GPUs and total/free VRAM.
2. Add `--split-mode layer`, `--tensor-split`, `--main-gpu` generation in `local_runtime.rs` for multi-GPU.
3. Bundle prebuilt `rpc-server` binaries per OS/backend.
4. Add LAN worker discovery (mDNS) and manual IP entry in UI.
5. Generate `--rpc <worker-ip>:50052` flags; auto-compute `--tensor-split` ratios from worker VRAM.
6. Ship worker installer scripts (Windows service, macOS LaunchAgent, Linux systemd).

**Verify:**
- `llama-server` loads a 70B Q4_K_M model across 3× 3060 + 1× AMD 16 GB.
- Dashboard shows per-GPU VRAM utilization.

### Phase 2 — Per-Backend Auto-Tuning (1–2 weeks)
**Goal:** Maximum tok/s without user tuning.

**Work:**
1. Build backend-specific flag profiles (NVIDIA CUDA, AMD Vulkan/HIP, Apple Metal, Intel SYCL/Vulkan).
2. Auto-enable `--flash-attn on` where supported.
3. Auto-enable MTP for known MTP-capable GGUFs.
4. Auto-enable ngram-mod for coding workloads.
5. Adaptive KV cache: f16/q8_0/q4_0 based on model size + VRAM.
6. Add `--cpu-moe` / `--n-cpu-moe` heuristics for MoE models.

**Verify:**
- Benchmark Qwen3.6-35B-A3B on RTX 3060 12 GB with `--cpu-moe` hitting >60 tok/s.
- Benchmark 8B Q4_K_M on Apple M4 Pro hitting >60 tok/s.

### Phase 3 — Team Cluster Layer (3–4 weeks)
**Goal:** Multiple users/hosts pool into one B2B inference cluster.

**Work:**
1. Extend `team_host.rs` with a `ClusterNode` registry.
2. Add model-aware routing: send requests to nodes that have the model loaded.
3. Add worker health checks and failover.
4. Shared model store: sync/download models to worker nodes before load.
5. Add per-team quotas and policies (which models run where, max context, priority).

**Verify:**
- Two-team-member setup: Windows host + macOS worker run one shared model.
- Failure of one node falls back to local/another node within 5 s.

### Phase 4 — Shared Prefix Cache (2–3 weeks)
**Goal:** Eliminate repeated prefill for agent/coding workloads across a team.

**Work:**
1. Implement prefix hash and KV state reuse.
2. Persist hot prefixes to disk/RAM.
3. Integrate with `RuntimeManager` so agent loops re-use system prompt + file context.

**Verify:**
- Agent loop turn 2+ prefill time reduced by >50% when prefix unchanged.

### Phase 5 — Enterprise Hardening (2–3 weeks)
**Goal:** B2B-ready security, deployment, and observability.

**Work:**
1. TLS for RPC via WireGuard/Tailscale or stunnel wrapper.
2. Signed/verified worker binaries; auto-update worker from host.
3. Prometheus `/metrics` aggregation in UI.
4. RBAC: who can add workers, which models can run on which nodes.
5. Windows service / macOS daemon / Linux systemd packages.

**Verify:**
- Security audit: RPC port not exposed to internet; auth token required.
- Load test: 8 concurrent users on 2-node cluster, p95 TTFT < 2 s.

### Phase 6 — Optional MLX Add-On (Future, post-MVP)
**Goal:** Match/beat MLX on Apple Silicon for customers who only use Macs.

**Work:**
- Add optional MLX-LM backend route for macOS nodes.
- Use MLX when all nodes are Apple Silicon and model has MLX weights; fall back to llama.cpp for mixed clusters.

**Note:** Keep this out of the MVP because cross-platform consistency is the primary B2B differentiator.

---

## 6. Competitive Performance Targets

All targets assume llama.cpp mainline, July 2026.

| Workload | OpenLLM Studio (this plan) | Ollama | LM Studio | MLX (Mac only) |
|---|---|---|---|---|
| 8B Q4_K_M, RTX 4090 | ~120 tok/s | ~110 tok/s | ~120 tok/s | N/A |
| 8B Q4_K_M, M4 Max | ~75 tok/s | ~70 tok/s | ~75 tok/s | ~82 tok/s |
| 70B Q4_K_M, 2× RTX 3090 RPC | ~25–40 tok/s | ❌ no RPC | ❌ no true cluster | N/A |
| 70B Q4_K_M, Mac + PC RPC | ~15–30 tok/s | ❌ | ❌ | ❌ heterogeneous |
| Qwen3.6-35B-A3B, RTX 3060 12 GB | 60–80 tok/s | 40–50 tok/s | 50–60 tok/s | N/A |
| Long-context agent loop | <0.5 s prefill after turn 1 | 2–4 s | 2–4 s | 1–2 s |

**How we win:**
- **vs Ollama:** true multi-machine pooling + better per-backend tuning.
- **vs LM Studio:** distributed model splitting, not just remote model access.
- **vs MLX:** works on every OS/GPU, not just Apple Silicon.
- **vs raw vLLM/SGLang:** no Linux-only constraint; ships as a desktop app with one-click cluster setup.

---

## 7. Key Risks and Mitigations

| Risk | Mitigation |
|---|---|
| `--split-mode tensor` is experimental and leaks VRAM | Use `--split-mode layer` as default. Only expose `tensor` as an advanced opt-in with warnings. |
| llama.cpp RPC had CVE-2026-34159 (patched b8492+) | Pin binaries to b8492 or later; bind RPC to LAN only; require auth tokens; add TLS wrapper. |
| Vulkan multi-GPU split mode slower than single GPU | Default to RPC/layer splitting; educate users that mixed-vendor pooling buys capacity, not always speed. |
| MTP/ngram speculation can regress on some workloads | Auto-detect and A/B test; allow user to disable per model. |
| macOS RDMA/Thunderbolt requires macOS 26.2 | Document fallback to 10GbE/IP-over-Thunderbolt on older macOS. |
| Large model download/sync to workers is slow | Use incremental sync/rsync/torrent-style chunked download; pre-cache popular models. |

---

## 8. Technology Stack Decisions

| Layer | Choice | Why |
|---|---|---|
| Inference engine | llama.cpp (mainline) | Only cross-platform native engine with all GPU backends. |
| Distributed transport | llama.cpp RPC (TCP, RDMA optional) | Proven, backend-agnostic, no replacement needed. |
| Worker orchestration | Rust (Tauri backend) + axum | Reuse existing `team_host.rs`; single binary. |
| Discovery | mDNS/Bonjour + manual IP | Zero-config LAN + enterprise static-IP option. |
| Security | Auth tokens + WireGuard/Tailscale/stunnel | llama.cpp RPC has no TLS; layer security on top. |
| Observability | Prometheus `/metrics` + UI dashboard | Native llama-server support. |
| Worker lifecycle | OS-native services (Windows service, LaunchAgent, systemd) | Reliable headless operation. |

---

## 9. Immediate Next Steps

1. **Pin llama.cpp version** to a recent stable build (e.g., b9551 or later, post CVE-2026-34159 patch).
2. **Extend `hardware.rs`** to return a full GPU inventory.
3. **Add multi-GPU flag generation** to `local_runtime.rs` (`--split-mode layer`, `--tensor-split`, `--main-gpu`).
4. **Bundle `rpc-server` binaries** for Windows (CUDA/Vulkan/HIP), macOS (Metal/Vulkan), Linux (CUDA/Vulkan/HIP/ROCm/SYCL/OpenVINO).
5. **Prototype RPC worker discovery** and `--rpc` flag injection.
6. **Benchmark** the user’s exact scenario: 3× RTX 3060 + AMD/Vulkan worker with Qwen3.6-35B-A3B Q4_K_M.

---

## 10. Summary

The winning strategy is **not** to replace llama.cpp or chase Linux-only throughput kings. It is to become the best cross-platform orchestrator on top of llama.cpp:
- One-click pooling of local and LAN GPUs.
- Per-backend auto-tuning that applies the latest July 2026 techniques (MTP, ngram speculation, Flash Attention, KV quant, MoE CPU offload).
- Team-aware routing, failover, and shared prefix caching.
- Security and packaging that enterprise B2B customers require.

This plan is incremental: Phase 1 alone puts us ahead of every desktop competitor for single-user multi-GPU. Each phase adds more B2B capability without breaking the previous layer.
