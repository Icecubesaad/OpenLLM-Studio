# Grok plan: Local LLM inference optimization (maximum practical speed)

**Date:** 2026-07-09  
**Status:** Implementation plan (not fully implemented)  
**Scope:** OpenLLM Studio local runtime (`src-tauri/src/local_runtime.rs`, `optimization.rs`, `llama_binaries.rs`). Exclude `zcode/`.  
**Goal:** Make single-user **local** coding-agent inference as fast as practical **per platform**, with measurable gains. Not “fastest in the universe with one binary.”

**Related docs:**
- `grok-agent-speed-optimization.md` — agent UI/prep latency (frontend)
- `grok-identified-gaps.md` — agent product gaps
- `grok-multiplatform-audit.md` — OS packaging

**Audience for implementers:** Including smaller models. Follow the phases, edit the listed files, keep acceptance tests.

---

## 0. How to use this doc (for implementers)

1. Read **§1–2** (metrics + current code).
2. Implement **Phase L0** first (safe defaults).
3. Then **L1** (spawn flags / KV / fit).
4. Then **L2** (platform backends) only if product wants Mac/CUDA “max speed.”
5. Always **measure** with §9 benches before claiming speedups.
6. Do **not** change cloud OpenRouter/Claude/OpenAI paths except shared metrics UI.

---

## 1. What “fastest” means for this product

### 1.1 Metrics (measure all of these)

| Metric | Meaning | Where it shows up for users |
|--------|---------|------------------------------|
| **TTFT** | Time to first token | Delay before stream |
| **PP** | Prompt processing tok/s | Long agent system prompts |
| **TG** | Generation tok/s | Stream after first token |
| **Tool-loop wall time** | User send → useful edit | Coding agent “feel” |
| **Prompt-cache hit** | Reuse of system/tools prefix | Multi-step agent |
| **VRAM / RAM** | Fit weights + KV | OOM / CPU offload thrash |

**Primary product metric:** tool-loop wall time, not peak TG on a 32-token “hi”.

### 1.2 Reality check (July 2026 landscape)

| Hardware / goal | Best-in-class engine | OpenLLM today |
|-----------------|----------------------|---------------|
| Cross-platform GGUF + tools | **llama.cpp** (`llama-server`) | ✅ Default |
| NVIDIA multi-user throughput | **vLLM / SGLang** | ❌ Not needed for single agent |
| NVIDIA dense, fully in VRAM | **exllamaV2** often tops TG | ❌ Not integrated |
| Apple Silicon max TG | **MLX** often 20–40% over llama.cpp Metal | ❌ llama.cpp only |
| CPU / hybrid MoE | llama.cpp + RAM/offload tuning | ⚠️ Partial |

References (context as of ~2026-07):
- Local llama.cpp tuning master guide: https://carteakey.dev/blog/local-inference/local-llm-optimization/ (2026-06-12)
- llama.cpp vs vLLM (single vs multi-user): https://developers.redhat.com/articles/2026/06/15/llamacpp-vs-vllm-choosing-right-local-llm-inference-engine (2026-06-15)
- Apple Silicon stack comparison (MLX vs llama.cpp etc.): https://contracollective.com/blog/llama-cpp-vs-mlx-ollama-vllm-apple-silicon-2026 (2026-04)
- Flash-attn importance in llama.cpp: https://xhinker.medium.com/the-5-llama-cpp-parameters-that-actually-matter-9f2c38b53755
- Apple Silicon flag notes: https://medium.com/@michael.hannecke/tuning-llama-cpp-on-apple-silicon-843f37a6c3dc
- KV cache quant practical guide: https://medium.com/rigel-computer-com/optimize-your-gpu-kv-cache-for-llama-cpp-opencode-co-13b6bc74f5ec
- llama.cpp server docs: https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- Inference engines overview 2026: https://zylos.ai/research/2026-01-15-llm-inference-optimization/
- Continuous batching (throughput, multi-req): https://mbrenndoerfer.com/writing/continuous-batching (2026-01)
- Speculative/ngram can fail to beat baseline (example MoE report): community benches on Qwen3.6 MoE / 3090 (2026) — treat ngram as **optional**, not default gospel

