"""
Async seed script: Fetch GGUF models from HuggingFace and store in Cloudflare D1.

Optimizations over v1:
  - aiohttp for concurrent HF API calls (20 workers)
  - Bulk D1 INSERTs (multi-row, ~50 models per call)
  - Skips fetch_model_details (list endpoint has most metadata)
  - Real file sizes from /tree/main endpoint

Usage:
    set CF_API_TOKEN=your_token_here
    python scripts/seed_d1_database.py
    python scripts/seed_d1_database.py --max-models 10000
    python scripts/seed_d1_database.py --start-page 5
"""

import asyncio
import aiohttp
import json
import os
import sys
import re
import time
import argparse

# ── Configuration ──────────────────────────────────────────────────────────
ACCOUNT_ID = os.environ.get("CF_ACCOUNT_ID", "760d1df0d4084da63f08748b729501ea")
DATABASE_ID = os.environ.get("CF_DATABASE_ID", "51a9d731-58bd-4ba3-aef9-33930e33c506")
API_TOKEN = os.environ.get("CF_API_TOKEN")
HF_TOKEN = os.environ.get("HF_TOKEN")  # Optional: avoids rate limits

D1_QUERY_URL = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/d1/database/{DATABASE_ID}/query"

PAGE_SIZE = 100
HF_CONCURRENCY = 10       # Concurrent HF API requests (use HF_TOKEN for higher limits)
D1_BULK_SIZE = 50          # Models per bulk D1 insert
MAX_MODELS_DEFAULT = 10000

# ── Parsing Helpers ────────────────────────────────────────────────────────

QUANT_PATTERNS = [
    "Q8_0", "Q6_K", "Q5_K_M", "Q5_K_S", "Q5_1", "Q5_0",
    "Q4_K_M", "Q4_K_S", "Q4_1", "Q4_0",
    "Q3_K_L", "Q3_K_M", "Q3_K_S", "Q2_K",
    "F32", "F16", "BF16",
]


def parse_quantization(filename):
    upper = filename.upper()
    for pattern in QUANT_PATTERNS:
        if pattern in upper:
            return pattern
    return None


def extract_parameter_count(model_id, tags=None):
    text = model_id.replace("-", " ").replace("_", " ")
    matches = re.findall(r'(\d+\.?\d*)\s*B', text, re.IGNORECASE)
    if matches:
        values = [float(m) for m in matches]
        return max(values)
    if tags:
        for tag in tags:
            tag_matches = re.findall(r'(\d+\.?\d*)\s*b', tag, re.IGNORECASE)
            if tag_matches:
                return max(float(m) for m in tag_matches)
    return None


def is_text_generation_model(model_data):
    tags = model_data.get("tags", [])
    pipeline_tag = model_data.get("pipeline_tag", "")
    library_name = model_data.get("library_name", "")
    model_id = model_data.get("id", "")

    has_gguf = any(t.lower() == "gguf" for t in tags) or (library_name or "").lower() == "gguf"
    if not has_gguf:
        return False

    blocked = [
        "embedding", "embeddings", "rerank", "reranker",
        "whisper", "asr", "text-to-image", "diffusion",
        "vision-language", "visual", "multimodal",
        "image-text-to-text", "reward-model", "classifier",
        "classification", "sentence-similarity", "feature-extraction",
        "bge", "e5", "gte", "stella", "clip",
    ]
    all_text = " ".join(tags + [pipeline_tag, model_id]).lower()
    if any(b in all_text for b in blocked):
        return False

    if pipeline_tag == "text-generation":
        return True

    llm_name_patterns = [
        "instruct", "chat", "assistant", "coder", "code",
        "llama", "mistral", "qwen", "gemma", "phi",
        "deepseek", "gpt", "glm", "falcon", "mamba",
        "hermes", "nous-hermes", "openhermes", "solar",
        "yi", "zephyr", "neural", "tinyllama", "orca",
        "vicuna", "wizardlm", "starcoder", "codestral",
        "devstral", "kimi", "nemotron", "granite",
        "ministral", "pixtral", "mathstral",
    ]
    id_lower = model_id.lower()
    if any(p in id_lower for p in llm_name_patterns):
        return True

    return True


# ── SQL Helpers ────────────────────────────────────────────────────────────

def escape_sql(value):
    if value is None:
        return "NULL"
    escaped = str(value).replace("'", "''").replace("\\", "\\\\")
    return f"'{escaped}'"


