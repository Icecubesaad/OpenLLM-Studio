//! Regression tests for the data-integrity blockers found in the production
//! audit: fresh databases must ship the full audit receipt schema, and the
//! previously-dead migrations 040-043 must actually run.
//!
//! The feature module is compiled into this test crate directly via `#[path]`
//! so the test does not depend on the `lib.rs` wiring that the startup
//! coordinator adds separately.

use openllm_studio_lib::audit_logger::{self, AuditSeverity};
use openllm_studio_lib::db;
use rusqlite::Connection;

// Minimal shim so `crate::error::AppError` inside feature_migrations.rs resolves
// when that file is included into this integration-test crate.
mod error {
    pub use openllm_studio_lib::error::AppError;
}
#[path = "../src/feature_migrations.rs"]
mod feature_migrations;

const CANONICAL_AUDIT_COLUMNS: &[&str] = &[
    "id",
    "event_type",
    "severity",
    "user_id",
    "session_id",
    "conversation_id",
    "details",
    "ip_address",
    "timestamp",
    "integrity_hash",
    "prev_hash",
    "receipt_sig",
    "chain_index",
    "correlation_id",
    "actor_id",
    "tool_name",
    "decision",
    // Legacy compatibility column retained by the canonical DDL.
    "immutable",
];

fn column_names(conn: &Connection, table: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .expect("prepare PRAGMA table_info");
    stmt.query_map([], |row| row.get::<_, String>(1))
        .expect("query columns")
        .map(|row| row.expect("column name"))
        .collect()
}

#[test]
fn fresh_db_feature_migrations_support_signed_receipt_chain() {
    let file = tempfile::NamedTempFile::new().expect("temp db");
    let conn = db::initialize_database(file.path()).expect("initialize fresh database");

    // A fresh DB already has the full schema from `ensure_complete_schema`;
    // applying the feature migrations must remain a no-op-safe idempotent pass.
    feature_migrations::apply_feature_migrations(&conn).expect("apply feature migrations");
    feature_migrations::apply_feature_migrations(&conn).expect("feature migrations idempotent");

    let status = feature_migrations::feature_schema_status(&conn).expect("schema status");
    for (name, present) in &status {
        assert!(
            *present,
            "feature schema element missing after migration: {name}"
        );
    }

    let cols = column_names(&conn, "audit_events");
    for expected in CANONICAL_AUDIT_COLUMNS {
        assert!(
            cols.iter().any(|column| column == expected),
            "missing audit column {expected} on fresh database"
        );
    }

    let before: i64 = conn
        .query_row("SELECT COUNT(*) FROM audit_events", [], |row| row.get(0))
        .expect("count audit rows");
    assert_eq!(before, 0);

    let event = audit_logger::log_receipt(
        &conn,
        "tool_call",
        AuditSeverity::Critical,
        Some("actor-1"),
        Some("session-1"),
        Some("conv-1"),
        Some("corr-1"),
        Some("shell"),
        Some("allow"),
        "{\"cmd\":\"ls\"}",
    )
    .expect("log signed receipt");

    assert!(event.id > 0);
    assert!(event.integrity_hash.is_some());
    assert!(event.receipt_sig.is_some());
    assert_eq!(event.severity, AuditSeverity::Critical);

    let after: i64 = conn
        .query_row("SELECT COUNT(*) FROM audit_events", [], |row| row.get(0))
        .expect("count audit rows");
    assert_eq!(
        after, 1,
        "audit write must not be silently swallowed on a fresh database"
    );

    let verification = audit_logger::verify_chain(&conn).expect("verify chain");
    assert!(verification.valid, "chain invalid: {verification:?}");
    assert!(
        verification.signature_valid,
        "signature invalid: {verification:?}"
    );
    assert_eq!(verification.checked, 1);
}

