# Operations runbook — OpenLLM Studio

Audience: operators of desktop/team deployments. Scope: database rollback,
air-gap operation, egress policy, signing keys, escalation. This runbook is
based on the **current source** (`src-tauri/src/lib.rs` backup + setup code,
`db.rs`, `egress.rs`, `commands.rs`, `audit_logger.rs`, `notary.rs`) and is
deliberately explicit about what is *not* implemented.

## 0. Locate the real paths first

Nothing in the repo root substitutes for the runtime app-data directory. Get it
from the startup log (`[SETUP] App data directory: <path>`), or use the platform
default location for this app. From there:

```
<app-data>/
├── openllm_studio.db                 # canonical database (db.rs: DATABASE_FILE_NAME)
├── backups/
│   ├── .pre-migration-<version>      # marker: RFC3339 timestamp, written LAST
│   └── pre-migration-<version>.db    # the snapshot itself
└── ...
```

`<version>` is `CARGO_PKG_VERSION` of the build that created the snapshot, **not**
a schema version. The app is at schema version 25 (`db.rs:9 LATEST_SCHEMA_VERSION`)
at the time of writing.

---

## 1. Backup semantics (what actually exists)

At startup, before legacy-DB adoption and before migrations run, `run()` calls
`ensure_pre_migration_snapshot(db_path, <app-data>/backups, CARGO_PKG_VERSION)`
when the database already exists (call site in `lib.rs:832-838`; the helper
`ensure_pre_migration_snapshot` itself is at `lib.rs:708`). Exact semantics:

- The snapshot is made with SQLite's online backup API
  (`Backup::run_to_completion(5, 250ms, None)`) — consistent even with other
  connections open — then immediately validated.
- Validation (`sqlite_database_is_readable`) requires: path is a regular file
  (not a symlink), non-empty, and `PRAGMA quick_check` returns `ok`.
- The marker file `.pre-migration-<version>` is written **only after** the
  backup completed and passed validation. **Marker present ⇒ safe to restore.**
- Idempotence: if marker **and** readable snapshot both exist, no new snapshot
  is taken. A stale marker is removed; an unreadable snapshot is deleted and
  recreated. It is therefore **one snapshot per version**, taken on the first
  launch of that version.
- Snapshot creation emits **no startup log line**. Verify via the files.

> ⚠️ **Release-blocker from the audit:** if you re-release at the same version,
> `ensure_pre_migration_snapshot` skips and you get no fresh pre-upgrade safety
> net. Bump `CARGO_PKG_VERSION` (and the matching `package.json` /
> `tauri.conf.json` versions) for every release.

## 2. How to verify a backup (do this BEFORE any restore)

```powershell
# PowerShell — substitute the real app-data dir and version
$bd = "<app-data>\backups"
$v  = "<version>"                      # e.g. 0.1.7
Get-Item "$bd\.pre-migration-$v", "$bd\pre-migration-$v.db" | Select-Object Name,Length,LastWriteTime
Get-Content "$bd\.pre-migration-$v"    # must be a valid RFC3339 timestamp
sqlite3 "$bd\pre-migration-$v.db" "PRAGMA quick_check;"   # must print: ok
```

POSIX equivalent: `ls -l`, `cat`, `sqlite3 <db> "PRAGMA quick_check;"`.

Accept the snapshot only if **all** of these hold:

1. Both files exist and the `.db` is non-zero.
2. The marker contains a timestamp and is newer than or equal to the snapshot
   (marker written last).
3. `PRAGMA quick_check` prints `ok`.
4. The snapshot opens cleanly with the build you intend to restore into (the
   app re-runs its idempotent `initialize_database` on next launch).

## 3. Rollback procedure

Studio ships a built-in backup/restore UI plus Tauri commands; a manual file
copy is only a last resort.

### Preferred: built-in Backups UI (Settings → Backups)

The `Backups` section (`src/components/BackupSection.tsx`, `id="backups"`) lists
every snapshot in the app's backups directory and offers:

- **Back up now** → the `backup_database` command
  (`src-tauri/src/commands.rs:5865`): a consistent SQLite online backup named
  `openllm-studio-backup-<YYYYMMDD-HHMMSS>.db`.
- **Restore** (per row, behind a confirmation dialog) → the `restore_database`
  command (`commands.rs:5939`, registered in `lib.rs:1526`). It first writes a
  `pre-restore-<timestamp>.db` safety snapshot of the current DB, then streams
  the chosen backup **into the live database** with the same online backup API.
  This works even while the SQL plugin holds the DB open (no Windows sharing
  violation) and leaves no stale WAL/SHM files. The command returns "Database
  restored. A restart is recommended to refresh all in-memory state."