def bulk_insert_models_sql(models_data):
    if not models_data:
        return None
    values = []
    for m in models_data:
        values.append(
            f"({escape_sql(m['model_id'])}, {escape_sql(m['author'])}, "
            f"{m['parameter_count'] or 'NULL'}, {m['downloads'] or 0}, "
            f"{m['likes'] or 0}, {escape_sql(m['last_modified'])}, "
            f"{escape_sql(m['pipeline_tag'])}, {escape_sql(m['license'])}, "
            f"{escape_sql(m['tags'])}, {escape_sql(m['description'])})"
        )
    return (
        f"INSERT OR REPLACE INTO models "
        f"(model_id, author, parameter_count, downloads, likes, last_modified, "
        f"pipeline_tag, license, tags, description) VALUES {','.join(values)}"
    )


def bulk_insert_files_sql(files_data):
    if not files_data:
        return None
    values = []
    for f in files_data:
        values.append(
            f"({escape_sql(f['model_id'])}, {escape_sql(f['filename'])}, "
            f"{escape_sql(f['quantization'])}, "
            f"{f['size_gb'] if f['size_gb'] else 'NULL'}, "
            f"{f['estimated_ram_gb'] if f['estimated_ram_gb'] else 'NULL'})"
        )
    return (
        f"INSERT INTO gguf_files "
        f"(model_id, filename, quantization, size_gb, estimated_ram_gb) VALUES {','.join(values)}"
    )


# ── Async D1 Helper ───────────────────────────────────────────────────────

