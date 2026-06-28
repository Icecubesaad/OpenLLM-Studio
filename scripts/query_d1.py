import argparse
import json
import os
from collections import defaultdict
from urllib import request
from urllib.error import HTTPError, URLError


DEFAULT_ACCOUNT_ID = os.environ.get("CF_ACCOUNT_ID", "760d1df0d4084da63f08748b729501ea")
DEFAULT_DATABASE_ID = os.environ.get("CF_DATABASE_ID", "51a9d731-58bd-4ba3-aef9-33930e33c506")
DEFAULT_TOKEN = os.environ.get("CF_API_TOKEN")


def build_url(account_id: str, database_id: str) -> str:
    return f"https://api.cloudflare.com/client/v4/accounts/{account_id}/d1/database/{database_id}/query"


def d1_query(url: str, token: str, sql: str, params=None):
    payload = {"sql": sql}
    if params is not None:
        payload["params"] = params

    req = request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with request.urlopen(req, timeout=30) as response:
            body = json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        raise RuntimeError(f"D1 HTTP error {exc.code}: {exc.read().decode('utf-8', errors='replace')}") from exc
    except URLError as exc:
        raise RuntimeError(f"D1 request failed: {exc}") from exc

    if not body.get("success"):
        raise RuntimeError(json.dumps(body.get("errors", body), indent=2))

    result = body.get("result", [])
    if not result:
        return []
    return result[0].get("results", [])


def fetch_all(url: str, token: str, sql: str):
    return d1_query(url, token, sql)


def print_header(title: str):
    print()
    print("=" * 80)
    print(title)
    print("=" * 80)


def print_schema(url: str, token: str):
    objects = fetch_all(
        url,
        token,
        "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'index', 'view') ORDER BY type, name",
    )

    print_header("SQLite Objects")
    if not objects:
        print("No sqlite_master entries returned.")
        return

    grouped = defaultdict(list)
    for row in objects:
        grouped[row["type"]].append(row)

    for obj_type in ("table", "view", "index"):
        rows = grouped.get(obj_type, [])
        if not rows:
            continue
        print(f"\n{obj_type.upper()}S")
        for row in rows:
            print(f"- {row['name']}")
            if row.get("sql"):
                print(f"  {row['sql']}")


def print_table_info(url: str, token: str, table: str):
    info = fetch_all(url, token, f"PRAGMA table_info({table})")
    indexes = fetch_all(url, token, f"PRAGMA index_list({table})")
    fk = fetch_all(url, token, f"PRAGMA foreign_key_list({table})")
    count_rows = fetch_all(url, token, f"SELECT COUNT(*) AS cnt FROM {table}")
    count = count_rows[0]["cnt"] if count_rows else 0

    print_header(f"Table: {table}")
    print(f"Row count: {count}")

    print("Columns:")
    if info:
        for col in info:
            notnull = "NOT NULL" if col.get("notnull") else "NULL"
            default = f" DEFAULT {col['dflt_value']}" if col.get("dflt_value") is not None else ""
            pk = " PRIMARY KEY" if col.get("pk") else ""
            print(f"- {col['name']} | {col['type']} | {notnull}{default}{pk}")
    else:
        print("- no column info returned")

    print("Indexes:")
    if indexes:
        for idx in indexes:
            print(f"- {idx.get('name')} | unique={bool(idx.get('unique'))} | origin={idx.get('origin')}")
    else:
        print("- no indexes returned")

    print("Foreign keys:")
    if fk:
        for row in fk:
            print(
                f"- {row.get('from')} -> {row.get('table')}.{row.get('to')} "
                f"(on_update={row.get('on_update')}, on_delete={row.get('on_delete')})"
            )
    else:
        print("- none")


def print_row_sample(url: str, token: str, table: str, limit: int = 3):
    rows = fetch_all(url, token, f"SELECT * FROM {table} LIMIT {limit}")
    print(f"\nSample rows from {table}:")
    if not rows:
        print("- none")
        return
    for i, row in enumerate(rows, 1):
        print(f"- row {i}: {json.dumps(row, ensure_ascii=True)}")