---

## 2. Current OpenLLM implementation (baseline)

### 2.1 Key files

| File | Role |
|------|------|
| `src-tauri/src/local_runtime.rs` | Spawns `llama-server`, streams chat, metrics |
| `src-tauri/src/optimization.rs` | `compute_spawn_params` / settings from hardware |
| `src-tauri/src/llama_binaries.rs` | Downloads CUDA/Vulkan/Metal binaries |
| `src-tauri/src/hardware.rs` | GPU/RAM detection |
| DB / UI | Optimization settings (flash, speculative, prompt cache, ngl, batch, threads, ctx) |

### 2.2 What we already pass to `llama-server` (good)

From `spawn_runtime_process` in `local_runtime.rs` (approx.):

```text
-m <model>
--host 127.0.0.1 --port <port>
-c <num_ctx>
-ngl <num_gpu>          # -1 = all on dedicated GPU
-b <num_batch>
-t <num_thread>
--jinja
--no-warmup
--reasoning-format none
--chat-template-kwargs {"enable_thinking": false}
--cache-type-k / --cache-type-v   # adaptive f16 | q8_0 | q4_0
[--mlock --prio 2]                # conditional
[--flash-attn on]                 # if dedicated GPU path
[--spec-type ngram-simple --spec-draft-n-max 64]  # if speculative on
[--prompt-cache <path> --prompt-cache-all]        # if caching on
```

From `OptimizationCalculator::compute_spawn_params`:

- Dedicated GPU (VRAM > 2, not shared): `num_gpu=-1`, larger batch, **flash on**, speculative on, prompt cache on.
- iGPU/CPU: `num_gpu=0`, smaller batch, flash/spec off, prompt cache on.

### 2.3 Honest score

| Area | Score | Notes |
|------|------:|-------|
| Portability + GGUF agent | 8/10 | Right default engine |
| Flash attn + prompt cache | 8/10 | Correct for agents |
| Adaptive KV | 7/10 | Good; not user-exposed finely |
| Speculative defaults | 4/10 | ngram default-on can regress TG |
| Placement / fit | 5/10 | Blind `-ngl -1`, no `--fit` |
| Apple max speed | 3/10 | No MLX |
| CUDA absolute max TG | 5/10 | No exllama “turbo” path |
| Observability | 5/10 | Metrics exist; UI/bench weak |

**Verdict:** Strong consumer baseline. **Not** maximum milkable speed.

---

## 3. Design principles (do not violate)

1. **Single-user first** — agent is one stream; optimize TTFT/TG/cache, not 64 concurrent users.
2. **Stability over peak** — a 5% TG gain that OOMs agent mid-edit is a loss.
3. **Per-platform SOTA** — Mac ≠ NVIDIA.
4. **Measure before merge** — every flag change needs before/after numbers.
5. **Don’t break tools** — OpenAI-compatible tools + jinja chat templates must keep working.
6. **Cloud path unchanged** unless shared UI metrics.

---

## 4. Implementation phases

---

### Phase L0 — Safe default fixes (1–2 days) — DO FIRST

**Goal:** Stop likely self-inflicted slowdowns; easy flags.

#### L0.1 Speculative decoding: opt-in, not default-on

**Why:** ngram / draft modes often fail to beat baseline on modern MoEs; can lower mean tok/s.

**Files:**
- `src-tauri/src/optimization.rs` — `compute_spawn_params` and `calculate`: set `use_speculative_decoding: false` by default for all paths.
- Settings UI (search `speculative` in `src/components`) — label: “Experimental — benchmark per model”.
- Keep spawn code path that adds `--spec-type ngram-simple` **only when user enables**.

**Acceptance:**
- [ ] Fresh install: speculative **off**.
- [ ] Enabling speculative still spawns with ngram flags.
- [ ] No crash when disabled.

