"""
v2 Async seed script: Fetch GGUF models from HuggingFace and store in Cloudflare D1.

Key improvements over v1:
  - Uses tree endpoint for actual file sizes (per-model concurrency-safe)
  - Incremental: skips models whose lastModified hasn't changed
  - Better RAM estimates: size_gb * 1.5 floor instead of 1.3
  - No concurrent sub-calls needed — sequential pagination is sufficient

Usage:
    set CF_API_TOKEN=your_token_here
    set HF_TOKEN=your_hf_token
    python scripts/seed_d1_database.py
    python scripts/seed_d1_database.py --max-models 10000
    python scripts/seed_d1_database.py --maintenance-only
"""

import asyncio
import json
import os
import sys
import re
import time
import argparse
from urllib import parse, request
from urllib.error import HTTPError, URLError

# ── Configuration ──────────────────────────────────────────────────────────
ACCOUNT_ID = os.environ.get("CF_ACCOUNT_ID", "760d1df0d4084da63f08748b729501ea")
DATABASE_ID = os.environ.get("CF_DATABASE_ID", "51a9d731-58bd-4ba3-aef9-33930e33c506")
API_TOKEN = os.environ.get("CF_API_TOKEN")
HF_TOKEN = os.environ.get("HF_TOKEN")

D1_QUERY_URL = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/d1/database/{DATABASE_ID}/query"

PAGE_SIZE = 250
MAX_MODELS_DEFAULT = 10000
HF_CONCURRENCY = 5  # Sequential pagination, minimal concurrency for base_model lookups

# ── Parsing Helpers ────────────────────────────────────────────────────────

QUANT_PATTERNS = [
    "Q8_0", "Q6_K", "Q5_K_M", "Q5_K_S", "Q5_1", "Q5_0",
    "Q4_K_M", "Q4_K_S", "Q4_1", "Q4_0",
    "Q3_K_L", "Q3_K_M", "Q3_K_S", "Q2_K",
    "FP32", "FP16", "F32", "F16", "BF16",
    # DeepSeek custom quants
    "IQ4XS", "IQ3S", "IQ2XXS", "IQ2XS", "IQ1S", "IQ1M",
]

# Quants to skip — impractical file sizes, matches Rust backend skip_quants
SKIP_QUANTS = {"F32", "F16", "BF16", "FP32", "FP16"}

# Vision projector files — these are multimodal vision encoders, not LLM weights
PROJECTOR_PATTERNS = ["mmproj", "clip-", "vision-", "visual-"]

# Junk/novelty model keywords — meme models, not serious recommendations
JUNK_PATTERNS = [
    "crack", "heretic", "uncensored", "ablated", "roleplay",
    "nsfw", "evil", "dark", "dolphin", "frank",
]


def is_split_gguf_file(path):
    lower = path.lower()
    return (
        "part-" in lower
        or "-00001-of-" in lower
        or ".gguf." in lower
        or "of-000" in lower
    )


def is_projector_file(path):
    lower = path.lower()
    return any(pattern in lower for pattern in PROJECTOR_PATTERNS)


def parse_quantization(filename):
    upper = filename.upper()
    for pattern in QUANT_PATTERNS:
        if pattern in upper:
            return pattern
    return None


def extract_parameter_count(model_id, tags=None):
    text = model_id.replace("-", " ").replace("_", " ").lower()
    
    # MoE patterns like 8x7b: multiply (8 experts × 7B each = 56B total)
    moe_match = re.search(r'(\d+)\s*x\s*(\d+\.?\d*)\s*b', text)
    if moe_match:
        return float(moe_match.group(1)) * float(moe_match.group(2))

    # Nb-Xe patterns (e.g. 17B-16E): the number before 'b' is the
    # active/total param count — do NOT multiply. The plain findall below
    # already picks the largest B-number, which is correct for these.
    matches = re.findall(r'(\d+\.?\d*)\s*b', text)
    if matches:
        values = [float(m) for m in matches]
        return max(values)
        
    if tags:
        for tag in tags:
            tag_lower = tag.lower()
            moe_match = re.search(r'(\d+)\s*x\s*(\d+\.?\d*)\s*b', tag_lower)
            if moe_match:
                return float(moe_match.group(1)) * float(moe_match.group(2))
            tag_matches = re.findall(r'(\d+\.?\d*)\s*b', tag_lower)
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
        "/bge-", "/e5-", "/gte-", "/stella-", "clip-",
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

    return False


