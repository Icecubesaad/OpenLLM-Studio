# Grok plan: NVIDIA workstations & “local LLM” boxes (DGX Spark and peers)

**Date:** 2026-07-09  
**Status:** Hardware/platform support plan — **not** implemented as a first-class product target  
**Scope:** Running OpenLLM Studio **local GGUF / llama.cpp inference** on NVIDIA machines marketed for desktop/local AI.  
**Out of scope here:** General plan-implementation gaps → `grok-implementation-gaps.md`. Agent UI speed → `grok-agent-speed-optimization.md`. Generic llama.cpp flags → `grok-local-inference-optimization.md`.

---

## 1. Purpose

NVIDIA and partners sell several “run large models locally” machines. They are **not** the same as a typical Windows + RTX 4090 gaming PC. This doc answers:

1. What these machines are.
2. Whether OpenLLM Studio works **today**.
3. What to build so local inference is correct and fast on them.
4. Implementation checklist for engineers (including smaller models).

---

## 2. Hardware classes (2025–2026 market)

### 2.1 DGX Spark (personal Grace Blackwell)

| Property | Typical value |
|----------|----------------|
| Positioning | Desktop “AI supercomputer,” local train/infer |
| CPU | **ARM64 (aarch64)** Grace (e.g. 20 cores X925+A725) |
| GPU | **GB10 Blackwell**, compute capability **sm_121** (not sm_89 Ada, not sm_100 B100) |
| Memory | **~128 GB unified** LPDDR5x (CPU+GPU coherent) |
| OS | Usually **Ubuntu 24.04** |
| CUDA | Ecosystem often wants **CUDA 13.x** |
| Form | Compact NUC-like chassis |

**Implications for OpenLLM:**
- App must ship **linux-aarch64**, not only x86_64.
- llama-server must be built for **aarch64 + sm_121** (or a binary that includes that arch).
- “VRAM” detection is **unified memory** — do **not** treat as tiny iGPU shared memory and force CPU-only.
- Software stack has been **early / painful** (community reports of CUDA/sm_121 tooling gaps). Expect build/runtime friction.

References:
- Product: https://www.nvidia.com/en-us/products/workstations/dgx-spark/
- Hardware overview: https://docs.nvidia.com/dgx/dgx-spark/hardware.html
- Community setup notes (sm_121, aarch64, CUDA 13): e.g. https://github.com/natolambert/dgx-spark-setup
- Architecture notes (sm_121 vs sm_100/sm_120): https://www.backend.ai/blog/2026-02-is-dgx-spark-actually-a-blackwell
- Ecosystem friction discussions: LocalLLaMA / CUDA software threads on Spark (search “DGX Spark sm_121”)

### 2.2 “Pro” NVIDIA workstations (x86 + discrete GPU)

Examples of the **class** (exact SKUs change):

| Class | Examples (illustrative) | Arch | Memory model |
|-------|-------------------------|------|--------------|
| RTX desktop / creator | RTX 4090 / 5090, RTX Ada/Blackwell cards | **x86_64** | Discrete VRAM |
| RTX PRO / workstation GPUs | RTX PRO 6000 Blackwell-class, etc. | **x86_64** | Large discrete VRAM (e.g. 48–96 GB class) |
| DGX Station / rack (if used “locally”) | Datacenter-adjacent | Often **x86_64** + multi-GPU | Large VRAM, multi-GPU |

**Implications:**
- Closest to current OpenLLM **Windows/Linux x64 CUDA** path.
- Main gaps: **CUDA version** (12.4 vs 13.1 binaries), **GPU arch** in the build (`sm_89`, `sm_120`, …), driver/toolkit match, multi-GPU (optional later).

### 2.3 Comparison table (product)

| Machine class | App binary needed | Runtime binary needed | OpenLLM today |
|---------------|-------------------|------------------------|---------------|
| Win + RTX 40xx/50xx | windows-x64 | CUDA 12/13 **x64** + matching sm_XX | **Primary path** |
| Linux x64 + RTX | linux-x64 | CUDA linux-x64 | **Supported in theory** (CI Ubuntu) |
| **DGX Spark** | **linux-arm64** | **CUDA aarch64 + sm_121** | **Not first-class** |
| Mac | macOS arm64 | Metal (or future MLX) | Separate path |

---

## 3. Will “implement `grok-local-inference-optimization.md`” make Spark work?

### No.

| Layer | Optimization plan (L0–L1 flags) | Spark requirement |
|-------|----------------------------------|-------------------|
| Flags (`--parallel 1`, flash, KV, no-mmap) | Helps **after** server runs | Secondary |
| Correct `llama-server` binary for arch+sm | Not solved by flags | **Primary** |
| Unified memory detection | Not solved by flags | **Primary** |
| Tauri **aarch64** app package | Not in L0–L1 | **Primary** |
| CUDA 13 toolkit/driver match | Binary packaging | **Primary** |