#[test]
fn legacy_ten_column_audit_table_upgrade_preserves_rows() {
    let conn = Connection::open_in_memory().expect("in-memory db");

    // Simulate a legacy database whose audit_events has the original ten
    // columns and no receipt fields.
    conn.execute_batch(
        "CREATE TABLE audit_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            severity TEXT NOT NULL DEFAULT 'info',
            user_id TEXT,
            session_id TEXT,
            conversation_id TEXT,
            details TEXT NOT NULL,
            ip_address TEXT,
            timestamp TEXT NOT NULL,
            integrity_hash TEXT
        );
        INSERT INTO audit_events
            (event_type, severity, user_id, session_id, conversation_id,
             details, ip_address, timestamp, integrity_hash)
        VALUES
            ('legacy', 'warning', 'user-1', 'session-1', 'conv-1',
             'legacy details', '10.0.0.1', '2024-01-01T00:00:00Z', 'legacyhash');",
    )
    .expect("seed legacy audit table");

    assert_eq!(column_names(&conn, "audit_events").len(), 10);

    // Migration 040 is only CREATE TABLE IF NOT EXISTS, so it is the Rust
    // PRAGMA-based upgrade that actually adds the missing receipt columns to
    // this pre-existing table.
    feature_migrations::apply_feature_migrations(&conn).expect("apply feature migrations");
    feature_migrations::upgrade_audit_table_to_full(&conn).expect("idempotent re-upgrade");

    let cols = column_names(&conn, "audit_events");
    for expected in CANONICAL_AUDIT_COLUMNS {
        assert!(
            cols.iter().any(|column| column == expected),
            "missing audit column {expected} after legacy upgrade"
        );
    }

    let (details, severity, integrity): (String, String, String) = conn
        .query_row(
            "SELECT details, severity, integrity_hash FROM audit_events WHERE event_type = 'legacy'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("read preserved legacy row");
    assert_eq!(details, "legacy details");
    assert_eq!(severity, "warning");
    assert_eq!(integrity, "legacyhash");

    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM audit_events", [], |row| row.get(0))
        .expect("count audit rows");
    assert_eq!(count, 1, "upgrade must preserve, not duplicate, legacy rows");

    // The upgraded table must now accept a real signed receipt alongside the
    // preserved legacy row.
    let event = audit_logger::log_receipt(
        &conn,
        "tool_call",
        AuditSeverity::Info,
        Some("actor-2"),
        None,
        None,
        None,
        None,
        Some("allow"),
        "after upgrade",
    )
    .expect("log receipt after legacy upgrade");
    assert!(event.integrity_hash.is_some());

    let stored = audit_logger::query_audit_events(&conn, None).expect("query events");
    assert_eq!(stored.len(), 2);
}

/// All three schema paths (db.rs, migration 040, audit_logger::ensure_table)
/// must converge on the same columns and constraints so direct-open callers
/// such as evidence.rs / it_admin.rs cannot end up with a divergent ledger.
#[test]
fn direct_open_paths_share_canonical_audit_schema() {
    let migration_only = Connection::open_in_memory().expect("migration-only db");
    migration_only
        .execute_batch(include_str!("../migrations/040_audit_receipts.sql"))
        .expect("apply 040");
    let cols = column_names(&migration_only, "audit_events");
    assert!(
        cols.iter().any(|c| c == "immutable"),
        "migration 040 must create the immutable column"
    );
    audit_logger::ensure_table(&migration_only).expect("ensure_table on 040 schema");
    let indexes: i64 = migration_only
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
              WHERE type = 'index' AND name = 'uq_audit_chain_index'",
            [],
            |row| row.get(0),
        )
        .expect("unique chain index");
    assert_eq!(indexes, 1);

    let legacy = Connection::open_in_memory().expect("legacy db");
    legacy
        .execute_batch(
            "CREATE TABLE audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                severity TEXT NOT NULL DEFAULT 'info',
                user_id TEXT,
                session_id TEXT,
                conversation_id TEXT,
                details TEXT NOT NULL,
                ip_address TEXT,
                timestamp TEXT NOT NULL,
                integrity_hash TEXT
             );",
        )
        .expect("legacy ten-column table");
    audit_logger::ensure_table(&legacy).expect("upgrade legacy table");
    let cols = column_names(&legacy, "audit_events");
    for expected in CANONICAL_AUDIT_COLUMNS {
        assert!(
            cols.iter().any(|column| column == expected),
            "direct-open path missing audit column {expected}"
        );
    }
    let indexes: i64 = legacy
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
              WHERE type = 'index' AND name = 'uq_audit_chain_index'",
            [],
            |row| row.get(0),
        )
        .expect("unique chain index");
    assert_eq!(indexes, 1);
}

/// A NULL-hash legacy row precedes the first real receipt: both sides must
/// resolve to GENESIS_HASH for the chain to verify.
#[test]
fn null_hash_legacy_row_precedes_first_receipt() {
    let file = tempfile::NamedTempFile::new().expect("temp db");
    let conn = db::initialize_database(file.path()).expect("initialize database");
    feature_migrations::apply_feature_migrations(&conn).expect("feature migrations");
    conn.execute(
        "INSERT INTO audit_events (event_type, severity, details, timestamp)
         VALUES ('legacy', 'info', 'old data', '2024-01-01T00:00:00Z')",
        [],
    )
    .expect("seed NULL-hash legacy row");

    let receipt = audit_logger::log_receipt(
        &conn,
        "tool_call",
        AuditSeverity::Info,
        Some("actor"),
        None,
        None,
        Some("corr"),
        None,
        None,
        "new data",
    )
    .expect("log receipt after legacy row");
    assert_eq!(
        receipt.prev_hash.as_deref(),
        Some(audit_logger::GENESIS_HASH)
    );
    let verification = audit_logger::verify_chain(&conn).expect("verify chain");
    assert!(verification.valid, "{verification:?}");
}