# ── SQL Helpers ────────────────────────────────────────────────────────────

def _esc(v):
    """SQL-escape a value for inline insertion. D1 REST API doesn't support ? params."""
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return str(v)
    s = str(v).replace("'", "''")
    return f"'{s}'"


def bulk_insert_models_sql(models_data):
    if not models_data:
        return None
    values = []
    for m in models_data:
        values.append(
            f"({_esc(m['model_id'])}, {_esc(m['author'])}, {_esc(m['parameter_count'])}, "
            f"{_esc(m['downloads'] or 0)}, {_esc(m['likes'] or 0)}, {_esc(m['last_modified'])}, "
            f"{_esc(m['pipeline_tag'])}, {_esc(m['license'])}, {_esc(m['tags'])}, "
            f"{_esc(m['description'])}, {_esc(m['last_seeded'])})"
        )
    return (
        f"INSERT OR REPLACE INTO models "
        f"(model_id, author, parameter_count, downloads, likes, last_modified, "
        f"pipeline_tag, license, tags, description, last_seeded) VALUES {','.join(values)}"
    )


def bulk_insert_files_sql(files_data, batch_size=200):
    """Return a list of INSERT statements, batched to stay under D1's 1MB limit."""
    if not files_data:
        return []
    statements = []
    for i in range(0, len(files_data), batch_size):
        batch = files_data[i:i+batch_size]
        values = []
        for f in batch:
            values.append(
                f"({_esc(f['model_id'])}, {_esc(f['filename'])}, {_esc(f['quantization'])}, "
                f"{_esc(f['size_gb'])}, {_esc(f['estimated_ram_gb'])})"
            )
        statements.append(
            f"INSERT INTO gguf_files "
            f"(model_id, filename, quantization, size_gb, estimated_ram_gb) VALUES {','.join(values)}"
        )
    return statements


# ── Async D1 Helper ───────────────────────────────────────────────────────

def _d1_query_sync(sql_payload, params=None):
    if isinstance(sql_payload, str):
        payload = {"sql": sql_payload}
        if params:
            payload["params"] = params
    else:
        payload = sql_payload

    req = request.Request(
        D1_QUERY_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {API_TOKEN}",
            "Content-Type": "application/json",
        },
        method="POST",
    )

    try:
        with request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except HTTPError as e:
        print(f"  D1 ERROR {e.code}: {e.read().decode('utf-8', errors='replace')[:200]}")
        return None
    except URLError as e:
        print(f"  D1 EXCEPTION: {e}")
        return None
    except Exception as e:
        print(f"  D1 EXCEPTION: {e}")
        return None

    if not body.get("success"):
        errors = body.get("errors", [])
        print(f"  D1 ERROR: {json.dumps(errors)[:200]}")
        return None
    return body.get("result", [])


async def d1_query(session, sql_payload, params=None):
    return await asyncio.to_thread(_d1_query_sync, sql_payload, params)


# ── Async HF Helpers ──────────────────────────────────────────────────────