**Order of work for Spark:** platform support **first**, then apply L0–L1 flag defaults from the local-inference plan.

**For ordinary NVIDIA workstations (x86 + RTX):** implementing L0–L1 **does** improve speed on machines that already run your CUDA binary correctly — still verify **CUDA version + sm_ arch** of the downloaded zip.

---

## 4. OpenLLM codebase: current state vs these machines

### 4.1 What exists

| Capability | Status |
|------------|--------|
| NVIDIA backend enum | Yes (`GpuBackend::Nvidia`) |
| Binary variants `Cuda12_4`, `Cuda13_1` | Yes (`llama_binaries.rs`) |
| Linux URL with `arm64` suffix | Paths like `cuda-12.4-arm64.zip` / `cuda-13.1-arm64.zip` **if published** |
| Recommend Nvidia+Linux | Prefers **Cuda12_4** first — may be wrong for Spark (want 13.x) |
| Spawn: flash, KV, parallel, no-mmap, fit fields | L0/L1-style flags in `local_runtime` / `optimization` |
| Dedicated vs shared memory | `is_shared_memory` + VRAM heuristic |

### 4.2 Failure modes on Spark / odd workstations

| Failure | Cause | Symptom |
|---------|--------|---------|
| Wrong arch binary | x64 zip on aarch64 | Exec format error / falls to CPU |
| Wrong CUDA arch in binary | Built without sm_121 | Kernel load fail / silent CPU |
| CUDA 12 binary on CUDA 13-only host | Toolkit mismatch | Runtime linker errors |
| Unified memory classified as weak iGPU | `is_shared_memory` + low “VRAM” | `num_gpu: 0` → **CPU-only**, terrible speed |
| Multi-GPU ignored | Single-device selection only | Leaves cards idle (PRO workstations) |
| App not built for arm64 | Only x64 releases | Cannot install Studio |

### 4.3 Detection pseudocode (target)

```text
IF nvidia-smi exists:
  read name, total memory, driver, compute capability if available
IF memory is unified / GB10 / "Spark" in name OR platform aarch64+NVIDIA:
  mark memory_model = Unified
  do NOT force CPU-only solely because is_shared_memory
  prefer Cuda13_x binary if available
  set num_gpu = -1 or fit-based when memory >> model
IF discrete RTX with dedicated VRAM:
  existing dedicated GPU path
```

---

## 5. Implementation plan (for engineers / small models)

### Phase N0 — Document & detect (1–2 days)

**Goal:** Know what machine we’re on; don’t ship false “GPU ready.”

1. **Hardware report fields** (extend `HardwareInfo` or diagnostics JSON):
   - `cpu_arch`: x86_64 | aarch64
   - `cuda_driver_version` (optional parse)
   - `gpu_compute_capability` if detectable
   - `memory_model`: Discrete | Unified
   - `recommended_binary_variant`
2. **UI / Settings → Runtime diagnostics:** show the above so support can debug.
3. **Binary recommendation rules:**

```text
linux + aarch64 + nvidia → prefer Cuda13_1 arm64 (then 12.4 arm64)
linux + x86_64 + nvidia → prefer matching toolkit (13.1 if driver new, else 12.4)
windows + nvidia → existing; prefer 13.1 when driver supports
```

**Files (likely):**
- `src-tauri/src/hardware.rs`
- `src-tauri/src/llama_binaries.rs` (`recommend_binary`)
- Settings / hardware UI components

**Acceptance:**
- [ ] Diagnostics shows arch + GPU name + memory model on a normal PC.
- [ ] On a mock “Spark-like” profile, recommendation is CUDA 13 arm64, not CPU.

### Phase N1 — Ship binaries that actually run (1–2 weeks, ops-heavy)

**Goal:** Publish real artifacts, not empty path strings.

1. Build or obtain **llama-server** for:
   - `linux-x64` CUDA 12.4 / 13.1 (existing)
   - `linux-arm64` CUDA 13.x with **sm_121** (Spark)
   - Windows x64 CUDA 12/13 (existing)
2. Upload to R2 (or current CDN) at the paths `llama_binaries.rs` expects.
3. Version file: `version.txt` with llama.cpp commit + CUDA arch list.
4. Smoke: `llama-server --version` and one `llama-bench` or short chat on real hardware.

**Acceptance:**
- [ ] Download + extract + run on target class (at least one x64 RTX and, when available, Spark).
- [ ] Logs show GPU layers loading (not all CPU).

**If you cannot build sm_121 yet:**  
Document “DGX Spark: experimental — use system llama-server path override” rather than claiming support.

### Phase N2 — Unified memory spawn policy (2–4 days)

**Goal:** Don’t force Spark onto CPU.

1. In `OptimizationCalculator::compute_spawn_params`:
   - If `memory_model == Unified` and total memory ≥ 32 GB and NVIDIA: treat as **GPU capable**.
   - Use large `num_ctx` carefully (unified still limited by bandwidth).
   - Prefer flash-attn on; speculative still default **off** (see local-inference plan).
   - KV: start with `q8_0` for large contexts to free weight placement.