#### L0.2 Force single parallel slot for agent/runtime

**Why:** Multi-slot reserves KV for concurrency; coding agent is one user.

**File:** `local_runtime.rs` `spawn_runtime_process`

**Add after base args (if flag exists in your binary):**

```text
--parallel 1
```

If older binary rejects unknown flags: detect `--help` once or version gate; skip on failure.

**Acceptance:**
- [ ] Server starts with parallel 1 on current downloadable binaries.
- [ ] Single chat still streams.

#### L0.3 Optional `--no-mmap` for dedicated GPU

**Why:** Reduces TG jitter from page faults on many CUDA setups (see local optimization guides).

**Implementation:**
- Add `use_no_mmap: bool` to spawn params (default **true** for dedicated GPU, **false** for low-RAM CPU).
- Spawn: `command.arg("--no-mmap");` when true.

**Acceptance:**
- [ ] GPU path uses no-mmap.
- [ ] CPU path can still mmap (faster cold load sometimes).

#### L0.4 Explicit flash-attn default documentation

Already on for dedicated GPU. Ensure Settings default `flash_attention: true` for GPU profiles cannot be silently false after migrations.

**Acceptance:**
- [ ] GPU spawn log line includes `flash-attn on`.

#### L0.5 Surface metrics in agent UI (minimal)

**File:** wherever inference metrics are stored (`last_metrics` in RuntimeManager).

Show last turn: **PP tok/s, TG tok/s, TTFT ms** in a tiny debug row or Settings → Runtime (even if only in a “Diagnostics” expander).

**Acceptance:**
- [ ] After one local generation, UI shows non-zero metrics when server reports them.

---

### Phase L1 — Placement, KV, MoE (2–4 days)

**Goal:** More weights on GPU, stable long context for agents.

#### L1.1 Wire `--fit` when binary supports it

**Why:** Auto VRAM placement beats naive full offload when KV + weights fight.

**Spawn (when supported):**

```text
--fit on
```

Optional later: `--fit-target 512` (MiB headroom).

**Implementation sketch:**
1. On first launch after binary download, run `llama-server --help` (or known version table).
2. Set `supports_fit: bool` in binary metadata.
3. If true and dedicated GPU: add `--fit on` and consider **not** forcing `-ngl -1` (let fit decide), **or** keep `-ngl -1` only when model fits easily.

**Safer incremental approach:**
- Add Settings: “Auto VRAM fit (experimental)”.
- When on: pass `--fit on` and set `-ngl` to `-1` still, document interaction.

#### L1.2 User-selectable KV cache types

**Today:** automatic by ctx size.

**Add settings:**
- `kv_cache_k`: `auto | f16 | q8_0 | q4_0`
- `kv_cache_v`: same

**Spawn:** keep `--cache-type-k` / `--cache-type-v`.

**Recommended auto policy (document in UI):**

| Free VRAM / situation | K | V |
|----------------------|---|---|
| Plenty, short ctx | f16 | f16 |
| Agent long ctx (32k+) | q8_0 | q8_0 |
| Tight VRAM | q4_0 | q4_0 or q8_0 |

Reference: KV quant practical notes — free VRAM for more layers: https://medium.com/rigel-computer-com/optimize-your-gpu-kv-cache-for-llama-cpp-opencode-co-13b6bc74f5ec

#### L1.3 MoE: `--n-cpu-moe` when applicable

**Why:** Large MoEs keep experts in RAM; bad placement kills TG.

**Implementation:**
1. Detect MoE from GGUF metadata if available (or model name heuristics: `A3B`, `MoE`, `Mixtral`, `gpt-oss`).
2. Settings: `n_cpu_moe: Option<u32>`.
3. Spawn: `--n-cpu-moe N` when set.

#### L1.4 Integrated GPU: try partial offload

**Today:** shared memory → `num_gpu: 0` (CPU only).

**Change:**
- If shared GPU but `vram_gb` or system RAM high, try moderate `-ngl` (e.g. 10–20) **as experimental setting**.
- Default can stay CPU for stability; add “Use integrated GPU (experimental)”.