def _hf_get_sync(url, params=None, return_headers=False):
    headers = {}
    if HF_TOKEN:
        headers["Authorization"] = f"Bearer {HF_TOKEN}"

    if params:
        url = f"{url}?{parse.urlencode(params)}"

    req = request.Request(url, headers=headers, method="GET")
    try:
        with request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            if return_headers:
                return body, dict(resp.headers)
            return body
    except HTTPError as e:
        if e.code == 429:
            retry_after = int(e.headers.get("retry-after", "60"))
            print(f"  HF rate limited, waiting {retry_after}s...")
            time.sleep(retry_after)
            return _hf_get_sync(url.split("?", 1)[0], params, return_headers)
        text = e.read().decode("utf-8", errors="replace")
        print(f"  HF ERROR {e.code} for {url}: {text[:150]}")
        return None
    except URLError as e:
        print(f"  HF EXCEPTION for {url}: {e}")
        return None
    except Exception as e:
        print(f"  HF EXCEPTION for {url}: {e}")
        return None


async def hf_get(session, url, params=None, return_headers=False):
    return await asyncio.to_thread(_hf_get_sync, url, params, return_headers)


def parse_link_header(link_header):
    if not link_header:
        return None
    for part in link_header.split(","):
        part = part.strip()
        if 'rel="next"' in part or "rel=next" in part:
            url = part.split(";")[0].strip().strip("<>")
            return url
    return None


def extract_base_model(model_data):
    card_data = model_data.get("cardData", {})
    base = card_data.get("base_model", "")
    if base and "/" in base:
        return base

    tags = model_data.get("tags", [])
    for tag in tags:
        if tag.startswith("base_model:") and not tag.startswith("base_model:quantized:"):
            candidate = tag.replace("base_model:", "")
            if "/" in candidate:
                return candidate

    return None


async def fetch_original_model_stats(session, base_model_id):
    url = f"https://huggingface.co/api/models/{base_model_id}"
    data = await hf_get(session, url)
    if not data:
        return None, None
    return data.get("likes", 0), data.get("downloads", 0)


async def extract_gguf_files(session, model_id, semaphore):
    """Fetch GGUF file sizes from the tree endpoint. Skips impractical quants (F32, FP16, etc)."""
    async with semaphore:
        url = f"https://huggingface.co/api/models/{model_id}/tree/main?recursive=true"
        data = await hf_get(session, url)
    if not data:
        return []
    gguf_files = []
    for f in data:
        path = f.get("path", "")
        if not path.endswith(".gguf"):
            continue
        if is_projector_file(path):
            continue
        if is_split_gguf_file(path):
            continue
        quant = parse_quantization(path.split("/")[-1])
        if quant and quant in SKIP_QUANTS:
            continue
        size = f.get("size", 0)
        size_gb = round(size / (1024**3), 2) if size else None
        estimated_ram_gb = round(size_gb * 1.5, 2) if size_gb else None
        gguf_files.append({
            "filename": path.split("/")[-1],
            "quantization": quant,
            "size_gb": size_gb,
            "estimated_ram_gb": estimated_ram_gb,
        })
    return gguf_files


async def process_model(session, model, existing_models, semaphore, stats):
    """Process a single model: filter, extract metadata, and build file entries."""
    model_id = model.get("id", "")
    if not model_id:
        return None, []

    if not is_text_generation_model(model):
        return None, []

    # Skip junk/novelty models — meme models, not serious recommendations
    model_id_lower = model_id.lower()
    if any(p in model_id_lower for p in JUNK_PATTERNS):
        stats["junk_skipped"] = stats.get("junk_skipped", 0) + 1
        return None, []

    stats["processed"] += 1
    if stats["processed"] % 100 == 0:
        print(f"  Progress: {stats['processed']} models processed ({stats['skipped_incremental']} skipped)...")

    last_modified = model.get("lastModified", "")
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    # Incremental: skip if this model hasn't changed since last seed
    if model_id in existing_models:
        if existing_models[model_id] == last_modified:
            stats["skipped_incremental"] += 1
            return {"refresh_only": True, "model_id": model_id, "last_seeded": now_iso}, []

    author = model_id.split("/")[0] if "/" in model_id else None
    param_count = extract_parameter_count(model_id, model.get("tags", []))
    downloads = model.get("downloads", 0)
    likes = model.get("likes", 0)
    pipeline_tag = model.get("pipeline_tag", "")
    tags_str = ",".join(model.get("tags", []))
    license_str = ""
    description = ""

    card_data = model.get("cardData", {})
    if card_data:
        license_str = card_data.get("license", "")
        description = card_data.get("summary", "")

    # Fetch original model's likes
    base_model_id = extract_base_model(model)
    if base_model_id and base_model_id != model_id:
        async with semaphore:
            orig_likes, _ = await fetch_original_model_stats(session, base_model_id)
            if orig_likes is not None:
                likes = max(likes, orig_likes)

    # Fetch GGUF file sizes from the tree endpoint
    files = await extract_gguf_files(session, model_id, semaphore)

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
        "last_seeded": now_iso,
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