async def d1_query(session, sql):
    payload = {"sql": sql}
    try:
        async with session.post(
            D1_QUERY_URL,
            headers={
                "Authorization": f"Bearer {API_TOKEN}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=aiohttp.ClientTimeout(total=30),
        ) as resp:
            if resp.status != 200:
                text = await resp.text()
                print(f"  D1 ERROR {resp.status}: {text[:200]}")
                return None
            data = await resp.json()
            if not data.get("success"):
                errors = data.get("errors", [])
                print(f"  D1 ERROR: {json.dumps(errors)[:200]}")
                return None
            return data.get("result", [])
    except Exception as e:
        print(f"  D1 EXCEPTION: {e}")
        return None


# ── Async HF Helpers ──────────────────────────────────────────────────────

async def hf_get(session, url, params=None, semaphore=None, return_headers=False):
    """GET from HF API. If return_headers=True, returns (data, headers_dict)."""
    if semaphore:
        async with semaphore:
            await asyncio.sleep(0.1)
            return await _hf_get_inner(session, url, params, return_headers)
    return await _hf_get_inner(session, url, params, return_headers)


def parse_link_header(link_header):
    """Extract next page URL from Link header like: <url>; rel=next"""
    if not link_header:
        return None
    for part in link_header.split(","):
        part = part.strip()
        if 'rel="next"' in part or "rel=next" in part:
            url = part.split(";")[0].strip().strip("<>")
            return url
    return None


async def _hf_get_inner(session, url, params=None, return_headers=False):
    headers = {}
    if HF_TOKEN:
        headers["Authorization"] = f"Bearer {HF_TOKEN}"
    try:
        async with session.get(
            url, headers=headers, params=params,
            timeout=aiohttp.ClientTimeout(total=30),
        ) as resp:
            if resp.status == 429:
                retry_after = int(resp.headers.get("retry-after", "60"))
                print(f"  HF rate limited, waiting {retry_after}s...")
                await asyncio.sleep(retry_after)
                return await _hf_get_inner(session, url, params, return_headers)
            if resp.status != 200:
                text = await resp.text()
                print(f"  HF ERROR {resp.status} for {url}: {text[:150]}")
                return None
            data = await resp.json()
            if return_headers:
                return data, dict(resp.headers)
            return data
    except Exception as e:
        print(f"  HF EXCEPTION for {url}: {e}")
        return None


async def fetch_model_files(session, repo_id, semaphore):
    url = f"https://huggingface.co/api/models/{repo_id}/tree/main"
    data = await hf_get(session, url, semaphore=semaphore)
    if not data:
        return []
    gguf_files = []
    for f in data:
        path = f.get("path", "")
        if path.endswith(".gguf"):
            size = f.get("size", 0)
            filename = path.split("/")[-1] if "/" in path else path
            quant = parse_quantization(filename)
            size_gb = round(size / (1024**3), 2) if size else None
            estimated_ram_gb = round(size_gb * 1.3, 2) if size_gb else None
            gguf_files.append({
                "filename": filename,
                "quantization": quant,
                "size_gb": size_gb,
                "estimated_ram_gb": estimated_ram_gb,
            })
    return gguf_files


def extract_base_model(model_data):
    """Extract the original model ID from a GGUF repo's cardData or tags.
    GGUF repos have base_model in cardData or as a tag like 'base_model:Qwen/Qwen2.5-Coder-7B-Instruct'.
    """
    card_data = model_data.get("cardData", {})
    base = card_data.get("base_model", "")
    if base and "/" in base:
        return base

    # Fallback: check tags for 'base_model:org/name' pattern
    tags = model_data.get("tags", [])
    for tag in tags:
        if tag.startswith("base_model:") and not tag.startswith("base_model:quantized:"):
            candidate = tag.replace("base_model:", "")
            if "/" in candidate:
                return candidate

    return None


async def fetch_original_model_stats(session, base_model_id, semaphore):
    """Fetch likes and downloads from the original (non-GGUF) model repo."""
    url = f"https://huggingface.co/api/models/{base_model_id}"
    data = await hf_get(session, url, semaphore=semaphore)
    if not data:
        return None, None
    return data.get("likes", 0), data.get("downloads", 0)


async def process_model(session, model, semaphore, stats):
    model_id = model.get("id", "")
    if not model_id:
        return None, []

    if not is_text_generation_model(model):
        return None, []

    stats["processed"] += 1
    if stats["processed"] % 100 == 0:
        print(f"  Progress: {stats['processed']} models processed...")

    author = model_id.split("/")[0] if "/" in model_id else None
    param_count = extract_parameter_count(model_id, model.get("tags", []))
    downloads = model.get("downloads", 0)
    likes = model.get("likes", 0)
    last_modified = model.get("lastModified", "")
    pipeline_tag = model.get("pipeline_tag", "")
    tags_str = ",".join(model.get("tags", []))
    license_str = ""
    description = ""

    card_data = model.get("cardData", {})
    if card_data:
        license_str = card_data.get("license", "")
        description = card_data.get("summary", "")

    # Fetch original model's likes if this is a quantized GGUF repo.
    # GGUF repos typically have very few likes (e.g. 44) while the original
    # model has thousands. Using the original model's likes gives a much
    # better quality signal for recommendation scoring.
    # NOTE: Only inherit likes (quality signal), NOT downloads (per-repo metric).
    base_model_id = extract_base_model(model)
    if base_model_id and base_model_id != model_id:
        orig_likes, _ = await fetch_original_model_stats(
            session, base_model_id, semaphore
        )
        if orig_likes is not None:
            likes = max(likes, orig_likes)

    files = await fetch_model_files(session, model_id, semaphore)

    model_data = {
        "model_id": model_id,
        "author": author,
        "parameter_count": param_count,
        "downloads": downloads,
        "likes": likes,
        "last_modified": last_modified,
        "pipeline_tag": pipeline_tag,
        "license": license_str,
        "tags": tags_str,
        "description": description,
    }

    file_data = []
    for f in files:
        file_data.append({
            "model_id": model_id,
            "filename": f["filename"],
            "quantization": f["quantization"],
            "size_gb": f["size_gb"],
            "estimated_ram_gb": f["estimated_ram_gb"],
        })

    return model_data, file_data


async def fetch_existing_model_ids(session):
    """Fetch all model_ids already in D1 so we can skip them."""
    existing = set()
    offset = 0
    batch = 500
    while True:
        sql = f"SELECT model_id FROM models LIMIT {batch} OFFSET {offset}"
        result = await d1_query(session, sql)
        if not result or not result[0].get('results'):
            break
        for row in result[0]['results']:
            existing.add(row['model_id'])
        if len(result[0]['results']) < batch:
            break
        offset += batch
    return existing


async def seed_database(max_models=MAX_MODELS_DEFAULT):
    print(f"=== Async Seeding D1 Database ===")
    print(f"Max models: {max_models}")
    print(f"HF concurrency: {HF_CONCURRENCY}")
    print(f"HF token: {'yes' if HF_TOKEN else 'no (set HF_TOKEN for higher rate limits)'}")
    print()

    semaphore = asyncio.Semaphore(HF_CONCURRENCY)
    stats = {"processed": 0, "skipped": 0}
    total_files = 0
    page = 0
    start_time = time.time()

    # First page URL with query params
    next_url = None  # Will be set after first request
    first_request = True

    async with aiohttp.ClientSession() as session:
        # Load existing model IDs to skip
        print("Loading existing model IDs from D1...")
        existing_ids = await fetch_existing_model_ids(session)
        print(f"Found {len(existing_ids)} existing models in D1 (will skip these)")

        # Count how many new models we still need
        new_models_needed = max_models - len(existing_ids)
        if new_models_needed <= 0:
            print(f"Already have {len(existing_ids)} models (>= {max_models}). Nothing to do!")
            return
        print(f"Need {new_models_needed} more models to reach {max_models} total")

        while stats["processed"] < max_models:
            print(f"\n── Page {page} ──")

            if first_request:
                # Initial request with search params
                params = {
                    "pipeline_tag": "text-generation",
                    "search": "gguf",
                    "sort": "downloads",
                    "direction": -1,
                    "limit": PAGE_SIZE,
                }
                result = await hf_get(
                    session, "https://huggingface.co/api/models",
                    params=params, return_headers=True
                )
                first_request = False
            elif next_url:
                # Follow cursor from Link header
                result = await hf_get(session, next_url, return_headers=True)
            else:
                print("No next page URL. Done!")
                break

            if not result:
                print("No response from HF. Done!")
                break

            models, resp_headers = result
            if not models:
                print("Empty response. Done!")
                break

            # Parse Link header for next page
            link_header = resp_headers.get("Link", resp_headers.get("link", ""))
            next_url = parse_link_header(link_header)
            if not next_url:
                # Also try X-Next header
                next_url = resp_headers.get("X-Next", resp_headers.get("x-next", None))

            # Filter out models already in D1
            new_models = [m for m in models if m.get("id") not in existing_ids]
            skipped = len(models) - len(new_models)
            if skipped > 0:
                stats["skipped"] += skipped
                print(f"Got {len(models)} models from HF, {skipped} already in D1, {len(new_models)} new (next_page={bool(next_url)})")
            else:
                print(f"Got {len(models)} models from HF, all new (next_page={bool(next_url)})")

            # Process new models concurrently
            tasks = []
            for model in new_models:
                if stats["processed"] + len(tasks) >= new_models_needed:
                    break
                tasks.append(process_model(session, model, semaphore, stats))

            results = await asyncio.gather(*tasks, return_exceptions=True)

            # Collect successful results for bulk insert
            batch_models = []
            batch_files = []

            for result_item in results:
                if isinstance(result_item, Exception):
                    print(f"  ERROR: {result_item}")
                    continue
                model_data, file_data = result_item
                if model_data is None:
                    continue
                batch_models.append(model_data)
                batch_files.extend(file_data)

            if not batch_models:
                page += 1
                if not next_url:
                    break
                continue

            # Bulk D1 insert
            model_ids = [m["model_id"] for m in batch_models]
            delete_stmts = [
                f"DELETE FROM gguf_files WHERE model_id = {escape_sql(mid)}"
                for mid in model_ids
            ]

            models_sql = bulk_insert_models_sql(batch_models)
            files_sql = bulk_insert_files_sql(batch_files)

            sql_parts = []
            for i in range(0, len(delete_stmts), 20):
                chunk = "; ".join(delete_stmts[i:i+20])
                sql_parts.append(chunk)

            if models_sql:
                sql_parts.append(models_sql)
            if files_sql:
                sql_parts.append(files_sql)

            combined = ";\n".join(sql_parts)

            if len(combined.encode('utf-8')) > 95000:
                print(f"  Large batch ({len(combined)} bytes), splitting...")
                for i in range(0, len(delete_stmts), 20):
                    chunk = "; ".join(delete_stmts[i:i+20])
                    await d1_query(session, chunk)
                if models_sql:
                    await d1_query(session, models_sql)
                chunk_size = max(1, len(batch_files) // 5)
                for i in range(0, len(batch_files), chunk_size):
                    chunk = batch_files[i:i+chunk_size]
                    chunk_sql = bulk_insert_files_sql(chunk)
                    if chunk_sql:
                        await d1_query(session, chunk_sql)
                    await asyncio.sleep(0.1)
            else:
                d1_result = await d1_query(session, combined)
                if d1_result is None:
                    print(f"  WARNING: Bulk insert failed, trying individual...")
                    if models_sql:
                        await d1_query(session, models_sql)
                    for f in batch_files:
                        sql = bulk_insert_files_sql([f])
                        if sql:
                            await d1_query(session, sql)
                            await asyncio.sleep(0.05)

            total_files += len(batch_files)
            print(f"  Inserted {len(batch_models)} models, {len(batch_files)} files (total: {stats['processed']}, {total_files})")

            page += 1

            if not next_url:
                print("No more pages available.")
                break

    elapsed = time.time() - start_time
    print(f"\n=== Seed Complete ===")
    print(f"Total models processed: {stats['processed']}")
    print(f"Total models skipped (already in D1): {stats['skipped']}")
    print(f"Total GGUF files stored: {total_files}")
    print(f"Elapsed: {elapsed:.1f}s ({elapsed/60:.1f} min)")

    # Verify counts
    async with aiohttp.ClientSession() as session:
        result = await d1_query(session, "SELECT COUNT(*) as cnt FROM models")
        if result:
            print(f"D1 models count: {result}")
        result = await d1_query(session, "SELECT COUNT(*) as cnt FROM gguf_files")
        if result:
            print(f"D1 gguf_files count: {result}")


if __name__ == "__main__":
    if not API_TOKEN:
        print("ERROR: Set CF_API_TOKEN environment variable")
        print("  set CF_API_TOKEN=your_cloudflare_api_token")
        sys.exit(1)

    parser = argparse.ArgumentParser(description="Async seed D1 with GGUF model data")
    parser.add_argument("--max-models", type=int, default=MAX_MODELS_DEFAULT, help="Max models to process")
    args = parser.parse_args()

    asyncio.run(seed_database(max_models=args.max_models))