2. Allow override: “Force CPU” for debugging.
3. Consider `--fit on` experimental on large unified memory boxes.

**Files:** `optimization.rs`, `local_runtime.rs`, settings.

**Acceptance:**
- [ ] Simulated unified NVIDIA profile gets `num_gpu: -1` (or fit), not `0`.
- [ ] Agent tool call works with local model.

### Phase N3 — App packaging for linux-aarch64 (1 week+)

**Goal:** Users can install OpenLLM Studio on Spark Ubuntu.

1. CI matrix job: `ubuntu-24.04-arm` or self-hosted aarch64 runner.
2. Tauri build for `aarch64-unknown-linux-gnu`.
3. AppImage/deb artifacts in release workflow.
4. Docs: install NVIDIA drivers / CUDA notes for Spark.

**Acceptance:**
- [ ] Release asset for linux-arm64 exists.
- [ ] Opens UI on Spark (or equivalent aarch64 Linux + NVIDIA).

### Phase N4 — Workstation extras (optional)

| Feature | When |
|---------|------|
| Multi-GPU tensor split | Multi-card PRO boxes |
| Explicit GPU picker already exists | Extend for multi-GPU |
| System `llama-server` override path | Escape hatch for custom CUDA builds |
| vLLM sidecar mode | Only if multi-session serving is a product goal |

---

## 6. Flag defaults for NVIDIA workstations (after N0–N2)

Reuse `grok-local-inference-optimization.md` L0/L1:

| Flag | Discrete RTX (x64) | DGX Spark (unified) |
|------|--------------------|---------------------|
| `-ngl` | -1 or fit | -1 or fit (**not** 0) |
| `--flash-attn on` | Yes | Yes |
| `--parallel 1` | Yes (single-user agent) | Yes |
| `--no-mmap` | Yes (GPU) | Benchmark both |
| Speculative ngram | Off by default | Off by default |
| Prompt cache | On | On |
| KV | auto q8 for long agent ctx | q8 recommended (big memory still benefits) |
| `--fit` | Experimental | Worth trying |

---

## 7. What OpenLLM should **not** claim

| Claim | Reality |
|-------|---------|
| “Works on DGX Spark” | Only after N1+N2+N3 green on real hardware |
| “Fastest local inference on Spark” | Need benches vs Ollama/LM Studio/vLLM on same box |
| “All Blackwell = same binary” | sm_100 / sm_120 / sm_121 differ |
| “128 GB VRAM like discrete” | Unified memory bandwidth ≠ HBM discrete |

---

## 8. Test matrix

| Machine | App | Runtime | Test |
|---------|-----|---------|------|
| Win + RTX 4090/5090 | windows-x64 | CUDA 12/13 x64 | Load 7B–70B quant; agent edit; metrics |
| Linux x64 + RTX | linux-x64 | CUDA x64 | Same |
| **DGX Spark** | linux-arm64 | CUDA arm64 sm_121 | Load 70B+ quant; agent edit; confirm GPU layers |
| Multi-GPU PRO | linux/win x64 | CUDA | Optional second GPU |

Fill:

```text
Device: ________
Driver: ________
Binary variant: ________
Model: ________ quant: ________
TTFT: ____ PP: ____ TG: ____
Agent “edit file” wall: ____ s
GPU confirmed: Y/N (log evidence)
```

---

## 9. Priority if resources are limited

```text
1. Keep x86 NVIDIA workstations solid (current users)
2. N0 detection + correct CUDA 12 vs 13 recommendation
3. N1 publish real arm64+sm_121 binary only if Spark is a committed target
4. N2 unified memory spawn policy
5. N3 arm64 app package
6. Marketing / docs only after one successful Spark smoke
```

If Spark is **not** a committed product target: implement only **N0** (honest diagnostics) + document “unsupported; bring your own llama-server.”

---

## 10. Relation to other grok docs

| Doc | Use together with this |
|-----|-------------------------|
| `grok-local-inference-optimization.md` | Flags once Spark/workstation runtime works |
| `grok-multiplatform-audit.md` | Add linux-arm64 to release matrix when N3 starts |
| `grok-implementation-gaps.md` | General software gaps (no Spark focus) |
| `grok-agent-speed-optimization.md` | Agent loop still dominates feel even on 128 GB boxes |

---

## 11. Bottom line

| Machine | “Implement local-inference .md only” | What you actually need |
|---------|--------------------------------------|-------------------------|
| **Typical NVIDIA PC/workstation (x86)** | **Helps speed** if CUDA binary already works | L0/L1 + correct CUDA zip for GPU gen |
| **DGX Spark** | **Does not enable support** | **aarch64 app + sm_121 CUDA server + unified-memory policy** first |

Treat DGX Spark and peer “local LLM workstations” as an **explicit platform track (phases N0–N3)**, not a free side effect of generic optimization plans.