- **Delete** (per row) → the `delete_database_backup` command
  (`commands.rs:5995`). Restore and delete are containment-checked: the path is
  canonicalized and must be a file inside the app's backups directory.

The `list_database_backups` command (`commands.rs:5898`) backs the list, newest
first. These commands are registered at `lib.rs:1524-1527`; there is no separate
CLI binary in this build, so use the UI or invoke the commands over the app's
IPC surface.

### Manual file copy (last resort)

1. **Stop the app completely** on every machine/instance. There is no
   single-instance plugin — two windows on one SQLite DB can both hold writes.
   Confirm no `openllm-studio` process is running.
2. **Preserve current state** — restoring overwrites the live DB:
   ```powershell
   Copy-Item "<app-data>\openllm_studio.db" "<app-data>\pre-rollback-$(Get-Date -Format yyyyMMdd-HHmmss).db"
   ```
3. **Verify the target snapshot** per section 2. Do not proceed on a failed check.
4. **Restore** the snapshot over the canonical path:
   ```powershell
   Copy-Item "<app-data>\backups\pre-migration-$v.db" "<app-data>\openllm_studio.db" -Force
   ```
   POSIX: `cp backups/pre-migration-$v.db openllm_studio.db`.
5. **Remove stale SQLite sidecars** (`openllm_studio.db-wal`, `openllm_studio.db-shm`)
   from the broken build, so a stale WAL is not replayed onto the restored DB.
   The built-in `restore_database` avoids this step by using the online backup
   API instead of a file copy.
6. **Restart** and confirm from the log: `=== TAURI APP STARTING ===`,
   `[SETUP] Database path: ...`, `[SETUP] step: license loaded`. Exercise the
   feature that regressed.

### What cannot be rolled back / known gaps

- **Post-snapshot writes are lost.** The snapshot is taken before migrations on
  the first launch of a version; anything written after that point is gone on
  restore. There is no point-in-time/WAL-based recovery in this app.
- **DB only.** Models, signing keys, config files, logs and crash reports are
  not in the snapshot. Back those up separately.
- **A restart is still required.** The built-in restore writes into the live DB,
  but cached/in-memory state only refreshes on restart. A manual copy is only
  detectable at next startup.
- **No new pre-migration snapshot after restore with the same version** (marker
  still present → skip). Bump the version if you want a fresh post-restore
  safety net; note that `restore_database` always takes its own
  `pre-restore-<timestamp>.db` safety snapshot first.
- **Egress policy lives in the same database** (`egress_policy` table, §5), so a
  full DB restore restores the stored policy too — but enforcement on the next
  launch still depends on the startup wiring described in §5.