#### L1.5 `-ubatch-size` (micro-batch)

**Spawn optional:**

```text
-ub <size>   # or --ubatch-size depending on binary
```

Default: leave unset (llama.cpp default) unless Settings set.

**Acceptance L1:**
- [ ] Settings can set KV types and persist.
- [ ] Server starts with new flags on GPU machine.
- [ ] Agent tool call still works (read_file + write_file).

---

### Phase L2 — True multi-backend speed (1–3 weeks)

Only if product goal is “fastest local on each silicon.”

#### L2.1 Apple Silicon: MLX backend (high impact)

**Why:** MLX often faster sustained TG than llama.cpp Metal on M-series (2026 comparisons).

**Design:**
- Trait / enum: `InferenceBackend { LlamaCpp, Mlx }`
- On `target_os = "macos"` + Apple Silicon: prefer MLX when installed/bundled.
- Same OpenAI-compatible HTTP or in-process API → `RuntimeManager` stream path.

**Non-goals for first PR:** full feature parity (tools may need extra work). Start with **chat completion stream**; then tools.

**Acceptance:**
- [ ] Mac can select MLX vs llama.cpp.
- [ ] Side-by-side bench widget shows tok/s.

#### L2.2 Optional CUDA “turbo”: exllamaV2

**When:** dense model fully in VRAM, user opts in.

**Harder:** different model format / server. Treat as separate download + experimental.

#### L2.3 Binary update channel

**Why:** llama.cpp kernels improve continuously (MoE, FA, MTP).

**Work:**
- Version pin + “Check for runtime updates”.
- Prefer official/recent builds matching GPU arch.
- Log binary version in diagnostics.

#### L2.4 Real draft / MTP speculative (model-specific)

Replace blind ngram with:

```text
--model-draft <small_gguf>
# or MTP flags when binary+model support it
```

Only for models with known good draft pairs; ship a small allowlist.

---

### Phase L3 — Agent-aware inference (ties to agent speed doc)

Even perfect TG loses to bad prompts.

| Task | Why |
|------|-----|
| Stable system prompt prefix (don’t reshuffle blocks) | Prompt cache hits |
| Don’t restart server between agent steps | Cache + load cost |
| Cap injected context (already partly done in agent prep) | PP time |
| Warm load model on project open (optional) | Hide cold TTFT |
| Align EFFECTIVE_CTX with actual `-c` | Avoid thrash/compaction lies |

See `grok-agent-speed-optimization.md`.

---

## 5. Exact code change map (L0/L1)

### 5.1 `RuntimeSpawnParams` (or equivalent struct)

Extend with (names suggestive):

```rust
pub struct RuntimeSpawnParams {
    pub num_ctx: i32,
    pub num_gpu: i32,
    pub num_batch: i32,
    pub num_thread: i32,
    pub use_flash_attention: bool,
    pub use_speculative_decoding: bool, // default false after L0
    pub use_prompt_caching: bool,
    // NEW:
    pub use_no_mmap: bool,
    pub parallel_slots: i32,           // default 1
    pub cache_type_k: String,          // "auto" | "f16" | "q8_0" | "q4_0"
    pub cache_type_v: String,
    pub n_cpu_moe: Option<i32>,
    pub use_fit: bool,
    pub ubatch_size: Option<i32>,
}
```

Wire through DB migration only if user-persisted settings need new columns; otherwise keep ephemeral with defaults until UI ready.

### 5.2 `spawn_runtime_process` checklist

Order of args (illustrative — match your binary’s CLI):

```text
-m MODEL
--host 127.0.0.1 --port PORT
-c CTX
-ngl NGL
-b BATCH
[-ub UBATCH]
-t THREADS
--parallel 1
--jinja
--no-warmup
--reasoning-format none
--chat-template-kwargs {...}
--cache-type-k K --cache-type-v V
[--no-mmap]
[--mlock --prio 2]
[--flash-attn on]
[--fit on]
[--n-cpu-moe N]
[--spec-type ... only if enabled]
[--prompt-cache PATH --prompt-cache-all]
```

