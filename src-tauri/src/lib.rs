// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

// Module declarations
pub mod access_reviews;
pub mod ai_metrics;
pub mod app_logging;
pub mod audit_logger;
pub mod classification;
pub mod cloud_registry;
pub mod cluster;
pub mod cluster_commands;
pub mod cluster_tls;
pub mod coding_commands;
pub mod command_gating_tests;
#[cfg(test)]
pub mod b2b_tests;
pub mod commands;
pub mod compliance_reports;
pub mod d1_client;
pub mod db;
pub mod deploy_bundle;
pub mod discovery;
pub mod document_parser;
pub mod download_manager;
pub mod egress;
pub mod error;
pub mod evidence;
pub mod feature_migrations;
pub mod file_watcher;
pub mod fleet_tasks;
pub mod gpu_pool;
pub mod hardware;
pub mod huggingface;
pub mod it_admin;
pub mod license_manager;
pub mod llama_binaries;
pub mod local_runtime;
pub mod lsp;
pub mod mcp;
pub mod metrics_aggregator;
pub mod model_recommender;
pub mod model_store;
pub mod models;
pub mod notary;
pub mod optimization;
pub mod permissions;
pub mod prefix_cache;
pub mod policy;
pub mod providers;
pub mod sandbox;
pub mod search_commands;
pub mod secure_key_storage;
pub mod semantic_search;
pub mod secret_vault;
pub mod signature_trust;
pub mod skills_commands;
pub mod starter_kits;
pub mod sso;
pub mod team_client;
pub mod team_host;
pub mod team_seats;
pub mod telemetry;
pub mod terminal;
pub mod tuner;
pub mod usage_tracker;
pub mod use_case_intake;
pub mod web_commands;

#[cfg(test)]
mod tests;

use crate::error::AppError;
use rusqlite::Connection;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::Manager;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

fn cleanup_temp_files(model_root: &std::path::Path) -> Result<(), std::io::Error> {
    for entry in std::fs::read_dir(model_root)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if path.is_file() && (name_str.ends_with(".tmp") || name_str.ends_with(".partial")) {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(())
}

fn is_air_gapped_launch(db_path: &std::path::Path) -> bool {
    if std::env::var("OPENLLM_AIR_GAPPED").ok().map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
        return true;
    }
    let conn = match rusqlite::Connection::open(db_path) {
        Ok(c) => c,
        Err(_) => return false,
    };
    let json: Option<String> = conn
        .query_row("SELECT config_json FROM deployment_config WHERE id = 1", [], |row| row.get(0))
        .ok();
    if let Some(json) = json {
        if let Ok(config) = serde_json::from_str::<crate::it_admin::DeploymentConfig>(&json) {
            return config.air_gap;
        }
    }
    false
}

fn sqlite_database_is_readable(path: &std::path::Path) -> bool {
    if crate::db::validate_regular_database_path(path).is_err() {
        return false;
    }
    if std::fs::metadata(path)
        .map(|metadata| metadata.len() == 0)
        .unwrap_or(true)
    {
        return false;
    }

    let Ok(connection) = crate::db::open_read_only_connection(path) else {
        return false;
    };

    connection
        .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
        .map(|result| result.eq_ignore_ascii_case("ok"))
        .unwrap_or(false)
}

fn open_read_only_database(path: &std::path::Path) -> Result<Connection, String> {
    crate::db::open_read_only_connection(path)
        .map_err(|e| format!("Failed to open read-only database {}: {e}", path.display()))
}

fn legacy_adoption_marker(canonical_path: &std::path::Path) -> std::path::PathBuf {
    canonical_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join(format!(
            ".{}.legacy-adopted",
            canonical_path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(crate::db::DATABASE_FILE_NAME)
        ))
}

fn remove_sqlite_sidecars(path: &std::path::Path) -> Result<(), String> {
    for suffix in ["-wal", "-shm"] {
        let sidecar = path.with_file_name(format!(
            "{}{}",
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("openllm_studio.db"),
            suffix
        ));
        match std::fs::remove_file(&sidecar) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "Failed to remove SQLite sidecar {}: {}",
                    sidecar.display(),
                    error
                ));
            }
        }
    }
    Ok(())
}

fn backup_database(
    source_path: &std::path::Path,
    destination_path: &std::path::Path,
) -> Result<(), String> {
    let source = open_read_only_database(source_path)?;
    let mut destination = crate::db::open_native_connection(destination_path)
        .map_err(|e| format!("Failed to create database copy: {e}"))?;
    let backup = rusqlite::backup::Backup::new(&source, &mut destination)
        .map_err(|e| format!("Failed to start database copy: {e}"))?;
    backup
        .run_to_completion(5, std::time::Duration::from_millis(250), None)
        .map_err(|e| format!("Failed to finish database copy: {e}"))?;
    drop(backup);
    drop(destination);
    Ok(())
}

const DURABLE_DATABASE_TABLES: &[&str] = &[
    "conversations",
    "messages",
    "optimization_settings",
    "hardware_info",
    "external_model_paths",
    "agent_sessions",
    "agent_messages",
    "projects",
    "licenses",
    "licenses_v2",
    "usage_counts",
    "audit_events",
    "usage_metrics",
    "user_profile",
    "shared_models",
    "shared_sessions",
    "prompt_library",
    "team_members",
    "enterprise_config",
];

fn database_table_exists(conn: &Connection, schema: &str, table: &str) -> Result<bool, String> {
    let sql = format!(
        "SELECT EXISTS(
             SELECT 1 FROM {schema}.sqlite_master
             WHERE type = 'table' AND name = ?1
         )"
    );
    conn.query_row(&sql, [table], |row| row.get(0))
        .map_err(|e| format!("Failed to inspect {schema}.{table}: {e}"))
}

fn database_table_columns(
    conn: &Connection,
    schema: &str,
    table: &str,
) -> Result<Vec<String>, String> {
    let sql = format!("PRAGMA {schema}.table_info('{table}')");
    conn.prepare(&sql)
        .map_err(|e| format!("Failed to inspect {schema}.{table} columns: {e}"))?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("Failed to read {schema}.{table} columns: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to parse {schema}.{table} columns: {e}"))
}