def print_model_health(url: str, token: str, sample_size: int, top_n: int):
    print_header("Model Data Health")

    metrics = {
        "models": "SELECT COUNT(*) AS cnt FROM models",
        "files": "SELECT COUNT(*) AS cnt FROM gguf_files",
        "models_with_files": "SELECT COUNT(DISTINCT model_id) AS cnt FROM gguf_files",
        "models_missing_last_seeded": "SELECT COUNT(*) AS cnt FROM models WHERE last_seeded IS NULL OR TRIM(last_seeded) = ''",
        "files_missing_quantization": "SELECT COUNT(*) AS cnt FROM gguf_files WHERE quantization IS NULL OR TRIM(quantization) = ''",
        "files_missing_ram": "SELECT COUNT(*) AS cnt FROM gguf_files WHERE estimated_ram_gb IS NULL",
        "split_like_files": (
            "SELECT COUNT(*) AS cnt FROM gguf_files "
            "WHERE LOWER(filename) LIKE '%part-%' "
            "OR LOWER(filename) LIKE '%-00001-of-%' "
            "OR LOWER(filename) LIKE '%.gguf.%' "
            "OR LOWER(filename) LIKE '%of-000%'"
        ),
    }

    for label, sql in metrics.items():
        rows = fetch_all(url, token, sql)
        value = rows[0]["cnt"] if rows else 0
        print(f"{label}: {value}")

    print("\nTop quantization counts:")
    quants = fetch_all(
        url,
        token,
        "SELECT COALESCE(quantization, 'NULL') AS quantization, COUNT(*) AS cnt "
        "FROM gguf_files GROUP BY COALESCE(quantization, 'NULL') ORDER BY cnt DESC LIMIT 12",
    )
    for row in quants:
        print(f"- {row['quantization']}: {row['cnt']}")

    print("\nLargest estimated RAM files:")
    largest = fetch_all(
        url,
        token,
        f"SELECT model_id, filename, quantization, estimated_ram_gb, size_gb "
        f"FROM gguf_files ORDER BY estimated_ram_gb DESC LIMIT {top_n}",
    )
    for row in largest:
        print(
            f"- {row['model_id']} | {row['filename']} | q={row.get('quantization')} "
            f"| ram={row.get('estimated_ram_gb')} | size={row.get('size_gb')}"
        )

    print("\nRepresentative recommendations for a 7.33 GB machine:")
    recs = fetch_all(
        url,
        token,
        """
        SELECT
            m.model_id,
            m.parameter_count,
            m.downloads,
            m.likes,
            g.filename,
            g.quantization,
            g.estimated_ram_gb
        FROM models m
        JOIN gguf_files g ON m.model_id = g.model_id
        WHERE g.estimated_ram_gb IS NOT NULL
          AND g.estimated_ram_gb <= 7.33
          AND LOWER(g.filename) NOT LIKE '%part-%'
          AND LOWER(g.filename) NOT LIKE '%-00001-of-%'
          AND LOWER(g.filename) NOT LIKE '%.gguf.%'
          AND LOWER(g.filename) NOT LIKE '%of-000%'
        ORDER BY m.downloads DESC, g.estimated_ram_gb ASC
        LIMIT 40
        """,
    )

    seen = set()
    kept = []
    for row in recs:
        key = row["model_id"].split("/")[-1].replace("-GGUF", "").replace("-gguf", "").lower()
        if key in seen:
            continue
        seen.add(key)
        kept.append(row)
        if len(kept) >= sample_size:
            break

    if not kept:
        print("- none")
    else:
        for idx, row in enumerate(kept, 1):
            print(
                f"- #{idx} {row['model_id']} | q={row.get('quantization')} "
                f"| ram={row.get('estimated_ram_gb')} | dl={row.get('downloads')} | likes={row.get('likes')}"
            )


def print_integrity_checks(url: str, token: str):
    print_header("Integrity Checks")
    checks = [
        ("orphan gguf rows", "SELECT COUNT(*) AS cnt FROM gguf_files WHERE model_id NOT IN (SELECT model_id FROM models)"),
        ("duplicate gguf filenames per model", "SELECT COUNT(*) AS cnt FROM (SELECT model_id, filename, COUNT(*) AS c FROM gguf_files GROUP BY model_id, filename HAVING c > 1)"),
        ("models without files", "SELECT COUNT(*) AS cnt FROM models WHERE model_id NOT IN (SELECT DISTINCT model_id FROM gguf_files)"),
        ("rows with null last_modified", "SELECT COUNT(*) AS cnt FROM models WHERE last_modified IS NULL OR TRIM(last_modified) = ''"),
        ("rows with null description", "SELECT COUNT(*) AS cnt FROM models WHERE description IS NULL OR TRIM(description) = ''"),
    ]

    for label, sql in checks:
        rows = fetch_all(url, token, sql)
        value = rows[0]["cnt"] if rows else 0
        print(f"{label}: {value}")


def main():
    parser = argparse.ArgumentParser(description="Inspect the Cloudflare D1 GGUF database structure and health")
    parser.add_argument("--account-id", default=DEFAULT_ACCOUNT_ID)
    parser.add_argument("--database-id", default=DEFAULT_DATABASE_ID)
    parser.add_argument("--token", default=DEFAULT_TOKEN)
    parser.add_argument("--table", action="append", help="Print extra table details for a specific table; can repeat")
    parser.add_argument("--sample-size", type=int, default=8)
    parser.add_argument("--top-n", type=int, default=5)
    args = parser.parse_args()

    if not args.token:
        raise SystemExit("CF_API_TOKEN is required, or pass --token")

    url = build_url(args.account_id, args.database_id)

    print_header("Connection")
    print(f"Account: {args.account_id}")
    print(f"Database: {args.database_id}")
    print(f"URL: {url}")

    print_schema(url, args.token)
    print_table_info(url, args.token, "models")
    print_table_info(url, args.token, "gguf_files")
    print_model_health(url, args.token, args.sample_size, args.top_n)
    print_integrity_checks(url, args.token)
    print_row_sample(url, args.token, "models", 2)
    print_row_sample(url, args.token, "gguf_files", 2)

    if args.table:
        for table in args.table:
            print_table_info(url, args.token, table)
            print_row_sample(url, args.token, table, 3)


if __name__ == "__main__":
    main()
