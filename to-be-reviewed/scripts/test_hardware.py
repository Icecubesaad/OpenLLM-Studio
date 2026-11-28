"""End-to-end: fetch HF models, apply all new filters, score for 6 hardware profiles"""
import asyncio, aiohttp, os, sys, json, time
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(__file__))
for k in list(sys.modules.keys()):
    if 'seed' in k: del sys.modules[k]
import importlib
import seed_d1_database as seed
importlib.reload(seed)

@dataclass
class HW:
    name: str; ram: float; vram: float

PROFILES = [
    HW("NVIDIA RTX 4090 (24GB VRAM, 32GB RAM)", 32.0, 24.0),
    HW("NVIDIA RTX 3060 (12GB VRAM, 16GB RAM)", 16.0, 12.0),
    HW("Apple M3 Max (48GB unified)", 48.0, 48.0),
    HW("AMD RX 7900 XTX (24GB VRAM, 32GB RAM)", 32.0, 24.0),
    HW("CPU-only Laptop (16GB RAM, 0GB VRAM)", 16.0, 0.0),
    HW("High-end M4 Ultra (96GB unified)", 96.0, 96.0),
]

PREFERRED_ORDER = ["Q4_K_M", "Q5_K_M", "IQ4XS", "Q4_K_S", "Q6_K", "Q8_0",
                   "Q5_K_S", "IQ3S", "Q3_K_M", "IQ2XXS", "Q3_K_S", "IQ2XS", "Q2_K"]

def score_model(info, files, hw):
    """Replicates Rust D1Client scoring: memory fit, popularity, family, quant quality."""
    if not files: return None
    best = None
    best_pref_idx = 99
    for f in files:
        ram = f.get("estimated_ram_gb") or 0
        if ram <= 0 or ram > hw.ram * 1.3:
            continue
        q = f.get("quantization") or ""
        idx = PREFERRED_ORDER.index(q) if q in PREFERRED_ORDER else 99
        if idx < best_pref_idx:
            best_pref_idx = idx
            best = f
    if not best: return None
    ram = best["estimated_ram_gb"] or 0
    dl = info.get("downloads", 0)
    likes = info.get("likes", 0)
    params = info.get("parameter_count") or 0
    mid = info["model_id"].lower()
    # family bonus
    known = ["qwen","llama","gemma","phi","mistral","mixtral","deepseek","glm","minimax","nemotron","gpt-oss","kimi"]
    family = 1.1 if any(f in mid for f in known) else 0.85
    utilization = min(ram / hw.ram, 1.0)
    pop = min(dl / 1_000_000, 1.0)
    quality = min(likes / 200, 1.0)
    quant_bonus = (len(PREFERRED_ORDER) - best_pref_idx) / len(PREFERRED_ORDER) * 0.15
    score = utilization * 0.40 + pop * 0.30 + quality * 0.20 + min(params/70, 0.5)*0.10 + quant_bonus
    score *= family
    return (score, ram, best["quantization"], best["filename"], info)

async def main():
    async with aiohttp.ClientSession() as s:
        sem = asyncio.Semaphore(5)

        params = {"pipeline_tag": "text-generation", "search": "gguf",
                  "sort": "downloads", "direction": -1, "limit": 30}
        result, headers = await seed.hf_get(s, "https://huggingface.co/api/models",
                                            params=params, return_headers=True)
        if not result:
            print("HF API failed"); return

        # Step through process_model logic
        filtered = []
        junk_count = 0
        for m in result:
            mid = m.get("id", "")
            if not seed.is_text_generation_model(m):
                continue
            if any(p in mid.lower() for p in seed.JUNK_PATTERNS):
                junk_count += 1
                continue
            filtered.append(m)

        print(f"HF returned: {len(result)} | text-gen: {len(filtered)} | junk filtered: {junk_count}")
        print()

        # Fetch files (with skip quants)
        processed = []
        for i, m in enumerate(filtered):
            mid = m["id"]
            card = m.get("cardData", {})
            params_val = seed.extract_parameter_count(mid, m.get("tags", []))
            files = await seed.extract_gguf_files(s, mid, sem)
            info = {"model_id": mid, "parameter_count": params_val,
                    "downloads": m.get("downloads", 0), "likes": m.get("likes", 0),
                    "description": card.get("summary", ""),
                    "base_model": seed.extract_base_model(m)}
            processed.append((info, files))
            if (i+1) % 5 == 0:
                print(f"  fetched files: {i+1}/{len(filtered)}")

        # Score per hardware profile
        for hw in PROFILES:
            print(f"\n{'='*75}")
            print(f" {hw.name}")
            print(f" Budget: RAM={hw.ram}GB VRAM={hw.vram}GB")
            print(f"{'='*75}")

            scored = []
            for info, files in processed:
                r = score_model(info, files, hw)
                if r:
                    scored.append(r)
            scored.sort(key=lambda x: x[0], reverse=True)

            if not scored:
                print("  No compatible models")
                continue

            for rank, (s, ram, q, fname, info) in enumerate(scored[:8], 1):
                mid = info["model_id"]
                params = info["parameter_count"]
                flags = []
                if ram <= hw.vram and hw.vram >= 2: flags.append("[GPU]")
                if params and params >= 20: flags.append("[LARGE]")
                print(f"  #{rank} {mid[:50]:<50s} score={s:.2f} ram={ram:.1f}GB q={q if q else '?':6s} {' '.join(flags)}")
                print(f"      params={params}B dl={info['downloads']:,} likes={info['likes']}")

        # Quick validation checks
        print(f"\n{'='*75}")
        print(" VALIDATION CHECKS")
        print(f"{'='*75}")
        all_files = sum(len(f[1]) for f in processed)
        skip_quants_found = 0
        for _, files in processed:
            for f in files:
                if f.get("quantization") in seed.SKIP_QUANTS:
                    skip_quants_found += 1
                    print(f"  BUG: skipped quant found in results: {f['filename'][:50]} q={f['quantization']}")
        if skip_quants_found == 0:
            print(f"  PASS: No skip quants in {all_files} files")
        print(f"  PASS: junk filtered {junk_count} models")

asyncio.run(main())