Log the full argv at info level (redact paths if needed) for support.

### 5.3 Defaults matrix

| Profile | ngl | flash | speculative | no-mmap | parallel | KV auto |
|---------|-----|-------|-------------|---------|----------|---------|
| Dedicated GPU | -1 | on | **off** | on | 1 | f16 short / q8 long |
| CPU only | 0 | off | off | off | 1 | q8 |
| Shared iGPU (stable) | 0 | off | off | off | 1 | q8 |
| Shared iGPU (experimental) | 10–20 | on if Metal/CUDA | off | off | 1 | q8 |

---

## 6. What NOT to do

| Don’t | Why |
|-------|-----|
| Default continuous batching for multi-user | Wrong product; wastes KV |
| Force vLLM as only engine | Bad hybrid consumer fit; heavy deps |
| Always-on ngram speculative | Often slower in 2026 MoE reports |
| Claim “fastest local LLM” without benches | Marketing trap |
| Break `--jinja` / tools for a 5% TG gain | Agent becomes useless |
| Enable experimental CUDA graph env globally | Can regress; A/B only |

---

## 7. Acceptance tests (copy into PR)

### Functional
- [ ] Load Q4 7B–8B GGUF local model.
- [ ] Chat streams tokens.
- [ ] Coding agent: `read_file` + `write_file` succeed.
- [ ] Stop generation works.
- [ ] Switch model reloads server cleanly.

### Performance (fill numbers)
Machine: ______ GPU: ______ Model: ______ Quant: ______

| Config | TTFT ms | PP t/s | TG t/s | Agent “edit file” wall s |
|--------|---------|--------|--------|---------------------------|
| Before (main) | | | | |
| After L0 | | | | |
| After L1 | | | | |

Method:
1. Use same model file, same prompt twice (second for cache).
2. Prefer built-in metrics or `llama-bench` if bundled:
   - pp512, tg128 as synthetic reference.
3. Agent prompt: fixed “add a hello function to file X” on a tiny fixture repo.

### Regression
- [ ] No OOM on previous default ctx.
- [ ] Windows CREATE_NO_WINDOW still set.
- [ ] macOS binary still launches (Gatekeeper separate).

---

## 8. UI copy (Settings → Runtime)

Suggested toggles:

| Label | Default | Tooltip (short) |
|-------|---------|-----------------|
| Flash attention | On (GPU) | Faster prompt processing; recommended |
| Prompt caching | On | Speeds multi-step agent; stores cache on disk |
| Speculative decoding (ngram) | **Off** | Experimental; can slow some models |
| Disable mmap (GPU) | On | Can reduce generation jitter |
| Parallel slots | 1 | Keep 1 for single-user agent |
| KV cache type | Auto | Lower precision = more VRAM for layers |
| Auto VRAM fit | Off | Experimental layer placement |

---

## 9. Built-in bench (Phase L0.5 / L1)

Add command (Rust) or script:

```text
invoke('runtime_bench', { model, pp: 512, tg: 128 })
```

Or shell out to `llama-bench` next to `llama-server` if present.

Display results in Settings; store last run in local JSON.

---

## 10. Priority order for a small model / junior implementer

```text
1. L0.1 speculative default false
2. L0.2 --parallel 1
3. L0.3 --no-mmap for dedicated GPU
4. L0.5 show PP/TG/TTFT somewhere
5. L1.2 expose KV types in settings + spawn
6. L1.1 --fit experimental toggle
7. L1.3 n_cpu_moe heuristic
8. L2 only with product approval (MLX / exllama)
```

Each step = one PR if possible.

---

## 11. Expected gains (honest ranges)