fn quote_database_identifiers(columns: &[String]) -> String {
    columns
        .iter()
        .map(|column| format!("\"{}\"", column.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(", ")
}

fn merge_legacy_database(
    destination: &mut Connection,
    legacy_path: &std::path::Path,
) -> Result<(), String> {
    destination
        .execute(
            "ATTACH DATABASE ?1 AS legacy",
            rusqlite::params![legacy_path.to_string_lossy().to_string()],
        )
        .map_err(|e| format!("Failed to attach legacy database: {e}"))?;

    let result = (|| -> Result<(), String> {
        let tx = destination
            .unchecked_transaction()
            .map_err(|e| format!("Failed to begin legacy data merge: {e}"))?;

        for table in DURABLE_DATABASE_TABLES {
            if !database_table_exists(&tx, "main", table)?
                || !database_table_exists(&tx, "legacy", table)?
            {
                continue;
            }

            let main_columns = database_table_columns(&tx, "main", table)?;
            let legacy_columns = database_table_columns(&tx, "legacy", table)?;
            let columns: Vec<String> = main_columns
                .into_iter()
                .filter(|column| legacy_columns.iter().any(|legacy| legacy == column))
                .collect();
            if columns.is_empty() {
                continue;
            }

            if *table == "optimization_settings" {
                let invalid_rows: i64 = tx
                    .query_row(
                        "SELECT COUNT(*)
                         FROM legacy.optimization_settings
                         WHERE id <> 1 OR id IS NULL",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|e| format!("Failed to validate legacy optimization settings: {e}"))?;
                if invalid_rows > 0 {
                    return Err(
                        "Failed to merge legacy optimization settings: expected a single row with id 1"
                            .to_string(),
                    );
                }
            }

            // A native database may already contain the default singleton row
            // while the legacy database contains the user's customized row.
            // Prefer the customized legacy settings only when native values
            // are still untouched defaults; otherwise INSERT OR IGNORE keeps
            // the already-active native settings.
            let mut native_is_default = false;
            if *table == "optimization_settings" {
                native_is_default = tx
                    .query_row(
                        "SELECT
                            COALESCE(num_ctx, 8192) = 8192
                            AND COALESCE(num_gpu, 1) = 1
                            AND COALESCE(num_batch, 512) = 512
                            AND COALESCE(num_thread, 8) = 8
                            AND COALESCE(flash_attention, 0) = 0
                            AND COALESCE(selected_gpu_name, '') = ''
                            AND COALESCE(gpu_mode, 'balanced') = 'balanced'
                            AND COALESCE(speculative_decoding, 0) = 0
                            AND COALESCE(prompt_caching, 1) = 1
                            AND COALESCE(model_download_path, '') = ''
                            AND COALESCE(web_search_provider, 'brave') = 'brave'
                            AND COALESCE(tavily_api_key, '') = ''
                            AND COALESCE(tinyfish_api_key, '') = ''
                            AND COALESCE(firecrawl_api_key, '') = ''
                            AND COALESCE(cache_type_k, 'auto') = 'auto'
                            AND COALESCE(cache_type_v, 'auto') = 'auto'
                            AND COALESCE(use_fit, 0) = 0
                            AND n_cpu_moe IS NULL
                            AND ubatch_size IS NULL
                         FROM main.optimization_settings
                         WHERE id = 1",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap_or(false);
                if native_is_default {
                    tx.execute("DELETE FROM main.optimization_settings WHERE id = 1", [])
                        .map_err(|e| format!("Failed to replace default optimization row: {e}"))?;
                }
            }

            let quoted_columns = quote_database_identifiers(&columns);
            let mut sql = if *table == "audit_events" {
                // A legacy PROVE database has its own 1..M chain_index
                // sequence. Copying it verbatim collides with the candidate's
                // 1..N sequence under migration 040's UNIQUE index and aborts
                // the whole adoption (and therefore startup). Imported rows
                // become unordered legacy history: clear their chain index,
                // and give NULL integrity hashes the same GENESIS sentinel the
                // insert path uses for the predecessor link so the first new
                // receipt after them still verifies.
                let genesis = crate::audit_logger::GENESIS_HASH;
                let select_list = columns
                    .iter()
                    .map(|column| match column.as_str() {
                        // Imported IDs can collide with the native database's
                        // existing rows. Let SQLite assign fresh ones.
                        "id" => "NULL".to_string(),
                        "chain_index" => "NULL".to_string(),
                        "integrity_hash" => {
                            format!("COALESCE(legacy_row.\"integrity_hash\", '{genesis}')")
                        }
                        other => format!("legacy_row.\"{other}\""),
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                format!(
                    "INSERT INTO main.\"audit_events\" ({quoted_columns})
                     SELECT {select_list} FROM legacy.\"audit_events\" AS legacy_row"
                )
            } else {
                format!(
                    "INSERT INTO main.\"{table}\" ({quoted_columns})
                     SELECT {quoted_columns} FROM legacy.\"{table}\" AS legacy_row"
                )
            };
            if matches!(*table, "messages" | "agent_messages" | "shared_sessions") {
                let (parent_table, parent_column) = match *table {
                    "messages" => ("conversations", "conversation_id"),
                    "agent_messages" => ("agent_sessions", "session_id"),
                    "shared_sessions" => ("agent_sessions", "session_id"),
                    _ => unreachable!(),
                };
                if columns.iter().any(|column| column == parent_column) {
                    sql.push_str(&format!(
                        " WHERE EXISTS (
                             SELECT 1 FROM main.\"{parent_table}\" AS parent_row
                             WHERE parent_row.id = legacy_row.\"{parent_column}\"
                         )"
                    ));
                }
            }
            if *table == "optimization_settings" && !native_is_default {
                // The settings table is a singleton. Once the native database
                // has a non-default row, retain it rather than silently
                // dropping it on a primary-key conflict.
                sql.push_str(" WHERE legacy_row.\"id\" <> 1");
            }
            tx.execute(&sql, [])
                .map_err(|e| format!("Failed to merge legacy {table} data: {e}"))?;
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit legacy data merge: {e}"))
    })();

    let detach_result = destination
        .execute_batch("DETACH DATABASE legacy")
        .map_err(|e| format!("Failed to detach legacy database: {e}"));
    result.and(detach_result)
}

fn sqlite_displaced_path(path: &std::path::Path, token: &str, suffix: &str) -> std::path::PathBuf {
    path.parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join(format!(
            ".{}.pre-adoption-{token}{suffix}",
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("openllm_studio.db")
        ))
}

fn sqlite_snapshot_path(path: &std::path::Path, token: &str, suffix: &str) -> std::path::PathBuf {
    path.parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join(format!(
            ".{}.pre-adoption-{token}.snapshot{suffix}",
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("openllm_studio.db")
        ))
}

fn canonical_database_files(path: &std::path::Path) -> [(std::path::PathBuf, String); 3] {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(crate::db::DATABASE_FILE_NAME);
    [
        (path.to_path_buf(), String::new()),
        (
            path.with_file_name(format!("{file_name}-wal")),
            "-wal".to_string(),
        ),
        (
            path.with_file_name(format!("{file_name}-shm")),
            "-shm".to_string(),
        ),
    ]
}

/// Copy the exact native files before opening SQLite. Read-only SQLite
/// connections can update WAL/SHM lock state, so a later rollback must restore
/// byte-for-byte sidecars rather than relying only on a renamed live file.
fn snapshot_canonical_database_files(
    path: &std::path::Path,
    token: &str,
) -> Result<Vec<(std::path::PathBuf, Option<std::path::PathBuf>)>, String> {
    let mut snapshots = Vec::new();
    for (original, suffix) in canonical_database_files(path) {
        match std::fs::symlink_metadata(&original) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                remove_database_snapshots(&snapshots);
                return Err(format!(
                    "Database file cannot be a symlink: {}",
                    original.display()
                ));
            }
            Ok(_) => {
                let snapshot = sqlite_snapshot_path(path, token, &suffix);
                if let Err(error) = std::fs::copy(&original, &snapshot) {
                    for (_, previous) in snapshots.drain(..) {
                        if let Some(previous) = previous {
                            let _ = std::fs::remove_file(previous);
                        }
                    }
                    return Err(format!(
                        "Failed to snapshot database file {}: {error}",
                        original.display()
                    ));
                }
                snapshots.push((original, Some(snapshot)));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                snapshots.push((original, None));
            }
            Err(error) => {
                remove_database_snapshots(&snapshots);
                return Err(format!(
                    "Failed to inspect database file {}: {error}",
                    original.display()
                ));
            }
        }
    }
    Ok(snapshots)
}

fn restore_canonical_database_files(
    snapshots: &[(std::path::PathBuf, Option<std::path::PathBuf>)],
) -> Result<(), String> {
    for (original, snapshot) in snapshots {
        match snapshot {
            Some(snapshot) => {
                match std::fs::remove_file(original) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(format!(
                            "Failed to clear database file {} for rollback: {error}",
                            original.display()
                        ));
                    }
                }
                std::fs::copy(snapshot, original).map_err(|error| {
                    format!(
                        "Failed to restore database file {}: {error}",
                        original.display()
                    )
                })?;
            }
            None => match std::fs::remove_file(original) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(format!(
                        "Failed to remove new database file {} during rollback: {error}",
                        original.display()
                    ));
                }
            },
        }
    }
    Ok(())
}

fn remove_database_snapshots(snapshots: &[(std::path::PathBuf, Option<std::path::PathBuf>)]) {
    for (_, snapshot) in snapshots {
        if let Some(snapshot) = snapshot {
            let _ = std::fs::remove_file(snapshot);
        }
    }
}

fn restore_displaced_files(
    staged: &[(std::path::PathBuf, std::path::PathBuf)],
) -> Result<(), String> {
    for (original, displaced) in staged.iter().rev() {
        if displaced.exists() {
            std::fs::rename(displaced, original).map_err(|e| {
                format!(
                    "Failed to restore displaced database file {}: {e}",
                    original.display()
                )
            })?;
        }
    }
    Ok(())
}

/// Adopt the database written by older SQL-plugin builds while merging any
/// durable rows already written to the canonical native database.
fn adopt_legacy_database(
    legacy_path: &std::path::Path,
    canonical_path: &std::path::Path,
) -> Result<bool, String> {
    if legacy_path == canonical_path
        || !legacy_path.exists()
        || !sqlite_database_is_readable(legacy_path)
        || legacy_adoption_marker(canonical_path).exists()
    {
        return Ok(false);
    }

    crate::db::validate_regular_database_path(canonical_path)?;

    let parent = canonical_path
        .parent()
        .ok_or_else(|| "Canonical database path has no parent".to_string())?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create database directory: {}", e))?;
    let temporary_path = parent.join(format!(
        ".{}.migration-{}",
        canonical_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("openllm_studio.db"),
        uuid::Uuid::new_v4()
    ));
    let token = uuid::Uuid::new_v4().to_string();
    let raw_snapshots = snapshot_canonical_database_files(canonical_path, &token)?;

    let result = (|| -> Result<(), String> {
        let canonical_is_readable = sqlite_database_is_readable(canonical_path);
        if canonical_is_readable {
            backup_database(canonical_path, &temporary_path)?;
        } else {
            backup_database(legacy_path, &temporary_path)?;
        }

        {
            let mut candidate = crate::db::open_native_connection(&temporary_path)
                .map_err(|e| format!("Failed to open migration candidate: {e}"))?;
            crate::db::ensure_complete_schema(&candidate)?;
            // The feature migrations must be live BEFORE the legacy merge:
            // merge_legacy_database intersects the native and legacy column
            // sets, so a pre-receipt audit table would silently drop the
            // integrity_hash / chain_index columns from every merged row.
            feature_migrations::apply_feature_migrations(&candidate)
                .map_err(|e| format!("Failed to apply feature migrations before legacy merge: {e}"))?;
            if canonical_is_readable {
                merge_legacy_database(&mut candidate, legacy_path)?;
            }
            crate::db::ensure_complete_schema(&candidate)?;
            // Re-run the feature migrations after the merge: migration 040
            // re-applies its chain dedup / UNIQUE index against the combined
            // ledger, and every other feature table is repaired idempotently.
            feature_migrations::apply_feature_migrations(&candidate)
                .map_err(|e| format!("Failed to re-apply feature migrations after legacy merge: {e}"))?;
            candidate
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|e| format!("Failed to checkpoint migration candidate: {e}"))?;
        }
        remove_sqlite_sidecars(&temporary_path)?;

        let mut staged = Vec::new();
        for (original, suffix) in canonical_database_files(canonical_path) {
            if std::fs::symlink_metadata(&original).is_ok() {
                let displaced = sqlite_displaced_path(canonical_path, &token, &suffix);
                if let Err(error) = std::fs::rename(&original, &displaced) {
                    restore_displaced_files(&staged).map_err(|restore| {
                        format!(
                            "Failed to stage {} ({error}); {restore}",
                            original.display()
                        )
                    })?;
                    return Err(format!("Failed to stage {}: {error}", original.display()));
                }
                staged.push((original, displaced));
            }
        }

        if let Err(error) = std::fs::rename(&temporary_path, canonical_path) {
            restore_displaced_files(&staged)?;
            return Err(format!("Failed to activate migrated database: {error}"));
        }
        if !sqlite_database_is_readable(canonical_path) {
            let _ = std::fs::remove_file(canonical_path);
            let _ = remove_sqlite_sidecars(canonical_path);
            restore_displaced_files(&staged)?;
            return Err("Activated database failed validation".to_string());
        }

        // The staged files are a valid pre-adoption snapshot. Remove them
        // only after the replacement has been reopened and checked.
        for (_, displaced) in staged {
            let _ = std::fs::remove_file(displaced);
        }
        // Keep the legacy database as a user-recoverable archive, but avoid
        // replacing the canonical database on every startup. A failed marker
        // write is deliberately non-fatal: the completed merge is still
        // valid and a later startup can safely repeat the idempotent merge.
        let _ = std::fs::write(
            legacy_adoption_marker(canonical_path),
            chrono::Utc::now().to_rfc3339(),
        );
        Ok(())
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&temporary_path);
        let _ = remove_sqlite_sidecars(&temporary_path);
        let _ = restore_canonical_database_files(&raw_snapshots);
        remove_database_snapshots(&raw_snapshots);
    } else {
        remove_database_snapshots(&raw_snapshots);
    }
    result.map(|()| true)
}