async def fetch_existing_model_map(session):
    """Fetch all (model_id, last_modified) from D1 for incremental skip."""
    existing = {}
    batch = 1000
    last_id = ""
    while True:
        sql = "SELECT model_id, last_modified FROM models WHERE model_id > ? ORDER BY model_id ASC LIMIT ?"
        result = await d1_query(session, sql, [last_id, batch])
        if not result or not result[0].get('results'):
            break
        for row in result[0]['results']:
            existing[row['model_id']] = row.get('last_modified', '')
            last_id = row['model_id']
        if len(result[0]['results']) < batch:
            break
    return existing


def ensure_last_seeded_column():
    """Ensure the last_seeded column exists (added in v2)."""
    return "ALTER TABLE models ADD COLUMN last_seeded TEXT"


async def ensure_schema(session):
    """Bring the live D1 schema in line with the checked-in schema."""
    try:
        await d1_query(session, ensure_last_seeded_column())
    except Exception:
        pass  # Column already exists
    index_statements = [
        "CREATE INDEX IF NOT EXISTS idx_gguf_files_model_id ON gguf_files(model_id)",
        "CREATE INDEX IF NOT EXISTS idx_gguf_files_ram ON gguf_files(estimated_ram_gb)",
        "CREATE INDEX IF NOT EXISTS idx_models_downloads ON models(downloads)",
        "CREATE INDEX IF NOT EXISTS idx_models_last_modified ON models(last_modified)",
    ]
    for sql in index_statements:
        await d1_query(session, sql)


async def cleanup_catalog(session, stale_cutoff=None, delete_unseeded=False):
    """Remove rows that cannot produce valid single-file recommendations."""
    print("\nRunning catalog cleanup...")
    cleanup_queries = [
        {
            "sql": (
                "DELETE FROM gguf_files WHERE "
                "LOWER(filename) LIKE '%part-%' "
                "OR LOWER(filename) LIKE '%-00001-of-%' "
                "OR LOWER(filename) LIKE '%.gguf.%' "
                "OR LOWER(filename) LIKE '%of-000%'"
            )
        },
        {
            "sql": (
                "DELETE FROM gguf_files WHERE "
                "LOWER(filename) LIKE '%mmproj%' "
                "OR LOWER(filename) LIKE '%clip-%' "
                "OR LOWER(filename) LIKE '%vision-%' "
                "OR LOWER(filename) LIKE '%visual-%'"
            )
        },
        {
            "sql": "DELETE FROM gguf_files WHERE estimated_ram_gb IS NULL OR estimated_ram_gb <= 0"
        },
        {
            "sql": "DELETE FROM gguf_files WHERE quantization IN ('F32', 'F16', 'BF16', 'FP32', 'FP16')"
        },
        {
            "sql": "DELETE FROM models WHERE model_id NOT IN (SELECT DISTINCT model_id FROM gguf_files)"
        },
    ]

    if stale_cutoff:
        stale_sql = "DELETE FROM models WHERE last_seeded < ?"
        stale_params = [stale_cutoff]
        if delete_unseeded:
            stale_sql = "DELETE FROM models WHERE last_seeded IS NULL OR last_seeded < ?"
        cleanup_queries.append({"sql": stale_sql, "params": stale_params})

    for query in cleanup_queries:
        await d1_query(session, query)


