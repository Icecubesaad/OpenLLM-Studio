//! Idempotent application of the "feature" migrations (040-043) that previously
//! shipped as dead SQL files and were never executed by the runtime.
//!
//! # Coordinator wiring (IMPORTANT)
//!
//! The startup coordinator in `lib.rs` must call
//! [`apply_feature_migrations`] **before** `merge_legacy_database` /
//! `adopt_legacy_database`. The legacy merge intersects the column sets of the
//! native and legacy `audit_events` tables; if the native table were still the
//! old six-column shape, the receipt columns (`severity`, `session_id`,
//! `conversation_id`, `ip_address`, `integrity_hash`, ...) would be dropped
//! from the merged rows and every audit write would be silently swallowed.
//!
//! A typical wiring looks like:
//!
//! ```ignore
//! pub mod feature_migrations;
//! // ...
//! let conn = db::initialize_database(&canonical_path)?;
//! feature_migrations::apply_feature_migrations(&conn)?; // BEFORE legacy adoption
//! // adopt_legacy_database(&mut conn, ...)?;
//! ```
//!
//! `db::ensure_complete_schema` now creates the full 17-column audit schema on
//! fresh databases as well, so both fresh and legacy installations end up with
//! the same canonical shape.

use crate::error::AppError;
use rusqlite::Connection;

const AUDIT_RECEIPTS_SQL: &str = include_str!("../migrations/040_audit_receipts.sql");
const GATEWAY_RBAC_SQL: &str = include_str!("../migrations/041_gateway_rbac.sql");
const FLEET_TASKS_SQL: &str = include_str!("../migrations/042_fleet_tasks.sql");
const SECURITY_HARDENING_SQL: &str = include_str!("../migrations/043_security_hardening.sql");

/// Canonical `audit_events` columns (beyond `id`) and the SQL used to add them
/// to a legacy/partial table. Definitions use constant defaults because SQLite
/// rejects `ALTER TABLE ... ADD COLUMN ... DEFAULT (<expression>)`.
const AUDIT_COLUMN_ADDITIONS: [(&str, &str); 17] = [
    ("event_type", "TEXT NOT NULL DEFAULT ''"),
    ("severity", "TEXT NOT NULL DEFAULT 'info'"),
    ("user_id", "TEXT"),
    ("session_id", "TEXT"),
    ("conversation_id", "TEXT"),
    ("details", "TEXT NOT NULL DEFAULT ''"),
    ("ip_address", "TEXT"),
    ("timestamp", "TEXT NOT NULL DEFAULT ''"),
    ("integrity_hash", "TEXT"),
    ("prev_hash", "TEXT"),
    ("receipt_sig", "TEXT"),
    ("chain_index", "INTEGER"),
    ("correlation_id", "TEXT"),
    ("actor_id", "TEXT"),
    ("tool_name", "TEXT"),
    ("decision", "TEXT"),
    // Retained for legacy readers that still expect this column.
    ("immutable", "INTEGER NOT NULL DEFAULT 1"),
];

/// Return the names of the columns currently present on `audit_events`, or an
/// empty vector when the table does not exist yet.
fn audit_columns(conn: &Connection) -> Result<Vec<String>, AppError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(
             SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'
         )",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(Vec::new());
    }

    let mut stmt = conn.prepare("PRAGMA table_info(audit_events)")?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(columns)
}

/// Upgrade any existing `audit_events` table to the full PROVE receipt schema.
///
/// Idempotent: columns that already exist are left untouched (including their
/// original type), missing columns are added with safe constant defaults, and
/// all canonical indexes are (re)created with `IF NOT EXISTS`. A table that has
/// not been created at all is a no-op; migration 040 will create it.
pub fn upgrade_audit_table_to_full(conn: &Connection) -> Result<(), AppError> {
    // Do nothing when the table is absent; migration 040 creates the full
    // schema in that case. This keeps the helper safe to call unconditionally.
    if audit_columns(conn)?.is_empty() {
        return Ok(());
    }

    let present = audit_columns(conn)?;
    for (name, definition) in AUDIT_COLUMN_ADDITIONS {
        if !present.iter().any(|column| column == name) {
            conn.execute(
                &format!("ALTER TABLE audit_events ADD COLUMN {name} {definition}"),
                [],
            )
            .map_err(|e| {
                AppError::DatabaseError(format!("Failed to add audit_events.{name}: {e}"))
            })?;
        }
    }

    // Indexes must be created only after the columns exist. The dedup + UNIQUE
    // chain index mirrors migration 040 and audit_logger::ensure_table so all
    // three schema paths converge on the same constraints.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
         CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_events(severity);
         CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id);
         CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
         CREATE INDEX IF NOT EXISTS idx_audit_conversation ON audit_events(conversation_id);
         CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_events(timestamp);
         CREATE INDEX IF NOT EXISTS idx_audit_chain_index ON audit_events(chain_index);
         CREATE INDEX IF NOT EXISTS idx_audit_correlation ON audit_events(correlation_id);",
    )
    .map_err(|e| AppError::DatabaseError(format!("Failed to create audit indexes: {e}")))?;

    conn.execute_batch(
        "UPDATE audit_events
            SET chain_index = NULL
          WHERE chain_index IS NOT NULL
            AND id NOT IN (
                SELECT MIN(id) FROM audit_events
                 WHERE chain_index IS NOT NULL GROUP BY chain_index
            );
         CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_chain_index
             ON audit_events(chain_index) WHERE chain_index IS NOT NULL;",
    )
    .map_err(|e| AppError::DatabaseError(format!("Failed to enforce unique audit chain index: {e}")))?;

    Ok(())
}

/// Apply migrations 040-043 to `conn`. Safe to call on fresh, partially
/// upgraded, and already-migrated databases, and safe to call repeatedly.
///
/// The legacy audit table is upgraded *first* so the receipt-column indexes in
/// migration 040 can be created even when the table pre-dates those columns.
pub fn apply_feature_migrations(conn: &Connection) -> Result<(), AppError> {
    upgrade_audit_table_to_full(conn)?;

    conn.execute_batch(AUDIT_RECEIPTS_SQL)
        .map_err(|e| AppError::DatabaseError(format!("audit receipts migration failed: {e}")))?;
    conn.execute_batch(GATEWAY_RBAC_SQL)
        .map_err(|e| AppError::DatabaseError(format!("gateway RBAC migration failed: {e}")))?;
    conn.execute_batch(FLEET_TASKS_SQL)
        .map_err(|e| AppError::DatabaseError(format!("fleet tasks migration failed: {e}")))?;
    conn.execute_batch(SECURITY_HARDENING_SQL)
        .map_err(|e| AppError::DatabaseError(format!("security hardening migration failed: {e}")))?;

    Ok(())
}

/// Report the presence of each feature table and each canonical audit column.
///
/// Returned as `(name, present)` pairs so callers can render diagnostics or
/// assert on the exact shape of a freshly booted database.
pub fn feature_schema_status(conn: &Connection) -> Result<Vec<(String, bool)>, AppError> {
    let mut status = Vec::new();

    for table in [
        "audit_events",
        "gateway_client_keys",
        "team_identity",
        "fleet_tasks",
        "sso_config",
    ] {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1
             )",
            [table],
            |row| row.get(0),
        )?;
        status.push((table.to_string(), exists));
    }

    let present = audit_columns(conn)?;
    for (column, _) in AUDIT_COLUMN_ADDITIONS {
        status.push((
            format!("audit_events.{column}"),
            present.iter().any(|name| name == column),
        ));
    }

    Ok(status)
}