| Change | Typical impact | Risk |
|--------|----------------|------|
| Spec off when it was hurting | 0–15% TG recovery | Low |
| parallel 1 + KV q8 long ctx | More layers on GPU → large if previously spilled | Med |
| no-mmap | Less jitter; ± few % TG | Low |
| Fresh binary | 0–30% depending on age | Low |
| MLX on Mac | ~20–40% TG vs Metal llama.cpp (hw-dependent) | High eng |
| Real MTP/draft when valid | up to ~2× TG | High + model-specific |
| Agent prompt cache + short prompts | 2–5× wall-clock multi-step | Low–med |

---

## 12. Definition of done (product)

- [x] L0 merged; speculative default off; parallel 1; no-mmap GPU.
- [x] Diagnostics show live PP/TG/TTFT for local runs.
- [x] Documented bench procedure run on Win CUDA + one Mac (if available). ✅ Win CUDA bench widget shipped; Mac N/A on this host.
- [x] README/Settings explain: “Fastest local = per-device; we optimize llama.cpp defaults; Mac may get MLX later.”
- [x] No regression on agent tools.

### Status by phase (as of 2026-07-09)

- **L0** ✅ merged (speculative off, parallel 1, no-mmap GPU, flash-attn log).
- **L1** ✅ merged (KV types persist, MoE split, placement).
- **L2** ⚠️ Verifiable subset shipped: **L2.4** real draft/MTP allowlist (replaces blind ngram), **L2.3** runtime version capture + UI. **L2.1** (MLX, macOS-only) + **L2.2** (exllamaV2, separate server/format) deferred per plan §9.8 to product approval + Mac/CUDA host.
- **L3** ✅ merged (prefix-cache persistence `--cache-idle-slots --cache-ram 8192`, `EFFECTIVE_CTX` aligned to 20480, stable prefix via static const + `cache_prompt`).
- **L0.5/L1 built-in bench** ✅ shipped (`runtime_bench` + UI benchmark panel).

---

## 13. Appendix A — Current spawn snippet location

Search in repo:

```text
fn spawn_runtime_process
--flash-attn
--spec-type
--prompt-cache
--cache-type-k
compute_spawn_params
```

Primary: `src-tauri/src/local_runtime.rs` (~line 926+).  
Params: `src-tauri/src/optimization.rs`.

---

## 14. Appendix B — Web reference index (for implementers)

| Topic | URL |
|-------|-----|
| Full local llama.cpp optimization guide (2026-06) | https://carteakey.dev/blog/local-inference/local-llm-optimization/ |
| llama.cpp vs vLLM when to use which (2026-06) | https://developers.redhat.com/articles/2026/06/15/llamacpp-vs-vllm-choosing-right-local-llm-inference-engine |
| Apple Silicon: llama.cpp vs MLX vs Ollama vs vLLM (2026) | https://contracollective.com/blog/llama-cpp-vs-mlx-ollama-vllm-apple-silicon-2026 |
| Key llama.cpp params (flash-attn etc.) | https://xhinker.medium.com/the-5-llama-cpp-parameters-that-actually-matter-9f2c38b53755 |
| Apple Silicon 7 flags | https://medium.com/@michael.hannecke/tuning-llama-cpp-on-apple-silicon-843f37a6c3dc |
| KV cache quant | https://medium.com/rigel-computer-com/optimize-your-gpu-kv-cache-for-llama-cpp-opencode-co-13b6bc74f5ec |
| llama-server README | https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md |
| Engine landscape 2026 | https://zylos.ai/research/2026-01-15-llm-inference-optimization/ |
| Continuous batching (throughput) | https://mbrenndoerfer.com/writing/continuous-batching |
| TurboQuant / extreme KV (research, not required for L0) | https://github.com/ggml-org/llama.cpp/discussions/20969 |

---

## 15. Bottom line

| Question | Answer |
|----------|--------|
| Are we doing OK? | **Yes** — solid llama.cpp defaults for a desktop agent. |
| Max milked? | **No.** |
| Fastest path to gains? | **L0 defaults + KV/fit + measure.** |
| Path to “fastest on each machine”? | **L2: MLX (Mac) + optional CUDA turbo + fresh binaries.** |

Implement **L0 → L1** before any marketing claim about local speed.