async def seed_database(max_models=MAX_MODELS_DEFAULT):
    print(f"=== v2 Async Seeding D1 Database ===")
    print(f"Max models: {max_models}")
    print(f"Page size: {PAGE_SIZE}")
    print(f"HF token: {'yes' if HF_TOKEN else 'no (set HF_TOKEN for higher rate limits)'}")
    print()

    semaphore = asyncio.Semaphore(HF_CONCURRENCY)
    stats = {"processed": 0, "skipped_incremental": 0, "inserted": 0, "junk_skipped": 0}
    total_files = 0
    page = 0
    start_time = time.time()

    next_url = None
    first_request = True

    session = None
    print("Loading existing model map for incremental updates...")
    existing_models = await fetch_existing_model_map(session)
    print(f"Found {len(existing_models)} existing models in D1")

    await ensure_schema(session)

    while stats["inserted"] < max_models:
        print(f"\n-- Page {page} --")

        if first_request:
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

        link_header = resp_headers.get("Link", resp_headers.get("link", ""))
        next_url_parts = parse_link_header(link_header)
        if not next_url_parts:
            next_url_parts = resp_headers.get("X-Next", resp_headers.get("x-next", None))
        next_url = next_url_parts

        new_or_changed = sum(
            1 for m in models
            if m.get("id") not in existing_models
            or m.get("lastModified", "") != existing_models.get(m.get("id"), "")
        )
        print(f"Got {len(models)} models, {new_or_changed} new/changed (next_page={bool(next_url)})")

        # Process models (only base_model lookups need semaphore)
        tasks = []
        for model in models:
            tasks.append(process_model(session, model, existing_models, semaphore, stats))

        results_list = await asyncio.gather(*tasks, return_exceptions=True)

        batch_models = []
        batch_files = []

        for result_item in results_list:
            if isinstance(result_item, Exception):
                print(f"  ERROR: {result_item}")
                continue
            model_data, file_data = result_item
            if model_data is None:
                continue
            if model_data.get("refresh_only"):
                sql_parts.append(
                    f"UPDATE models SET last_seeded = {_esc(model_data["last_seeded"])} "
                    f"WHERE model_id = {_esc(model_data["model_id"])}"
                )
                continue
            batch_models.append(model_data)
            batch_files.extend(file_data)

        if not batch_models and not sql_parts:
            page += 1
            if not next_url:
                break
            continue

        # Bulk D1 insert — D1 REST API only accepts single SQL strings.
        # Build semicolon-separated statements, chunking at ~50 statements or ~900KB.
        sql_parts = []

        # Delete old files for each model being updated
        for mid in [m["model_id"] for m in batch_models]:
            sql_parts.append(f"DELETE FROM gguf_files WHERE model_id = {_esc(mid)}")

        models_sql = bulk_insert_models_sql(batch_models)
        if models_sql:
            sql_parts.append(models_sql)

        files_sql_list = bulk_insert_files_sql(batch_files)
        sql_parts.extend(files_sql_list)

        # D1 REST API has a ~1MB limit per request.
        # File INSERT VALUES can be huge (500 files × ~60 chars each),
        # so we chunk aggressively — at most 5 statements per request.
        chunk_size = 5
        for i in range(0, len(sql_parts), chunk_size):
            chunk_sql = ";\n".join(sql_parts[i:i+chunk_size])
            if len(chunk_sql.encode("utf-8")) > 900_000:
                # Fall back to single-statement if chunk is still too large
                for part in sql_parts[i:i+chunk_size]:
                    await d1_query(session, part)
                    await asyncio.sleep(0.05)
            else:
                d1_result = await d1_query(session, chunk_sql)
                if d1_result is None:
                    print("  WARNING: Bulk insert failed for a chunk.")

        total_files += len(batch_files)
        stats["inserted"] += len(batch_models)
        print(f"  Inserted {len(batch_models)} models, {len(batch_files)} files "
              f"(total new/changed: {stats['inserted']}, files: {total_files})")

        page += 1

        if not next_url:
            print("No more pages available.")
            break
    elapsed = time.time() - start_time
    print(f"\n=== Seed Complete ===")
    print(f"Total models processed: {stats['processed']}")
    print(f"Skipped (unchanged): {stats['skipped_incremental']}")
    print(f"Junk/meme skipped: {stats.get('junk_skipped', 0)}")
    print(f"New/changed models inserted: {stats['inserted']}")
    print(f"Total GGUF files stored: {total_files}")
    print(f"Elapsed: {elapsed:.1f}s ({elapsed/60:.1f} min)")

    # Cleanup stale models — delete anything not re-seeded this run (#16)
    # Uses a window: models whose last_seeded is older than (now - window_hours)
    # are considered deleted from HuggingFace and removed from D1.
    window_hours = 6
    stale_cutoff = time.strftime(
        "%Y-%m-%dT%H:%M:%SZ",
        time.gmtime(time.time() - window_hours * 3600),
    )
    print(f"\nCleaning up stale models (not reseeded in last {window_hours}h)...")
    await cleanup_catalog(session, stale_cutoff=stale_cutoff, delete_unseeded=False)

    result = await d1_query(session, "SELECT COUNT(*) as cnt FROM models")
    if result:
        print(f"D1 models count: {result[0]['results'][0]['cnt'] if result[0].get('results') else result}")
    result = await d1_query(session, "SELECT COUNT(*) as cnt FROM gguf_files")
    if result:
        print(f"D1 gguf_files count: {result[0]['results'][0]['cnt'] if result[0].get('results') else result}")


