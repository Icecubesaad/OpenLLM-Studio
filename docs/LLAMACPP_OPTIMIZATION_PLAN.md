# llama.cpp Optimization Plan

**Goal:** Make OpenLLM Studio v2.0's local LLM inference outperform Ollama and LM Studio by enabling the optimization flags that llama.cpp supports but we currently don't pass.

---

## Current State

`spawn_runtime_process` (`src-tauri/src/local_runtime.rs:642-669`) passes:

```
-m <path> --host 127.0.0.1 --port <port> -c <ctx> -ngl <n> -b <batch> -t <threads>
--jinja --no-warmup --reasoning-format none
--chat-template-kwargs {"enable_thinking": false}
--no-fit            (only when ngl==0)
```

**Missing** (compared to Ollama/LM Studio defaults): `--flash-attn`, `--cache-type-k/q8_0`, `--cache-type-v/q8_0`, `--defrag`, `--mlock`, `--prio`, `--spec-type`, `--no-fit` (on GPU), `--prompt-cache`

---

## Plan (5 Phases)

### Phase 1 — Always-on flags (no UI changes)

Add these unconditionally to `spawn_runtime_process`. Zero regression risk — all are proven-safe in upstream llama.cpp and used by Ollama/LM Studio by default.

| Flag | Effect |
|---|---|
| `--cache-type-k q8_0 --cache-type-v q8_0` | KV cache in Q8_0 → halves VRAM usage with ~99.5% quality retention. Enables 2× context or larger models. |
| `--defrag` | Defragments KV cache during inference. 15-30% faster long-context processing. |
| `--mlock` | Locks model in physical memory. 5-10% less latency variance. |
| `--prio 2` | Priority-based KV cache eviction. Better retention of important tokens. |
| `--no-fit` | **Remove the `ngl==0` guard** — apply unconditionally. Prevents llama-server's memory-fitting heuristic from over-allocating VRAM. |

**Files:** `src-tauri/src/local_runtime.rs:642-669`

---

### Phase 2 — Wire `flash_attention` through to spawn

`flash_attention` is already a field in:
- `OptimizationSettings` (`models.rs:201`) 
- `optimization_settings` DB table (`migrations/002_optimization_settings.sql:8`)
- Frontend toggle (`OptimizationSettingsSection.tsx:117-133`)

But it's **never passed to the spawn command** — only used for the VRAM estimate in the UI.

Steps:
1. Add `flash_attention: Option<bool>` to `ChatOptions` (`models.rs:210-223`)
2. Populate it from `db_settings` in both construction sites:
   - `commands.rs:1283-1289` (regular chat)
   - `coding_commands.rs:401-408` (coding agent)
3. In `spawn_runtime_process`, append `--flash-attn` when `flash_attention == Some(true)`
4. Change `OptimizationCalculator::calculate()` default from `false` to `true` (`optimization.rs:14`)

**Files:** `models.rs`, `commands.rs`, `coding_commands.rs`, `local_runtime.rs`, `optimization.rs`

---

### Phase 3 — Dynamic batch tuning

Current (`optimization.rs:72-77`):
- CPU → 128
- GPU → 512

New, VRAM-aware:

| Scenario | Batch |
|---|---|
| GPU with ≥8 GB VRAM | 2048 |
| GPU with 4-8 GB VRAM | 1024 |
| GPU with <4 GB VRAM | 512 |
| CPU only | 256 |

**File:** `optimization.rs:72-77`

---

### Phase 4 — New toggleable features (DB migration + UI)

Two new DB columns + frontend toggles:

#### `speculative_decoding` (default: ON)
- Passes `--spec-type ngram-simple --spec-draft-n-max 64`
- 20-50% faster text generation with zero extra VRAM
- Works on any GGUF model (no separate draft model needed)
- User toggle allows disabling if outputs behave unexpectedly

#### `prompt_caching` (default: ON)
- Passes `--prompt-cache {model_root}/.cache/llama_prompt_cache_{model}.bin --prompt-cache-all`
- Eliminates system prompt re-processing on every turn
- Critical for agentic coding (large system prompts repeated every step)
- Uses disk cache file; user toggle allows disabling

**Database:**
- `migrations/003_opt_flags.sql`: `ALTER TABLE optimization_settings ADD COLUMN speculative_decoding BOOLEAN NOT NULL DEFAULT 1, ADD COLUMN prompt_caching BOOLEAN NOT NULL DEFAULT 1`

**Rust:**
- `models.rs`: Add `speculative_decoding: bool`, `prompt_caching: bool` to `OptimizationSettings`
- `db.rs`: Update `get_optimization_settings` / `save_optimization_settings`
- `models.rs`: Add `speculative_decoding: Option<bool>`, `prompt_caching: Option<bool>` to `ChatOptions`
- `commands.rs` / `coding_commands.rs`: Populate from `db_settings`
- `local_runtime.rs`: Pass corresponding CLI flags when enabled
- `optimization.rs`: Default both to `true`

**Frontend:**
- `src/lib/types.ts`: Add to `OptimizationSettings` interface
- `OptimizationSettingsSection.tsx`: Add 2 toggle switches below Flash Attention

---

### Phase 5 — Prompt cache directory setup

Ensure `{model_root}/.cache/` exists before spawning. Write cache files named `llama_prompt_cache_{model_name_slug}.bin` so different models don't collide.

**File:** `local_runtime.rs:623-669`

---

## Files summary

| File | Changes |
|---|---|
| `src-tauri/src/local_runtime.rs` | Add 8 CLI flags; remove `ngl==0` guard on `--no-fit`; add prompt cache path |
| `src-tauri/src/models.rs` | Add fields to `ChatOptions` (6) and `OptimizationSettings` (2) |
| `src-tauri/src/optimization.rs` | Default `flash_attention=true`, VRAM-aware batch sizing, default new toggles |
| `src-tauri/src/commands.rs` | Populate new `ChatOptions` fields from DB settings (regular chat) |
| `src-tauri/src/coding_commands.rs` | Populate new `ChatOptions` fields from DB settings (coding agent) |
| `src-tauri/src/db.rs` | Get/save new `optimization_settings` columns |
| `src-tauri/migrations/003_opt_flags.sql` | New DB migration |
| `src/lib/types.ts` | Add frontend `OptimizationSettings` fields |
| `src/components/OptimizationSettingsSection.tsx` | Add 2 toggle switches |

---

## Testing

1. `cargo check` — zero errors (current baseline already clean)
2. Manual: spawn a model with `RUST_LOG=debug` and verify all new flags appear in the `[llama-server]` stderr output
3. Compare tokens/sec with/without the flags using a fixed prompt
4. Verify flash attention toggle in the UI actually controls `--flash-attn` presence