- **Sync at startup.** Snapshot creation runs synchronously in `setup()` (audit
  finding #4); on a very large DB it can delay first paint. Not a correctness
  issue, but plan maintenance windows accordingly.

---

## 4. Air-gap mode operation

Two separate sources feed the air-gap *state flag*:

- `OPENLLM_AIR_GAPPED=1` (or `true`) forces it at launch, overriding stored config.
- Otherwise the app reads `deployment_config.air_gap` from the DB. The
  `set_air_gap_mode(enabled, allowed_domains, block_all_external)` Tauri command
  persists `air_gap`, sets `data_residency_config.offline_mode =
  enabled || block_all_external`, and stores `allowed_domains`.

Startup confirmation: `Air-gapped launch: true` — emitted via `tracing::info!`,
so it is **hidden in release unless `RUST_LOG=info`** (debug builds show it).

**Honest limitation:** air-gap mode is a *policy state*, not a network firewall.
It does not by itself block outbound traffic:

- The enforced egress guard (`egress.rs`) is a **separate** policy (§5) stored
  in an `egress_policy` table in the app database. Once startup wiring registers
  that path it persists across restarts, but it is still **not** derived
  automatically from `deployment_config.allowed_domains`.
- Enforcement covers outbound HTTP that goes through the app's web commands via
  `egress_allowed`. It does not firewall the OS or third-party subprocesses
  (e.g. a custom `OPENLLM_LLAMA_SERVER_PATH` binary), and cloud features such as
  D1/Supabase are separate code paths.
- For a genuine air-gap, **also** enforce at the host/firewall layer and verify
  the persisted egress policy after every restart (§5). Do not rely on the flag
  alone.

## 5. Egress policy management

`egress.rs` holds a process-global `EgressPolicy { enabled, allowlist, deny_all }`:

- `enabled: false` (default) ⇒ all traffic allowed — legacy behaviour.
- `allowlist`: exact lowercase hosts or `host:port` entries, normalized by a real
  URL parser (so `evil-example.com` never matches an allowlist of `example.com`).
  Default ports are omitted from entries.
- `deny_all: true` ⇒ deny everything regardless of allowlist.

Managed through Tauri commands `set_egress_policy`, `get_egress_policy`,
`egress_snapshot`; `check_url_allowed(url)` delegates to `egress_allowed`. There
is **no documented CLI or config-file path** today — these are set via the app's
IPC surface (enterprise UI/integration).

**Persistence:** `set_egress_policy` mirrors changes into the `egress_policy`
table whenever a database path has been registered (`set_egress_db_path`, wired
at startup); `get_egress_policy` / `egress_snapshot` read that stored row when
present and otherwise return the in-process default. Enforcement on a fresh
launch therefore depends on that startup wiring being in place — verify it after
every restart and after a rollback. Treat a returned
`{enabled:false, allowlist:[], deny_all:false}` on an "air-gapped" host as a
misconfiguration.

## 6. Signing keys — backup and loss

There are **two distinct Ed25519 keys**, both generated on first use and never
overwritten:

| Key | Env override | Default location |
| --- | --- | --- |
| Action-receipt signing key | `OPENLLM_RECEIPT_KEY_DIR` | `<local app-data>/openllm-studio/receipt-signing.key` |
| Shared notary receipt-signing key | `OPENLLM_NOTARY_KEY_DIR` | `<data-dir>/com.openllm.studio/receipt-signing.key` |

Note the different default directory names — back up **both**, or receipts from
one subsystem will not verify after a machine rebuild.

**Back up:** copy each `receipt-signing.key` to encrypted offline storage with
restricted permissions; record the app version/date and which DB snapshot it
belongs to. They are **not** included in the database snapshot.

**Loss / compromise implications:**

- Losing a key causes a new one to be generated on next use. Historical receipts
  signed by the old key can no longer be verified by this machine, and the
  hash-chained audit trail (each receipt links to the previous via `prev_hash`,
  genesis sentinel `000...0`) loses continuity at that point.
- The notary key is documented in source as *shared* with coordinated tooling;
  losing it can break verification across nodes, not just locally.
- **No key-rotation, re-sign, or recovery command exists in the current source.**
  Treat key loss as permanent for historical verification and key compromise as
  a security incident requiring a coordinated re-issue outside the app.

## 7. Escalation

Before escalating, collect:

1. Exact version (`CARGO_PKG_VERSION` / package.json), OS, and the
   `[SETUP] App data directory` / `Database path` log lines.
2. Contents of the `backups/` directory, marker timestamp, and `PRAGMA
   quick_check` output for the candidate snapshot.
3. The precise error strings from `docs/ENVIRONMENT.md` (D1 token missing,
   Supabase manifest unconfigured, license key unverifiable, SSO redirect
   mismatch) — each maps to one variable.
4. Relevant `Air-gapped launch:` / `[TeamHost]` lines (the team-host bearer
   token is never logged; it is returned once to the `start_team_host` caller).

Escalate to engineering when: the marker is missing/unreadable, `quick_check`
fails, a restore does not survive restart, a signing key is lost/suspected
compromised, or egress policy cannot be held enabled across restarts.

Escalate to **security** immediately when: the team host was publicly bound
without per-client keys/firewall, `OPENLLM_DISABLE_AUDIT=1` was used in
production, or a signing key may have leaked. Isolate the host, preserve logs,
and rotate gateway tokens before returning it to service.

---

## Appendix — gaps carried from the production audit

- `OPENLLM_LEGACY_GATEWAY_TOKEN` is a **live opt-in**, not a dead variable:
  setting it to `1`/`true` (default OFF) allows the deprecated shared team
  token at the gateway, with `models:read` scope only — it cannot spend
  inference budget (gateway.rs:33-40, 200). Prefer per-client gateway keys;
  rotate the shared token if it was ever enabled in production.
- One DB snapshot per version only, and it is skipped if the version is not
  bumped — the single most common reason "the backup wasn't there".
- No PITR and no key rotation. Restore is available in-app but needs a restart;
  egress policy persists only when the startup wiring in §5 is present.
- Air-gap state flag ≠ enforced network isolation.
- Snapshot creation blocks startup on large DBs (audit finding #4).