async def maintenance_cleanup(delete_unseeded=False):
    session = None
    await ensure_schema(session)
    await cleanup_catalog(session, delete_unseeded=delete_unseeded)

    checks = {
        "models": "SELECT COUNT(*) as cnt FROM models",
        "gguf_files": "SELECT COUNT(*) as cnt FROM gguf_files",
        "models_without_files": "SELECT COUNT(*) as cnt FROM models WHERE model_id NOT IN (SELECT DISTINCT model_id FROM gguf_files)",
        "files_missing_ram": "SELECT COUNT(*) as cnt FROM gguf_files WHERE estimated_ram_gb IS NULL OR estimated_ram_gb <= 0",
        "split_like_files": (
            "SELECT COUNT(*) as cnt FROM gguf_files WHERE "
            "LOWER(filename) LIKE '%part-%' "
            "OR LOWER(filename) LIKE '%-00001-of-%' "
            "OR LOWER(filename) LIKE '%.gguf.%' "
            "OR LOWER(filename) LIKE '%of-000%'"
        ),
    }
    print("\nPost-cleanup checks:")
    for label, sql in checks.items():
        result = await d1_query(session, sql)
        value = result[0]["results"][0]["cnt"] if result and result[0].get("results") else "?"
        print(f"{label}: {value}")


if __name__ == "__main__":
    if not API_TOKEN:
        print("ERROR: Set CF_API_TOKEN environment variable")
        print("  set CF_API_TOKEN=your_cloudflare_api_token")
        sys.exit(1)

    parser = argparse.ArgumentParser(description="v2 Async seed D1 with GGUF model data (efficient)")
    parser.add_argument("--max-models", type=int, default=MAX_MODELS_DEFAULT, help="Max models to process")
    parser.add_argument("--maintenance-only", action="store_true", help="Only clean existing D1 rows and ensure indexes; do not crawl Hugging Face")
    parser.add_argument("--delete-unseeded", action="store_true", help="During maintenance cleanup, delete models with NULL last_seeded")
    args = parser.parse_args()

    if args.maintenance_only:
        asyncio.run(maintenance_cleanup(delete_unseeded=args.delete_unseeded))
    else:
        asyncio.run(seed_database(max_models=args.max_models))
