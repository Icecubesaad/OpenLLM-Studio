# Seed Script & Recommendatiton Engine Polish

## Python Script Fixes (`scripts/seed_d1_database.py`)

### 1. Skip impractical quants at insert time
- Add `SKIP_QUANTS = {"F32", "F16", "BF16", "FP32", "FP16"}` 
- In `extract_gguf_files`, skip files matching these — prevents wasted D1 rows
- Matches Rust backend `skip_quants` behavior

### 2. Python junk filter
- Add `JUNK_PATTERNS` list: `crack`, `heretic`, `uncensored`, `ablated`, `roleplay`, `nsfw`, `evil`, `dark`, `dolphin`, `frank`
- Filter in `process_model` before extracting files — saves HF API calls on meme models
- Matches Rust backend `junk_patterns`

### 3. Fix stale cleanup timestamp
- The cleanup query uses `time.gmtime(start_time - 3600)` computed once at script start
- Should use `time.time()` at the moment cleanup runs, minus a configurable window (e.g., 6 hours)
- Add a `--stale-window-hours` argument (default 6)

### 4. Drop `?full=true` from list params
- HF API doesn't return sibling sizes with `?full=true` — just `rfilename`
- Since files come from tree endpoint now, `full=true` adds unnecessary response weight

## Rust Backend Fixes (`src-tauri/src/d1_client.rs`)

### 5. Add missing quants to `skip_quants`
- Add `"FP32"`, `"FP16"` — Python script now parses these, Rust should also skip them

### 6. Map DeepSeek IQ quants in `preferred` list
- IQ2XXS is a high-quality 2-bit quant (comparable to Q2_K)
- Add `"IQ4XS"`, `"IQ3S"`, `"IQ2XXS"`, `"IQ2XS"` at appropriate positions in the preferred list
- Without this, DeepSeek models get demoted below Q2_K even though IQ4XS > Q2_K quality

### 7. Expand junk patterns
- Add `"nsfw"`, `"evil"`, `"dark"`, `"dolphin"`, `"frank"`

### 8. Add missing model families to `known_families`
- Add `"gpt-oss"` and `"kimi"` — recognized in Python but penalized in Rust

## Verification
- `cargo check --lib` — clean compile
- `python scripts/seed_d1_database.py --max-models 5` — confirm skips junk, skips F32/FP16 files
- Hardware profile simulation with `test_hardware.py` (re-create if needed)
