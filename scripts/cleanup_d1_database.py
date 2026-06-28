"""
Clean the Cloudflare D1 GGUF catalog before reseeding.

This removes the rows that were identified as bad catalog noise:
  - split/sharded GGUF files
  - projector / multimodal sidecar files
  - files with missing or invalid RAM estimates
  - models that no longer have any valid GGUF files

Usage:
    set CF_API_TOKEN=your_token_here
    python scripts/cleanup_d1_database.py
    python scripts/cleanup_d1_database.py --delete-unseeded
"""

import argparse
import asyncio
import os

from seed_d1_database import cleanup_catalog, ensure_schema


ACCOUNT_ID = os.environ.get("CF_ACCOUNT_ID", "760d1df0d4084da63f08748b729501ea")
DATABASE_ID = os.environ.get("CF_DATABASE_ID", "51a9d731-58bd-4ba3-aef9-33930e33c506")
API_TOKEN = os.environ.get("CF_API_TOKEN")


async def main(delete_unseeded: bool) -> None:
    if not API_TOKEN:
        raise SystemExit("ERROR: Set CF_API_TOKEN environment variable")

    session = None
    print(f"Cleaning D1 database {DATABASE_ID} in account {ACCOUNT_ID}")
    await ensure_schema(session)
    await cleanup_catalog(session, delete_unseeded=delete_unseeded)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Clean bad GGUF catalog rows from Cloudflare D1")
    parser.add_argument(
        "--delete-unseeded",
        action="store_true",
        help="Also delete models with NULL last_seeded during cleanup",
    )
    args = parser.parse_args()

    asyncio.run(main(delete_unseeded=args.delete_unseeded))