fn create_database_snapshot(
    database_path: &std::path::Path,
    snapshot_path: &std::path::Path,
) -> Result<(), String> {
    if let Some(parent) = snapshot_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create snapshot directory: {e}"))?;
    }

    let source = crate::db::open_native_connection(database_path)
        .map_err(|e| format!("Failed to open database for snapshot: {e}"))?;
    let mut destination = crate::db::open_native_connection(snapshot_path)
        .map_err(|e| format!("Failed to create database snapshot: {e}"))?;
    let mut backup = rusqlite::backup::Backup::new(&source, &mut destination)
        .map_err(|e| format!("Failed to start database snapshot: {e}"))?;
    backup
        .run_to_completion(5, std::time::Duration::from_millis(250), None)
        .map_err(|e| format!("Failed to finish database snapshot: {e}"))?;
    drop(backup);
    drop(destination);

    if !sqlite_database_is_readable(snapshot_path) {
        return Err("Database snapshot failed validation".to_string());
    }
    Ok(())
}

fn ensure_pre_migration_snapshot(
    database_path: &std::path::Path,
    backups_dir: &std::path::Path,
    version: &str,
) -> Result<bool, String> {
    std::fs::create_dir_all(backups_dir)
        .map_err(|e| format!("Failed to create backups directory: {e}"))?;
    let marker = backups_dir.join(format!(".pre-migration-{version}"));
    let snapshot = backups_dir.join(format!("pre-migration-{version}.db"));
    if marker.exists() && snapshot.exists() && sqlite_database_is_readable(&snapshot) {
        return Ok(false);
    }
    if marker.exists() {
        std::fs::remove_file(&marker)
            .map_err(|e| format!("Failed to remove stale migration snapshot marker: {e}"))?;
    }
    if snapshot.exists() && !sqlite_database_is_readable(&snapshot) {
        std::fs::remove_file(&snapshot)
            .map_err(|e| format!("Failed to remove invalid database snapshot: {e}"))?;
    }
    if !snapshot.exists() {
        create_database_snapshot(database_path, &snapshot)?;
    }

    // The marker is written only after the backup has completed and passed
    // validation; its presence means the snapshot is safe to restore.
    std::fs::write(&marker, chrono::Utc::now().to_rfc3339())
        .map_err(|e| format!("Failed to write migration snapshot marker: {e}"))?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    // APP-03: Capture panics to a log file. Packaged Tauri webviews hide stderr,
    // so without this an unwrap() crash is invisible to users and support.
    {
        let panic_log_path = std::env::temp_dir().join("openllm-studio-panic.log");
        std::panic::set_hook(Box::new(move |info| {
            let thread = std::thread::current();
            let name = thread.name().unwrap_or("<unnamed>");
            let location = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".into());
            let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "Box<Any>".to_string()
            };
            let line = format!(
                "[{}] PANIC in thread '{}': {} @ {}\n",
                chrono::Utc::now().to_rfc3339(),
                name,
                payload,
                location
            );
            eprintln!("{}", line.trim_end());
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&panic_log_path)
            {
                use std::io::Write;
                let _ = f.write_all(line.as_bytes());
            }
        }));
    }

    // Initialize tracing subscriber for structured logging.
    // In debug: all traces go to stderr. In release: filtered by env var.
    {
        use tracing_subscriber::filter::EnvFilter;
        let default_level = if cfg!(debug_assertions) {
            "info"
        } else {
            "warn"
        };
        let filter =
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(default_level));
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_target(false)
            .try_init();
    }

    println!("=== TAURI APP STARTING ===");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Get the app data directory
            let app_data_dir = app.path().app_data_dir()
                .map_err(|e| AppError::RuntimeError(format!("Failed to get app data directory: {}", e)))?;

            // Create the directory if it doesn't exist
            std::fs::create_dir_all(&app_data_dir)
                .map_err(|e| AppError::RuntimeError(format!("Failed to create app data directory: {}", e)))?;

            #[cfg(not(debug_assertions))]
            {
                let (log_redirects, log_path) = app_logging::init_logging(&app_data_dir)
                    .map_err(|e| AppError::RuntimeError(format!("Failed to initialize file logging: {}", e)))?;
                app.manage(log_redirects);
                println!("[SETUP] Log file: {}", log_path.to_string_lossy());
            }

            #[cfg(debug_assertions)]
            println!("[SETUP] Dev mode logging stays on the terminal");

            println!("[SETUP] App data directory: {}", app_data_dir.to_string_lossy());

            // Restore inference providers saved in a previous session. Keys
            // come from secure key storage, never from the config file.
            match providers::load_persisted_providers() {
                Ok(0) => {}
                Ok(count) => println!("[SETUP] Restored {count} saved inference provider(s)"),
                Err(error) => eprintln!("[SETUP] Could not restore saved providers: {error}"),
            }

            // Store the database path in app state for easy access
            let db_path = crate::db::canonical_database_path(&app_data_dir);

            // Snapshot the existing native database before adoption can stage
            // or replace it. The displaced file is also retained until the
            // replacement has been reopened and validated.
            if db_path.exists() {
                ensure_pre_migration_snapshot(
                    &db_path,
                    &app_data_dir.join("backups"),
                    env!("CARGO_PKG_VERSION"),
                )
                .map_err(AppError::RuntimeError)?;
            }
            if let Ok(config_dir) = app.path().app_config_dir() {
                let legacy_db_path = config_dir.join("openllm_studio.db");
                if adopt_legacy_database(&legacy_db_path, &db_path)
                    .map_err(AppError::RuntimeError)?
                {
                    println!(
                        "[SETUP] Adopted legacy database from {}",
                        legacy_db_path.to_string_lossy()
                    );
                }
            }
            println!("[SETUP] Database path: {}", db_path.to_string_lossy());

            // Native Rust owns this database. Migrations and repair run before
            // any frontend command can open it, including after a manual wipe.
            let init_conn = crate::db::initialize_database(&db_path).map_err(AppError::RuntimeError)?;
            // Migrations 040-043 used to ship as dead SQL files. Apply them on
            // every startup so fresh installs and partial upgrades converge.
            feature_migrations::apply_feature_migrations(&init_conn)?;
            // Product-layer tables (migration 045) are applied here as well as
            // defensively by each owning module, so a fresh install is ready
            // before the first IPC command can run.
            init_conn
                .execute_batch(include_str!("../migrations/045_product_layer.sql"))
                .map_err(|error| AppError::RuntimeError(format!("DB error: {error}")))?;
            // Promotion receipt binding: new gateway key columns and the
            // transaction-scoped receipt path. Idempotent on every startup.
            init_conn
                .execute_batch(include_str!("../migrations/046_promotion_atomic.sql"))
                .map_err(|error| AppError::RuntimeError(format!("DB error: {error}")))?;
            team_host::rbac::ensure_gateway_receipt_binding_schema(&init_conn)
                .map_err(AppError::RuntimeError)?;
            // Restore durable AI telemetry samples after the schema is ready.
            // Telemetry is best-effort: a failure must not prevent app startup.
            if let Err(error) = ai_metrics::init_persistence(&db_path) {
                tracing::warn!(%error, "AI metrics persistence unavailable; using in-memory only");
            }
            drop(init_conn);
            // Start the signed-evidence scheduler (idempotent per db path).
            evidence::start_evidence_scheduler(db_path.clone());

            // Egress persistence must be wired before any network-facing
            // command runs. On a governed install (owner / signed licence /
            // SSO configured) a fresh database gets the strict default; only
            // ungoverned/dev installs keep the legacy permissive fallback.
            egress::set_egress_db_path(&db_path);
            let governed_install = crate::team_host::rbac::open_governance_db(&db_path)
                .map(|conn| crate::team_host::rbac::governed_install(&conn))
                .unwrap_or(false);
            let had_persisted_policy = egress::has_persisted_policy(&db_path);
            let egress_policy = if governed_install && !had_persisted_policy {
                let strict = egress::EgressPolicy::strict_default();
                egress::set_egress_policy(strict.clone());
                println!(
                    "[STARTUP] egress policy: STRICT default auto-applied (governed install, no persisted policy)"
                );
                strict
            } else {
                let policy = egress::load_persisted_policy(&db_path);
                egress::set_egress_policy(policy.clone());
                println!(
                    "[STARTUP] egress policy: governed={} had_persisted_policy={} source={}",
                    governed_install,
                    had_persisted_policy,
                    if had_persisted_policy { "persisted" } else { "legacy permissive" }
                );
                policy
            };
            println!(
                "[STARTUP] egress policy effective: enabled={} deny_all={} allowlist={}",
                egress_policy.enabled, egress_policy.deny_all, egress_policy.allowlist.len()
            );

            // Append-only receipt triggers (migration 044) are ON BY DEFAULT:
            // an evidence ledger that can be silently edited is not evidence.
            // Only an explicit developer escape hatch disables them for legacy
            // maintenance / dedup work on a local install.
            let dev_allow_edit = std::env::var("OPENLLM_DEV_ALLOW_AUDIT_EDIT")
                .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
            if !dev_allow_edit {
                if let Err(error) = evidence::set_audit_readonly(&db_path, true) {
                    eprintln!("[STARTUP] failed to enable append-only audit receipts: {error}");
                } else {
                    println!("[STARTUP] append-only audit receipts: ENABLED BY DEFAULT \
                              (set OPENLLM_DEV_ALLOW_AUDIT_EDIT=1 only for local maintenance)");
                }
            } else {
                eprintln!(
                    "[STARTUP][SECURITY] OPENLLM_DEV_ALLOW_AUDIT_EDIT=1 — append-only audit \
                     triggers are DISABLED. Do not use this build to generate evidence."
                );
            }

            // Fleet task commands are independently testable, so their RBAC
            // authorizer is injected rather than hard-wired into the module.
            fleet_tasks::set_authorizer(|conn, actor, action| {
                team_host::rbac::authorize_action_by_name(conn, actor, action)
                    .map_err(|e| e.to_string())
            });
            // Under governance the signed licence is authoritative: a renderer
            // cannot claim a different user's identity for fleet tasks.
            fleet_tasks::set_claim_resolver(|conn, _renderer_claim| {
                team_host::rbac::resolve_authoritative_claim(conn)
            });
            // Ownership override for complete/fail/cancel: read-only role
            // lookup through the governance module (no edits to RBAC itself).
            fleet_tasks::set_task_admin_check(|conn, actor| {
                matches!(
                    team_host::rbac::resolve_actor(conn, actor),
                    Ok(resolved)
                        if matches!(
                            resolved.role,
                            team_host::rbac::TeamRole::Owner
                                | team_host::rbac::TeamRole::Admin
                        )
                )
            });
            // Every task transition emits its signed receipt INSIDE the task's
            // own transaction. The outbox logger writes on the transaction
            // connection, so a commit cannot happen without the receipt; if it
            // fails, fleet_tasks propagates the error and the state rolls back.
            fleet_tasks::set_receipt_logger(evidence::emit_receipt_outbox);

            // ─── Product layer: intake and access-control hooks ───
            // The signed licence is authoritative for these commands too; a
            // renderer can never act as another user by claiming their email.
            use_case_intake::set_claim_resolver(|conn, _renderer_claim| {
                team_host::rbac::resolve_authoritative_claim(conn)
            });
            use_case_intake::set_authorizer(|conn, actor, action| {
                let permission = match action {
                    "intake:write" => team_host::rbac::Permission::PolicyWrite,
                    "intake:read" => team_host::rbac::Permission::AuditRead,
                    other => return Err(format!("Unknown intake permission: {other}")),
                };
                team_host::rbac::require_actor_permission(conn, actor, permission)
                    .map_err(|e| e.to_string())
            });
            use_case_intake::set_receipt_logger(
                |conn, event_type, actor, correlation_id, details| {
                    audit_logger::log_receipt(
                        conn,
                        event_type,
                        audit_logger::AuditSeverity::Info,
                        actor,
                        None,
                        None,
                        correlation_id,
                        Some("use_case_intake"),
                        Some("allow"),
                        details,
                    )
                    .map(|_| ())
                    .map_err(|error| error.to_string())
                },
            );

            access_reviews::set_claim_resolver(|conn, _renderer_claim| {
                team_host::rbac::resolve_authoritative_claim(conn)
            });
            access_reviews::set_authorizer(|conn, actor, action| {
                let permission = match action {
                    "access:write" => team_host::rbac::Permission::PolicyWrite,
                    "access:read" => team_host::rbac::Permission::AuditRead,
                    other => return Err(format!("Unknown access permission: {other}")),
                };
                team_host::rbac::require_actor_permission(conn, actor, permission)
                    .map_err(|e| e.to_string())
            });
            access_reviews::set_receipt_logger(
                |conn, event_type, actor, correlation_id, details| {
                    audit_logger::log_receipt(
                        conn,
                        event_type,
                        audit_logger::AuditSeverity::Info,
                        actor,
                        None,
                        None,
                        correlation_id,
                        Some("access_reviews"),
                        Some("allow"),
                        details,
                    )
                    .map(|_| ())
                    .map_err(|error| error.to_string())
                },
            );

            // Deployment bundles (policy:write) and discovery (audit:read).
            deploy_bundle::set_claim_resolver(|conn| {
                team_host::rbac::resolve_authoritative_claim(conn)
            });
            deploy_bundle::set_authorizer(|conn, actor, action| {
                if action != "bundle:write" {
                    return Err(format!("Unknown bundle permission: {action}"));
                }
                let _ = team_host::rbac::ensure_rbac_schema(conn);
                team_host::rbac::require_actor_permission(
                    conn,
                    actor,
                    team_host::rbac::Permission::PolicyWrite,
                )
                .map_err(|e| e.to_string())
            });
            deploy_bundle::set_receipt_logger(
                |conn, event_type, actor, correlation_id, details| {
                    audit_logger::log_receipt(
                        conn,
                        event_type,
                        audit_logger::AuditSeverity::Info,
                        actor,
                        None,
                        None,
                        correlation_id,
                        Some("deploy_bundle"),
                        Some("allow"),
                        details,
                    )
                    .map(|_| ())
                    .map_err(|error| error.to_string())
                },
            );

            discovery::set_claim_resolver(|conn| {
                team_host::rbac::resolve_authoritative_claim(conn)
            });
            discovery::set_authorizer(|conn, actor, action| {
                if action != "discovery:read" {
                    return Err(format!("Unknown discovery permission: {action}"));
                }
                let _ = team_host::rbac::ensure_rbac_schema(conn);
                team_host::rbac::require_actor_permission(
                    conn,
                    actor,
                    team_host::rbac::Permission::AuditRead,
                )
                .map_err(|e| e.to_string())
            });
            discovery::set_receipt_logger(|conn, event_type, actor, _correlation_id, details| {
                audit_logger::log_receipt(
                    conn,
                    event_type,
                    audit_logger::AuditSeverity::Info,
                    actor,
                    None,
                    None,
                    None,
                    Some("discovery"),
                    Some("allow"),
                    details,
                )
                .map(|_| ())
                .map_err(|error| error.to_string())
            });

            let model_root = app_data_dir.join("models");
            std::fs::create_dir_all(&model_root)
                .map_err(|e| AppError::RuntimeError(format!("Failed to create default model root: {}", e)))?;

            // Resolve the actual model root from user settings (may differ from default)
            let actual_model_root = crate::model_store::models_root_for_app(app.handle())
                .unwrap_or_else(|_| model_root.clone());

            let runtime_root = app.path()
                .resource_dir()
                .unwrap_or_else(|_| app_data_dir.clone())
                .join("llama");

            println!("[SETUP] Model root: {}", actual_model_root.to_string_lossy());
            println!("[SETUP] Runtime root: {}", runtime_root.to_string_lossy());

            // Clean up orphaned temp files from both default and custom model roots
            println!("[SETUP] step: cleanup_temp_files...");
            let _ = cleanup_temp_files(&model_root);
            let _ = cleanup_temp_files(&actual_model_root);
            println!("[SETUP] step: RuntimeManager::new...");

            // Create and register TeamClient as Arc<TeamClient> so RuntimeManager and
            // commands share one instance.
            let team_client = std::sync::Arc::new(crate::team_client::TeamClient::new());
            app.manage(team_client.clone());
            
            app.manage(local_runtime::RuntimeManager::new(
                actual_model_root,
                runtime_root,
                db_path.clone(),
                Some(team_client.clone()),
            ));
            
            println!("[SETUP] step: runtime manager registered");
            // Apply optimization settings from DB to runtime before any model loads.
            // This ensures users' context/batch/GPU preferences are respected on first model load,
            // not just on subsequent saves via the Settings page.
            {
                println!("[SETUP] step: optimization block start");
                let runtime = app.state::<local_runtime::RuntimeManager>();
                println!("[SETUP] step: opening settings db...");
                if let Ok(conn) = crate::db::open_native_connection(&db_path) {
                    println!("[SETUP] step: settings db opened");
                    // Read hardware info and apply user's optimization settings as spawn params
                    if let Ok(hw_info) = conn.query_row(
                        "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory FROM hardware_info ORDER BY scanned_at DESC LIMIT 1",
                        [],
                        |row| {
                            let backend_str: String = row.get(1)?;
                            let backend = match backend_str.as_str() {
                                "nvidia" => crate::models::GpuBackend::Nvidia,
                                "amd" => crate::models::GpuBackend::Amd,
                                "intel" => crate::models::GpuBackend::Intel,
                                "apple_metal" => crate::models::GpuBackend::AppleMetal,
                                _ => crate::models::GpuBackend::CpuOnly,
                            };
                            let is_shared_memory = row.get::<_, Option<bool>>(6).ok().flatten();
                            let usable_vram_gb = crate::hardware::estimate_usable_vram_gb_for_runtime(
                                &backend,
                                row.get(2)?,
                                is_shared_memory.unwrap_or(false),
                            );
                            Ok(crate::models::HardwareInfo {
                                gpu_name: row.get(0)?,
                                gpu_backend: backend,
                                vram_gb: row.get(2)?,
                                ram_gb: row.get(3)?,
                                cpu_cores: row.get(4)?,
                                os: Some(std::env::consts::OS.to_string()),
                                cpu_name: None,
                                cpu_vendor: None,
                                available_ram_gb: None,
                                usable_ram_gb: Some(crate::hardware::estimate_usable_ram_gb_for_runtime(
                                    row.get(3)?,
                                    None,
                                )),
                                usable_vram_gb: Some(usable_vram_gb),
                                disk_space_gb: row.get(5)?,
                                is_shared_memory,
                                selected_gpu_name: None,
                                available_gpus: None,
                            })
                        },
                    ) {
                        // Prefer user-saved Optimization Settings so Context Length
                        // and related toggles survive app restarts. Fall back to
                        // hardware auto-calc when no settings row exists yet.
                        let spawn_params = match crate::db::get_optimization_settings(&conn) {
                            Ok(settings) => {
                                crate::optimization::OptimizationCalculator::spawn_params_from_settings(
                                    &settings,
                                    Some(&hw_info),
                                )
                            }
                            Err(_) => {
                                crate::optimization::OptimizationCalculator::compute_spawn_params(
                                    &hw_info,
                                )
                            }
                        };
                        println!("[SETUP] Optimization: ctx={} gpu={} batch={} threads={} flash={} speculative={} cache={}",
                            spawn_params.num_ctx, spawn_params.num_gpu, spawn_params.num_batch,
                            spawn_params.num_thread,
                            spawn_params.use_flash_attention,
                            spawn_params.use_speculative_decoding,
                            spawn_params.use_prompt_caching);
                        tauri::async_runtime::block_on(runtime.set_spawn_params(spawn_params));
                    }
                }
            }

            let db_path_clone = db_path.clone();
            let db_path_for_team = db_path.clone();
            app.manage(db_path.clone());
            println!("[SETUP] step: db managed");

            // SSO commands require a managed SsoManager. It was previously
            // never registered, so every SSO invoke failed at runtime.
            app.manage(crate::sso::SsoManager::new(db_path.clone()));
            println!("[SETUP] step: sso manager managed");

            // Prove the database actually works before the first send can
            // fail: open, schema, and a real write — with timings the user
            // can paste when something is slow.
            println!("[SETUP] step: db vitals...");
            let vitals = crate::commands::collect_db_vitals(&db_path_clone);
            println!(
                "[SETUP] db vitals: ok={} open={}ms schema={}ms write={}ms total={}ms journal={} version={} sessions={} messages={} error={:?}",
                vitals.ok,
                vitals.open_ms,
                vitals.schema_ms,
                vitals.write_ms,
                vitals.total_ms,
                vitals.journal_mode,
                vitals.user_version,
                vitals.agent_sessions,
                vitals.agent_messages,
                vitals.error
            );

            // Determine whether this launch is air-gapped from environment or deployment config.
            let air_gapped = is_air_gapped_launch(&db_path_for_team);
            tracing::info!("Air-gapped launch: {air_gapped}");
            app.manage(air_gapped);
            // Create and register LicenseManager for B2B feature gating
            println!("[SETUP] step: LicenseManager::new...");
            let license_manager = crate::license_manager::LicenseManager::new(db_path_clone);
            println!("[SETUP] step: load_from_db...");
            let _ = license_manager.load_from_db();
            println!("[SETUP] step: license loaded");
            if let Ok(demo) = std::env::var(crate::license_manager::DEV_TIER_ENV) {
                println!("[DEMO] OPENLLM_DEV_TIER={demo} — all matching features unlocked for local preview");
            }
            app.manage(license_manager);

            println!("[SETUP] step: team host state...");
            // Create team host (stopped by default) and client
            let team_host = std::sync::RwLock::new(None::<crate::team_host::TeamHost>);
            app.manage(team_host);

            // Ensure team host tables exist
            println!("[SETUP] step: ensure_tables...");
            let _ = crate::team_host::ensure_tables(&db_path_for_team);
            println!("[SETUP] step: team tables ensured");

            // SSO enforcement is wired at startup: report a missing session
            // clearly, but never force interactive login for a local-only
            // ungoverned install. Governed commands keep failing closed until
            // a valid SSO session exists (enforced in rbac on every check).
            match crate::team_host::rbac::open_governance_db(&db_path_for_team) {
                Ok(governance_conn) => {
                    let enforced = crate::team_host::rbac::get_enforce_sso(&governance_conn);
                    if let Some(warning) =
                        crate::team_host::rbac::sso_startup_warning(&governance_conn)
                    {
                        eprintln!("[STARTUP][SSO] WARNING: {warning}");
                        tracing::warn!("[STARTUP][SSO] {warning}");
                    } else if enforced {
                        println!("[STARTUP][SSO] enforcement configured; a valid session is cached");
                    } else {
                        println!("[STARTUP][SSO] enforcement not configured (local-only use allowed)");
                    }
                }
                Err(error) => {
                    eprintln!("[STARTUP][SSO] WARNING: could not inspect governance DB: {error}");
                }
            }

            // Register ComplianceSuite for data residency tracking

            // Auto-restart team host if configured for daemon mode
            let db_path_host = db_path_for_team.clone();
            if let Ok(conn) = crate::db::open_native_connection(&db_path_host) {
                let json: Result<String, _> = conn.query_row(
                    "SELECT value FROM enterprise_config WHERE key = 'team_host_persist' ORDER BY applied_at DESC LIMIT 1",
                    [],
                    |row| row.get(0),
                );
                if let Ok(j) = json {
                    if let Ok(config) = serde_json::from_str::<crate::commands::TeamHostPersist>(&j) {
                        if config.auto_start {
                            println!("[Setup] Auto-starting team host on port {}", config.port);
                            let mut host = crate::team_host::TeamHost::new(db_path_host);
                            // Serve chat through the app's managed RuntimeManager
                            // (loads models on demand) instead of returning 501.
                            host.attach_app_handle(app.handle().clone());
                            // block_on is used elsewhere in this setup closure for async init work
                            let result = tauri::async_runtime::block_on(host.start(config.port));
                            match result {
                                Ok(_token) => {
                                    // The token is returned to the UI once; never log it.
                                    println!("[Setup] Team host auto-started on port {}", config.port);
                                    if let Ok(mut guard) = app.state::<std::sync::RwLock<Option<crate::team_host::TeamHost>>>().write() {
                                        *guard = Some(host);
                                    }
                                }
                                Err(e) => println!("[Setup] Team host auto-start failed: {e}"),
                            }
                        }
                    }
                }
            }

            println!("[SETUP] step: managers...");
            // Create and store download manager
            let download_manager = download_manager::DownloadManager::new();
            app.manage(download_manager);

            // Create terminal manager
            app.manage(terminal::TerminalManager::new());

            // Create process manager for background process monitoring
            app.manage(terminal::ProcessManager::new());

            // Create file watcher manager for instant workspace sync
            app.manage(file_watcher::FileWatcherManager::new());

            // Workspace root state used by backend scope guards.
            app.manage(crate::policy::WorkspaceState::new());

            // Create MCP manager for external tool integration
            // Servers are started lazily on the first tool call or tools/list request.
            let mcp_manager = mcp::McpManager::new(db_path_for_team.clone());
            app.manage(mcp_manager);
            println!("[SETUP] step: mcp ok");

            // Create LSP manager for code intelligence
            app.manage(lsp::LspManager::new());
            println!("[SETUP] step: lsp ok");

            // Setup system tray with the same icon as the titlebar.
            // HANG FIX (2026-08-22): TrayIconBuilder::build blocked indefinitely on
            // this machine (shell notification-area deadlock), stalling the whole
            // setup closure BEFORE invoke_handler registration — the webview loaded
            // but every command hung, producing a permanent white screen. The tray
            // is cosmetic: build it off-thread after setup and never let it fail
            // startup. Markers left in until root cause is confirmed upstream.
            println!("[SETUP] step: spawning tray thread...");
            {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    let tray_result = (|| -> Result<(), tauri::Error> {
                        let quit_item = MenuItem::with_id(&app_handle, "quit", "Quit OpenLLM Studio", true, None::<&str>)?;
                        let show_item = MenuItem::with_id(&app_handle, "show", "Show Window", true, None::<&str>)?;
                        let menu = Menu::with_items(&app_handle, &[&show_item, &quit_item])?;
                        let icon = match app_handle.default_window_icon() {
                            Some(i) => i.clone(),
                            None => {
                                eprintln!("[SETUP] no default window icon; tray skipped");
                                return Ok(());
                            }
                        };
                        let _tray = TrayIconBuilder::new()
                            .icon(icon)
                            .tooltip("OpenLLM Studio")
                            .menu(&menu)
                            .on_menu_event(|app, event| {
                                match event.id.as_ref() {
                                    "quit" => {
                                        app.exit(0);
                                    }
                                    "show" => {
                                        if let Some(window) = app.get_webview_window("main") {
                                            let _ = window.show();
                                            let _ = window.set_focus();
                                        }
                                    }
                                    _ => {}
                                }
                            })
                            .on_tray_icon_event(|tray, event| {
                                if let tauri::tray::TrayIconEvent::Click { .. } = event {
                                    let app = tray.app_handle();
                                    if let Some(window) = app.get_webview_window("main") {
                                        let _ = window.show();
                                        let _ = window.set_focus();
                                    }
                                }
                            })
                            .build(&app_handle)?;
                        println!("[SETUP] tray built");
                        Ok(())
                    })();
                    if let Err(e) = tray_result {
                        eprintln!("[SETUP] tray setup failed (non-fatal): {e}");
                    }
                });
            }
            println!("[SETUP] step: tray spawned, setup complete");

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            commands::get_db_path,
            commands::db_vitals,
            commands::set_openrouter_base_url,
            commands::set_clipboard_text,
            commands::check_ollama_health,
            commands::fetch_release_manifest,
            commands::list_models,
            commands::get_loaded_model,
            commands::get_conversations,
            commands::create_conversation,
            commands::update_conversation,
            commands::delete_conversation,
            commands::get_messages,
            commands::pull_model,
            commands::pull_model_with_retry,
            commands::send_chat_message,
            commands::stop_chat_generation,
            commands::runtime_bench,
            commands::runtime_version,
            commands::delete_model,
            commands::save_message,
            commands::save_message_with_id,
            commands::update_message,
            commands::delete_message,
            commands::detect_hardware,
            commands::detect_hardware_cached,
            commands::search_hf_models,
            commands::get_hf_model_files,
            commands::get_hf_model_details,
            commands::download_hf_model,
            commands::cancel_hf_download,
            commands::pause_hf_download,
            commands::validate_hf_token,
            commands::get_optimization_settings,
            commands::save_optimization_settings,
            commands::get_models_root_path,
            commands::set_models_root_path,
            commands::add_external_model_path,
            commands::remove_external_model_path,
            commands::get_external_model_paths,
            commands::test_ollama_registration,
            commands::ollama_chat,
            commands::get_model_recommendations,
            commands::get_recommended_binary,
            commands::get_binary_statuses,
            commands::download_binary,
            commands::is_binary_installed,
            coding_commands::open_folder_dialog,
            coding_commands::open_file_dialog,
            coding_commands::read_workspace_file,
            coding_commands::write_workspace_file,
            coding_commands::list_workspace_files,
            coding_commands::apply_diff,
            coding_commands::search_code,
            coding_commands::coding_agent_chat,
            coding_commands::run_linter,
            coding_commands::create_agent_session,
            coding_commands::list_agent_sessions,
            coding_commands::get_agent_messages,
            coding_commands::save_agent_message,
            coding_commands::clear_agent_messages,
            coding_commands::truncate_agent_messages,
            coding_commands::rename_agent_session,
            coding_commands::delete_agent_session,
            coding_commands::save_agent_session,
            coding_commands::list_saved_sessions,
            coding_commands::delete_saved_session,
            coding_commands::restore_agent_session,
            coding_commands::upsert_project,
            coding_commands::list_projects,
            coding_commands::delete_project,
            coding_commands::create_workspace_directory,
            coding_commands::delete_workspace_path,
            coding_commands::rename_workspace_path,
            coding_commands::duplicate_workspace_path,
            coding_commands::git_checkpoint,
            coding_commands::git_commit_workspace,
            coding_commands::run_git_command,
            commands::git_get_status,
            commands::git_create_branch,
            commands::git_commit_changes,
            commands::git_push_branch,
            commands::git_pull_branch,
            commands::git_create_pull_request,
            coding_commands::run_checkpoint_git_command,
            coding_commands::agent_log,
            terminal::terminal_create,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            terminal::terminal_run_command,
            terminal::terminal_start_process,
            terminal::terminal_kill_owned_processes,
            terminal::terminal_read_process_output,
            terminal::terminal_kill_process,
            terminal::terminal_list_processes,
            file_watcher::start_workspace_watch,
            file_watcher::stop_workspace_watch,
            search_commands::glob_search,
            search_commands::grep_search,
            search_commands::run_tests,
            semantic_search::get_embedding_models,
            semantic_search::index_workspace_command,
            semantic_search::semantic_search_command,
            coding_commands::tool_semantic_search,
            coding_commands::load_permissions,
            coding_commands::save_permission,
            policy::set_workspace_root,
            policy::clear_workspace_root,
            sandbox::sandbox_status,
            sandbox::sandbox_apply,
            sandbox::sandbox_clear,
            sandbox::sandbox_validate_path,
            app_logging::get_crash_log,
            app_logging::report_crash,
            commands::backup_database,
            commands::list_database_backups,
            commands::restore_database,
            commands::delete_database_backup,
            web_commands::web_fetch,
            web_commands::web_search,
            mcp::commands::mcp_list_servers,
            mcp::commands::mcp_start_all,
            mcp::commands::mcp_start_server,
            mcp::commands::mcp_stop_server,
            mcp::commands::mcp_test_connection,
            mcp::commands::mcp_list_tools,
            mcp::commands::mcp_call_tool,
            mcp::commands::mcp_authorize_tool_once,
            mcp::commands::mcp_get_config,
            mcp::commands::mcp_get_project_overrides,
            mcp::commands::mcp_import_from_claude_cursor,
            mcp::commands::mcp_encrypt_secret,
            mcp::commands::mcp_decrypt_secret,
            mcp::commands::mcp_save_config,
            telemetry::set_telemetry_opt_in,
            telemetry::get_telemetry_opt_in,
            telemetry::get_telemetry_summary,
            skills_commands::list_global_skills,
            skills_commands::add_global_skill_to_project,
            skills_commands::create_global_skill,
            skills_commands::read_global_skill,
            skills_commands::global_skills_dir,
            skills_commands::migrate_legacy_skills,
            skills_commands::import_skill_from_path,
            skills_commands::import_skills_from_path,
            lsp::commands::lsp_start_server,
            lsp::commands::lsp_stop_server,
            lsp::commands::lsp_go_to_definition,
            lsp::commands::lsp_find_references,
            lsp::commands::lsp_hover,
            lsp::commands::lsp_document_symbols,
            lsp::commands::lsp_workspace_symbols,
            lsp::commands::lsp_detect_language,
            document_parser::parse_document,
            // B2B license commands
            commands::activate_license,
            commands::deactivate_license,
            commands::get_license_info,
            commands::get_feature_flags,
            commands::get_whop_checkout_url,
            commands::handle_whop_webhook,
            commands::validate_license_periodic,
            // Team host commands
            commands::start_team_host,
            commands::stop_team_host,
            commands::get_team_host_status,
            commands::connect_team_host,
            commands::disconnect_team_host,
            commands::is_using_remote_host,
            // Admin / compliance commands
            commands::query_audit_events,
            commands::export_audit_events,
            commands::set_air_gap_mode,
            commands::check_url_allowed,
            commands::generate_access_control_report,
            commands::generate_soc2_evidence_package,
            commands::render_custom_compliance_report,
            commands::log_access_event,
            commands::get_data_residency_config,
            commands::set_data_residency_config,

            commands::list_agent_sessions_count,
            // Team member management
            commands::list_team_members,
            commands::invite_team_member,
            commands::revoke_seat,
            commands::update_member_role,
            // Prompt library
            commands::list_prompts,
            commands::create_prompt,
            commands::delete_prompt,
            commands::update_prompt,
            commands::get_prompt_versions,
            commands::rollback_prompt,
            // Model registry
            commands::list_published_models,
            commands::publish_model_to_registry,
            commands::unpublish_model,

            // Shared sessions
            commands::list_shared_sessions,
            commands::share_agent_session,
            commands::share_agent_session_full,
            commands::get_shared_session_context,
            commands::continue_shared_session,
            commands::update_shared_session_permission,
            commands::delete_shared_session,
            // Settings enforcement
            commands::push_team_enforcement,
            commands::update_team_enforcement_config,
            commands::get_team_enforcement,
            commands::get_team_enforcement_config,
            // Shared inference endpoints
            commands::list_shared_inference_endpoints,
            commands::save_shared_inference_endpoint,
            commands::delete_shared_inference_endpoint,
            // Usage tracking
            commands::get_usage_stats,
            commands::get_usage_by_member,
            commands::get_usage_by_model,
            commands::get_team_billing_stats,
            commands::get_usage_recent,
            usage_tracker::usage_attestation,
            usage_tracker::attest_usage,
            // User profile
            commands::get_user_profile,
            commands::set_user_profile,
            // Team host persistence
            commands::get_team_host_persist,
            commands::set_team_host_persist,
            // Proxy settings
            commands::get_proxy_settings,
            commands::set_proxy_settings,
            // ─── Cluster Mode (Team/Enterprise) ───
            cluster_commands::add_worker_by_ip,
            cluster_commands::discover_workers,
            cluster_commands::list_workers,
            cluster_commands::remove_worker,
            cluster_commands::regenerate_worker_token,
            cluster_commands::get_cluster_status,
            cluster_commands::get_cluster_metrics,
            cluster_commands::get_cluster_audit_log,
            cluster_commands::get_cluster_tls_state,
            cluster_commands::rotate_cluster_tls,
            cluster_commands::set_cluster_mode_enabled,
            // ─── SSO (Enterprise) ───
            sso::configure_sso,
            sso::get_sso_config,
            sso::is_sso_enabled,
            sso::begin_oidc_auth,
            sso::complete_oidc_auth,
            sso::process_saml_response,
            sso::get_sso_session,
            sso::has_valid_sso_session,
            sso::sso_sign_out,
            // ─── IT Administration (Enterprise) ───
            it_admin::apply_deployment_config_command,
            it_admin::load_deployment_config_command,
            it_admin::get_auto_update_config_command,
            it_admin::set_auto_update_config_command,
            it_admin::generate_it_usage_report_command,
            it_admin::get_proxy_config_command,
            it_admin::export_gpo_template_command,
            // ─── Settings Enforcement views + GDPR data portability ───
            commands::sync_team_enforcement,
            commands::get_enforced_restrictions,
            commands::check_feature_allowed,
            commands::export_user_data,
            commands::erase_user_data,
            // ─── Team seat lifecycle + compliance reports ───
            commands::list_team_seats,
            commands::invite_team_seat,
            commands::revoke_team_seat,
            commands::transfer_team_seat,
            commands::activate_team_seat,
            commands::get_seat_info,
            commands::generate_gdpr_report,
            commands::generate_hipaa_report,
            commands::generate_data_residency_report,
            // Agent personas
            commands::get_personas,
            commands::save_personas,
            secret_vault::get_app_secrets,
            secret_vault::get_app_secret_summaries,
            secret_vault::set_app_secret,
            secret_vault::delete_app_secret,
            // ─── PROVE: signed receipts, evidence, notary, egress ───
            evidence::generate_compliance_passport,
            evidence::verify_passport_json,
            evidence::verify_audit_chain,
            evidence::export_signed_receipts,
            evidence::passport_metadata_command,
            evidence::audit_readonly_enabled_command,
            evidence::generate_sbom,
            evidence::generate_compliance_passport_pdf,
            evidence::export_trace_evidence,
            evidence::export_sbom,
            evidence::export_passport_pdf,
            evidence::export_trace,
            notary::notary_hash_file,
            notary::notary_sign_file,
            notary::notary_verify_file,
            notary::notary_manifest_hash,
            egress::set_egress_policy_command,
            egress::get_egress_policy,
            egress::egress_snapshot,
            egress::check_egress_allowed,
            // ─── CONNECT/GOVERN: gateway + RBAC ───
            team_host::rbac::rbac_my_permissions,
            team_host::rbac::rbac_set_owner_email,
            team_host::rbac::rbac_enforce_sso,
            team_host::rbac::rbac_get_policy,
            team_host::rbac::check_sso_enforcement,
            team_host::rbac::gateway_create_client_key,
            team_host::rbac::gateway_list_client_keys,
            team_host::rbac::gateway_revoke_client_key,
            team_host::rbac::gateway_usage,
            // ─── OPERATE: fleet tasks ───
            fleet_tasks::fleet_create_task,
            fleet_tasks::fleet_list_tasks,
            fleet_tasks::fleet_claim_task,
            fleet_tasks::fleet_complete_task,
            fleet_tasks::fleet_fail_task,
            fleet_tasks::fleet_cancel_task,
            fleet_tasks::fleet_task_stats,
            // ─── PRODUCT LAYER: intake / discovery / bundles / access / evidence ───
            use_case_intake::intake_create,
            use_case_intake::intake_list,
            use_case_intake::intake_triage,
            use_case_intake::intake_decide,
            discovery::discovery_scan,
            deploy_bundle::deploy_bundle_generate,
            access_reviews::jit_request,
            access_reviews::jit_approve,
            access_reviews::jit_list,
            access_reviews::access_review_create,
            access_reviews::access_review_list,
            access_reviews::access_review_vote,
            access_reviews::access_review_auto_revoke,
            access_reviews::nhi_register,
            access_reviews::nhi_list,
            access_reviews::nhi_revoke,
            access_reviews::nhi_expire,
            evidence::evidence_schedule_export,
            evidence::evidence_retention_policy,
            evidence::evidence_retention_get,
            evidence::evidence_scheduled_list,
            evidence::evidence_due_list,
            evidence::evidence_run_due,
            // ─── CLOUD CONNECT: provider adapters + signed model registry ───
            providers::provider_list,
            providers::provider_health,
            providers::provider_register_openai_compatible,
            providers::provider_register_aws,
            providers::provider_remove,
            providers::provider_chat,
            cloud_registry::cloud_registry_push,
            cloud_registry::cloud_registry_pull,
            cloud_registry::cloud_registry_list,
            cloud_registry::cloud_registry_verify,
            // ─── GOVERN: data classification routing ───
            classification::classify_text,
            classification::get_routing_policy,
            classification::set_routing_policy,
            // ─── PROVE hardening: trust anchor, notary gate, evidence packs ───
            notary::notary_verify_before_load,
            evidence::audit_set_readonly,
            evidence::verify_passport_pdf_command,
            it_admin::verify_evidence_package_command,
            it_admin::get_siem_webhook_url_command,
            it_admin::set_siem_webhook_url_command,
            it_admin::send_evidence_to_siem,
            it_admin::evidence_template_save,
            it_admin::evidence_template_list,
            it_admin::evidence_template_render,
            it_admin::evidence_template_select,
            it_admin::evidence_template_selected,
            team_host::scim_set_enabled,
            team_host::scim_status,
            // ─── OPERATE: GPU pool + vertical starter kits ───
            gpu_pool::gpu_pool_register_node,
            gpu_pool::gpu_pool_heartbeat,
            gpu_pool::gpu_pool_list_nodes,
            gpu_pool::gpu_pool_verify_model_sync,
            gpu_pool::gpu_pool_schedule_job,
            gpu_pool::gpu_pool_record_usage,
            gpu_pool::gpu_pool_stats,
            starter_kits::starter_kit_list,
            starter_kits::starter_kit_apply,
            // ─── AI metrics (latency, cache, error, cost) ───
            ai_metrics::ai_metrics_record,
            ai_metrics::ai_metrics_record_gateway_request,
            ai_metrics::ai_metrics_snapshot,
            starter_kits::starter_kit_details,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod database_ownership_tests {
    use super::*;
    use tempfile::tempdir;

    fn seed_legacy_database(path: &std::path::Path) {
        let conn = crate::db::initialize_database(path).expect("legacy schema");
        conn.execute(
            "UPDATE optimization_settings
             SET num_ctx = 1234, model_download_path = '/legacy/models' WHERE id = 1",
            [],
        )
        .expect("legacy settings");
        conn.execute(
            "INSERT INTO conversations (id, model_name, title, created_at, updated_at)
             VALUES ('legacy-conversation', 'legacy-model', 'Legacy chat', '1', '1')",
            [],
        )
        .expect("legacy conversation");
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('legacy-message', 'legacy-conversation', 'user', 'hello', '1')",
            [],
        )
        .expect("legacy message");
        conn.execute(
            "INSERT INTO external_model_paths (path, label) VALUES ('/legacy/gguf', 'Legacy models')",
            [],
        )
        .expect("legacy model path");
        conn.execute(
            "INSERT INTO projects (workspace_root, name, last_opened_at)
             VALUES ('/legacy/project', 'Legacy project', '1')",
            [],
        )
        .expect("legacy project");
        conn.execute(
            "INSERT INTO licenses (key_hash, license_type, created_at, validated_at)
             VALUES ('legacy-license', 'lifetime', 1, 1)",
            [],
        )
        .expect("legacy license");
        conn.execute(
            "INSERT INTO licenses_v2
                (key_hash, tier, email, activated_at)
             VALUES ('legacy-license-v2', 'team', 'legacy@example.com', 1)",
            [],
        )
        .expect("legacy v2 license");
        conn.execute(
            "INSERT INTO usage_counts (feature, period_start, count)
             VALUES ('agent', 1, 7)",
            [],
        )
        .expect("legacy usage count");
        conn.execute(
            "INSERT INTO usage_metrics
                (user_id, event_type, total_tokens, created_at)
             VALUES ('legacy-user', 'chat', 9, '1')",
            [],
        )
        .expect("legacy usage metric");
        conn.execute(
            "INSERT INTO user_profile (name, email, created_at, updated_at)
             VALUES ('Legacy User', 'legacy@example.com', '1', '1')",
            [],
        )
        .expect("legacy profile");
        conn.execute(
            "INSERT INTO agent_sessions
                (id, title, model_name, workspace_root, created_at, updated_at)
             VALUES ('legacy-session', 'Legacy session', 'legacy-model', '/legacy/project', '1', '1')",
            [],
        )
        .expect("legacy session");
        conn.execute(
            "INSERT INTO agent_messages
                (id, session_id, role, content, created_at)
             VALUES ('legacy-agent-message', 'legacy-session', 'assistant', 'done', '1')",
            [],
        )
        .expect("legacy agent message");
        conn.execute(
            "INSERT INTO shared_models (id, name, path, published_at)
             VALUES ('legacy-shared-model', 'Legacy shared', '/legacy/model.gguf', '1')",
            [],
        )
        .expect("legacy shared model");
        conn.execute(
            "INSERT INTO shared_sessions
                (id, session_id, owner_id, title, permission, shared_at)
             VALUES ('legacy-shared-session', 'legacy-session', 'legacy-user', 'Legacy share', 'view', '1')",
            [],
        )
        .expect("legacy shared session");
        conn.execute(
            "INSERT INTO prompt_library
                (name, content, created_at, updated_at)
             VALUES ('Legacy prompt', 'Be useful', '1', '1')",
            [],
        )
        .expect("legacy prompt");
        conn.execute(
            "INSERT INTO team_members
                (id, email, name, joined_at)
             VALUES ('legacy-member', 'member@example.com', 'Legacy member', '1')",
            [],
        )
        .expect("legacy member");
        conn.execute(
            "INSERT INTO enterprise_config (key, value, applied_at)
             VALUES ('legacy-setting', 'enabled', 1)",
            [],
        )
        .expect("legacy team setting");
        conn.execute(
            "INSERT INTO audit_events (event_type, details) VALUES ('legacy', 'event')",
            [],
        )
        .expect("legacy audit event");
        drop(conn);
    }

    #[cfg(unix)]
    #[test]
    fn canonical_database_openers_reject_symlinks() {
        use std::os::unix::fs::symlink;

        let directory = tempdir().expect("temporary directory");
        let target = directory.path().join("outside.db");
        let canonical = directory.path().join(crate::db::DATABASE_FILE_NAME);
        std::fs::File::create(&target).expect("target database");
        symlink(&target, &canonical).expect("database symlink");

        assert!(crate::db::validate_regular_database_path(&canonical).is_err());
        assert!(crate::db::open_native_connection(&canonical).is_err());
        assert!(crate::db::initialize_database(&canonical).is_err());
        assert!(crate::db::open_canonical_connection(&canonical, &canonical).is_err());
    }

    #[test]
    fn legacy_adoption_merges_durable_data_without_replacing_native_rows() {
        let directory = tempdir().expect("temporary directory");
        let legacy_path = directory.path().join("legacy.db");
        let canonical_path = directory.path().join(crate::db::DATABASE_FILE_NAME);
        seed_legacy_database(&legacy_path);

        let canonical = crate::db::initialize_database(&canonical_path).expect("canonical schema");
        canonical
            .execute(
                "INSERT INTO conversations
                    (id, model_name, title, created_at, updated_at)
                 VALUES ('native-conversation', 'native-model', 'Native chat', '1', '1')",
                [],
            )
            .expect("native conversation");
        drop(canonical);

        assert!(adopt_legacy_database(&legacy_path, &canonical_path).expect("adoption"));

        let conn = crate::db::open_native_connection(&canonical_path).expect("merged database");
        for table in [
            "external_model_paths",
            "projects",
            "licenses",
            "licenses_v2",
            "usage_counts",
            "usage_metrics",
            "user_profile",
            "agent_sessions",
            "agent_messages",
            "shared_models",
            "shared_sessions",
            "prompt_library",
            "team_members",
            "enterprise_config",
            "audit_events",
        ] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .expect("durable table query");
            assert!(count > 0, "legacy data missing from {table}");
        }
        let conversation_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
            .expect("conversation count");
        assert_eq!(conversation_count, 2);
        let (num_ctx, model_path): (i64, String) = conn
            .query_row(
                "SELECT num_ctx, model_download_path FROM optimization_settings WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("legacy settings");
        assert_eq!((num_ctx, model_path), (1234, "/legacy/models".to_string()));
        assert!(
            legacy_path.exists(),
            "source remains recoverable after adoption"
        );
        assert!(legacy_adoption_marker(&canonical_path).exists());
    }

    #[test]
    fn failed_legacy_merge_leaves_native_database_and_sidecars_untouched() {
        let directory = tempdir().expect("temporary directory");
        let legacy_path = directory.path().join("legacy.db");
        let canonical_path = directory.path().join(crate::db::DATABASE_FILE_NAME);
        seed_legacy_database(&legacy_path);

        let canonical = crate::db::initialize_database(&canonical_path).expect("canonical schema");
        canonical
            .execute(
                "INSERT INTO conversations
                    (id, model_name, title, created_at, updated_at)
                 VALUES ('native-conversation', 'native-model', 'Native chat', '1', '1')",
                [],
            )
            .expect("native conversation");
        // A legacy row that violates the canonical singleton CHECK fails in
        // the merge transaction after the candidate has been built.
        let legacy = crate::db::open_native_connection(&legacy_path).expect("legacy database");
        legacy
            .execute("DROP TABLE optimization_settings", [])
            .expect("drop legacy settings");
        legacy
            .execute(
                "CREATE TABLE optimization_settings (id INTEGER PRIMARY KEY, num_ctx INTEGER)",
                [],
            )
            .expect("malformed legacy settings table");
        legacy
            .execute(
                "INSERT INTO optimization_settings (id, num_ctx) VALUES (2, 999)",
                [],
            )
            .expect("invalid legacy singleton");
        drop(legacy);

        let wal_path = canonical_path.with_file_name(format!(
            "{}-wal",
            canonical_path.file_name().unwrap().to_string_lossy()
        ));
        let shm_path = canonical_path.with_file_name(format!(
            "{}-shm",
            canonical_path.file_name().unwrap().to_string_lossy()
        ));
        assert!(sqlite_database_is_readable(&canonical_path));
        let wal_bytes = std::fs::read(&wal_path).expect("native wal");
        let shm_bytes = std::fs::read(&shm_path).expect("native shm");
        let canonical_bytes = std::fs::read(&canonical_path).expect("canonical bytes");

        let error = adopt_legacy_database(&legacy_path, &canonical_path)
            .expect_err("malformed legacy merge should fail");
        assert!(error.contains("merge") || error.contains("constraint"));
        assert_eq!(
            std::fs::read(&canonical_path).expect("restored bytes"),
            canonical_bytes
        );
        assert_eq!(std::fs::read(&wal_path).expect("restored wal"), wal_bytes);
        assert_eq!(std::fs::read(&shm_path).expect("restored shm"), shm_bytes);
        assert!(!legacy_adoption_marker(&canonical_path).exists());
        let conn = crate::db::open_native_connection(&canonical_path)
            .expect("native database remains usable");
        let native_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM conversations WHERE id = 'native-conversation'",
                [],
                |row| row.get(0),
            )
            .expect("native conversation query");
        assert_eq!(native_count, 1);
        drop(conn);
        drop(canonical);
    }

    /// A legacy install that already used the PROVE schema has its own
    /// 1..M chain_index sequence. Adoption used to copy those values verbatim
    /// and collide with the candidate's 1..N sequence under migration 040's
    /// UNIQUE index, failing startup. The imported rows must be neutralised.
    #[test]
    fn legacy_prove_audit_chain_index_overlap_merges_cleanly() {
        let directory = tempdir().expect("temporary directory");
        let legacy_path = directory.path().join("legacy-prove.db");
        let canonical_path = directory.path().join(crate::db::DATABASE_FILE_NAME);

        {
            let conn = crate::db::initialize_database(&legacy_path).expect("legacy schema");
            feature_migrations::apply_feature_migrations(&conn).expect("legacy feature migrations");
            for details in ["legacy-1", "legacy-2", "legacy-3"] {
                crate::audit_logger::log_receipt(
                    &conn,
                    "legacy_receipt",
                    crate::audit_logger::AuditSeverity::Info,
                    Some("legacy-actor"),
                    None,
                    None,
                    None,
                    None,
                    None,
                    details,
                )
                .expect("legacy receipt");
            }
            // An older PROVE row can still carry a NULL integrity hash.
            conn.execute(
                "UPDATE audit_events SET integrity_hash = NULL
                  WHERE id = (SELECT MIN(id) FROM audit_events)",
                [],
            )
            .expect("null legacy hash");
        }

        {
            let conn = crate::db::initialize_database(&canonical_path).expect("canonical schema");
            feature_migrations::apply_feature_migrations(&conn).expect("canonical feature migrations");
            for details in ["native-1", "native-2"] {
                crate::audit_logger::log_receipt(
                    &conn,
                    "native_receipt",
                    crate::audit_logger::AuditSeverity::Info,
                    Some("native-actor"),
                    None,
                    None,
                    None,
                    None,
                    None,
                    details,
                )
                .expect("native receipt");
            }
        }

        assert!(
            adopt_legacy_database(&legacy_path, &canonical_path).expect("legacy adoption"),
            "overlapping chain indexes must not abort adoption"
        );

        let conn = crate::db::open_native_connection(&canonical_path).expect("merged database");
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM audit_events", [], |row| row.get(0))
            .expect("merged audit count");
        assert_eq!(total, 5);

        let legacy_null_index: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM audit_events
                  WHERE event_type = 'legacy_receipt' AND chain_index IS NULL",
                [],
                |row| row.get(0),
            )
            .expect("legacy chain index normalisation");
        assert_eq!(legacy_null_index, 3);

        let normalised_hash: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM audit_events
                  WHERE event_type = 'legacy_receipt' AND integrity_hash = ?1",
                [crate::audit_logger::GENESIS_HASH],
                |row| row.get(0),
            )
            .expect("legacy integrity hash normalisation");
        assert_eq!(normalised_hash, 1);

        let verification = crate::audit_logger::verify_chain(&conn).expect("verify merged chain");
        assert!(verification.valid, "{verification:?}");
    }
}
