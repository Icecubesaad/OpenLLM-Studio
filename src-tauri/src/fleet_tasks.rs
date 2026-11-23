//! Fleet background task queue.
//!
//! Plain SQLite queue logic (no Tauri state) so it can be unit tested in
//! isolation. The `#[tauri::command]` wrappers at the bottom open the managed
//! canonical database path and delegate to the pure functions.
//!
//! Actor strings are required and validated here. Governance, ownership
//! overrides and audit receipts are installed by the app startup coordinator
//! through the hooks below; pure queue tests remain hermetic and use the
//! permissive-by-default authorizer, a deny-by-default admin check and a
//! no-op receipt logger.

use chrono::{Duration as ChronoDuration, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;
use uuid::Uuid;

/// Authorizer signature: `(connection, claimed actor, permission name)`.
pub type FleetAuthorizer = fn(&Connection, &str, &str) -> Result<(), String>;

/// Transaction-scoped receipt logger signature:
/// `(connection, event_type, actor, correlation_id, details)`.
///
/// Wired to `evidence::emit_receipt_outbox` at startup so the receipt is written
/// on the caller's open transaction: the task state and its signed receipt
/// commit together, or neither does. Kept as a hook so this module stays
/// independently includable by integration tests (which do not link the audit
/// module into their crate root).
pub type FleetReceiptLogger =
    fn(&Connection, &str, Option<&str>, Option<&str>, &str) -> Result<(), String>;

/// Admin override check: `(connection, actor)` -> may override task ownership?
///
/// Defaults to `false` when unregistered, so standalone tests strictly enforce
/// creator/assigned-node ownership. Startup wires this to a read-only RBAC
/// role lookup.
pub type FleetAdminCheck = fn(&Connection, &str) -> bool;

/// Authoritative claim resolver: `(connection, renderer claim) -> actor`.
///
/// Startup wires this to `rbac::resolve_authoritative_claim` so a renderer
/// cannot claim another user's identity on a governed install. Kept as a hook
/// so standalone integration tests can `#[path]`-include this source file.
pub type FleetClaimResolver = fn(&Connection, &str) -> String;

static AUTHORIZER: OnceLock<FleetAuthorizer> = OnceLock::new();
static RECEIPT_LOGGER: OnceLock<FleetReceiptLogger> = OnceLock::new();
static ADMIN_CHECK: OnceLock<FleetAdminCheck> = OnceLock::new();
static CLAIM_RESOLVER: OnceLock<FleetClaimResolver> = OnceLock::new();

/// Install the RBAC authorizer. Called once during app startup; safe to call
/// more than once (the first registration wins). Keeping the hook here rather
/// than referencing `crate::team_host::rbac` directly allows this source file
/// to be `#[path]`-included by standalone integration tests.
pub fn set_authorizer(authorizer: FleetAuthorizer) {
    let _ = AUTHORIZER.set(authorizer);
}

/// Install the transaction-scoped signed-receipt logger used for every task
/// transition. A logger error aborts the transition (the transaction rolls
/// back), so a commit can never happen without its receipt.
pub fn set_receipt_logger(logger: FleetReceiptLogger) {
    let _ = RECEIPT_LOGGER.set(logger);
}

/// Install the admin override used by complete/fail/cancel ownership checks.
pub fn set_task_admin_check(check: FleetAdminCheck) {
    let _ = ADMIN_CHECK.set(check);
}

/// Install the authoritative claim resolver used by every Tauri command
/// wrapper. First registration wins, like the other hooks.
pub fn set_claim_resolver(resolver: FleetClaimResolver) {
    let _ = CLAIM_RESOLVER.set(resolver);
}

/// Resolve the actor a command should act as. Under governance the resolver
/// (wired to `rbac::resolve_authoritative_claim`) ignores the renderer claim
/// in favour of the signed licence / validated identity. If a resolver is
/// registered but returns nothing, the operation is DENIED — never fall back
/// to the renderer-supplied `claimed` identity, which is attacker-controlled.
/// Only a local-only install with no resolver registered uses the raw claim.
pub fn effective_actor(conn: &Connection, claimed: &str) -> Result<String, String> {
    resolve_actor_with(CLAIM_RESOLVER.get(), conn, claimed)
}

/// Pure form of [`effective_actor`], taking the resolver explicitly so the
/// empty-resolution denial can be tested without mutating process-global hooks.
pub fn resolve_actor_with(
    resolver: Option<&FleetClaimResolver>,
    conn: &Connection,
    claimed: &str,
) -> Result<String, String> {
    match resolver {
        Some(resolve) => {
            let resolved = resolve(conn, claimed);
            if resolved.trim().is_empty() {
                Err(
                    "Unable to resolve an authoritative identity for this fleet operation; \
                     refusing to trust the renderer-supplied actor"
                        .to_string(),
                )
            } else {
                Ok(resolved)
            }
        }
        None => Ok(claimed.to_string()),
    }
}

pub fn authorize(conn: &Connection, actor: &str, permission: &str) -> Result<(), String> {
    match AUTHORIZER.get() {
        Some(check) => check(conn, actor, permission),
        None => {
            #[cfg(test)]
            {
                // Hermetic unit/integration tests that `#[path]`-include this
                // module exercise pure queue logic and do not register hooks.
                tracing::warn!(
                    actor = %actor,
                    permission = %permission,
                    "No fleet-task authorizer registered; allowing action in test build"
                );
                Ok(())
            }
            #[cfg(not(test))]
            {
                // Production must never fail open: an unregistered authorizer
                // is a wiring bug, so refuse the operation instead of granting
                // every renderer full fleet access.
                tracing::error!(
                    actor = %actor,
                    permission = %permission,
                    "No fleet-task authorizer registered; refusing action (fail closed)"
                );
                Err("Fleet task authorization is unavailable; refusing the operation".to_string())
            }
        }
    }
}

fn is_admin(conn: &Connection, actor: &str) -> bool {
    ADMIN_CHECK
        .get()
        .map(|check| check(conn, actor))
        .unwrap_or(false)
}

/// Emit a receipt **inside the caller's open transaction**.
///
/// The logger receives the transaction connection (`&Transaction` derefs to
/// `&Connection`), so its INSERT is part of the same commit as the task state.
/// Errors are propagated: dropping the transaction without committing rolls
/// back both the state change and any receipt already written.
fn emit_receipt_in_tx(
    tx: &Connection,
    event_type: &str,
    actor: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) -> Result<(), String> {
    if let Some(logger) = RECEIPT_LOGGER.get() {
        logger(tx, event_type, actor, correlation_id, details).map_err(|error| {
            format!("Unable to commit fleet task '{event_type}' without its audit receipt: {error}")
        })
    } else {
        Ok(())
    }
}

pub const STATUS_QUEUED: &str = "queued";
pub const STATUS_RUNNING: &str = "running";
pub const STATUS_COMPLETED: &str = "completed";
pub const STATUS_FAILED: &str = "failed";
pub const STATUS_CANCELLED: &str = "cancelled";

const DEFAULT_MAX_ATTEMPTS: i64 = 3;
const MAX_TITLE_LEN: usize = 200;
const MAX_ACTOR_LEN: usize = 128;
const DEFAULT_LIST_LIMIT: i64 = 200;
const MAX_LIST_LIMIT: i64 = 1_000;
/// How long a claimed task stays leased before it can be reclaimed.
const LEASE_SECONDS: i64 = 300;

const TASK_COLS: &str =
    "id, title, prompt, status, assigned_node, created_by, created_at, updated_at, \
     result, error, attempts, max_attempts, idempotency_key, lease_until, claimed_by";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FleetTask {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub status: String,
    pub assigned_node: Option<String>,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    pub result: Option<String>,
    pub error: Option<String>,
    pub attempts: i64,
    pub max_attempts: i64,
    pub idempotency_key: Option<String>,
    pub lease_until: Option<String>,
    /// Member identity that claimed the task; cleared on requeue.
    pub claimed_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct FleetTaskStats {
    pub queued: i64,
    pub running: i64,
    pub completed: i64,
    pub failed: i64,
    pub cancelled: i64,
    pub total: i64,
}

/// Create the queue table and its indexes. Safe to call repeatedly; missing
/// columns on tables created by older builds are added defensively.
pub fn ensure_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS fleet_tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            prompt TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            assigned_node TEXT,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            result TEXT,
            error TEXT,
            attempts INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 3,
            idempotency_key TEXT,
            lease_until TEXT,
            claimed_by TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_fleet_tasks_status ON fleet_tasks(status, created_at);",
    )
    .map_err(|e| format!("DB error: {e}"))?;

    // SQLite cannot `ALTER TABLE ... ADD COLUMN ... UNIQUE`, so older tables
    // get plain TEXT columns and a separate UNIQUE index below.
    let mut stmt = conn
        .prepare("PRAGMA table_info(fleet_tasks)")
        .map_err(|e| format!("DB error: {e}"))?;
    let present: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("DB error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))?;
    drop(stmt);

    for (name, definition) in [
        ("idempotency_key", "TEXT"),
        ("lease_until", "TEXT"),
        ("claimed_by", "TEXT"),
    ] {
        if !present.iter().any(|column| column == name) {
            conn.execute(
                &format!("ALTER TABLE fleet_tasks ADD COLUMN {name} {definition}"),
                [],
            )
            .map_err(|e| format!("DB error: {e}"))?;
        }
    }

    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_fleet_tasks_idempotency
             ON fleet_tasks(idempotency_key);
         CREATE INDEX IF NOT EXISTS idx_fleet_tasks_lease
             ON fleet_tasks(status, lease_until);",
    )
    .map_err(|e| format!("DB error: {e}"))
}

/// Open a database connection with the same pragmas as
/// `crate::db::open_native_connection`. The app passes the already-validated
/// managed path; kept self-contained so this module is independently testable.
fn open_connection(path: impl AsRef<Path>) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("DB error: {e}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(conn)
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339()
}

fn lease_expiry() -> String {
    (Utc::now() + ChronoDuration::seconds(LEASE_SECONDS)).to_rfc3339()
}

/// Validate the caller-supplied actor. An empty/unknown local profile is not a
/// valid identity; the injected RBAC authorizer and the ownership check layer
/// real authorization on top when governance is configured.
fn validate_actor(actor: &str) -> Result<String, String> {
    let actor = actor.trim();
    if actor.is_empty() || actor.len() > MAX_ACTOR_LEN {
        return Err("A valid actor is required for fleet task operations.".to_string());
    }
    Ok(actor.to_string())
}

/// Only the creator, the assigned node, or an administrator may finish a task.
fn ensure_task_actor(conn: &Connection, task: &FleetTask, actor: &str) -> Result<(), String> {
    let is_owner = actor.eq_ignore_ascii_case(&task.created_by)
        || task
            .assigned_node
            .as_deref()
            .is_some_and(|node| node.eq_ignore_ascii_case(actor))
        || task
            .claimed_by
            .as_deref()
            .is_some_and(|claimer| claimer.eq_ignore_ascii_case(actor));
    if is_owner || is_admin(conn, actor) {
        Ok(())
    } else {
        Err(
            "Only the task creator, its assigned node, or an administrator may modify this task."
                .to_string(),
        )
    }
}

fn row_to_task(row: &Row<'_>) -> rusqlite::Result<FleetTask> {
    Ok(FleetTask {
        id: row.get(0)?,
        title: row.get(1)?,
        prompt: row.get(2)?,
        status: row.get(3)?,
        assigned_node: row.get(4)?,
        created_by: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        result: row.get(8)?,
        error: row.get(9)?,
        attempts: row.get(10)?,
        max_attempts: row.get(11)?,
        idempotency_key: row.get(12)?,
        lease_until: row.get(13)?,
        claimed_by: row.get(14)?,
    })
}

fn task_by_id(conn: &Connection, id: &str) -> Result<FleetTask, String> {
    conn.query_row(
        &format!("SELECT {TASK_COLS} FROM fleet_tasks WHERE id = ?1"),
        params![id],
        row_to_task,
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => "Fleet task not found.".to_string(),
        other => format!("DB error: {other}"),
    })
}

fn task_by_idempotency_key(conn: &Connection, key: &str) -> Result<FleetTask, String> {
    conn.query_row(
        &format!("SELECT {TASK_COLS} FROM fleet_tasks WHERE idempotency_key = ?1"),
        params![key],
        row_to_task,
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => "Fleet task not found.".to_string(),
        other => format!("DB error: {other}"),
    })
}

/// Reclaim running tasks whose lease has expired so a crashed node does not
/// strand work forever. Called from both list and claim paths.
pub fn requeue_expired_leases(conn: &Connection) -> Result<usize, String> {
    ensure_tables(conn)?;
    let now = now_rfc3339();
    let changed = conn
        .execute(
            "UPDATE fleet_tasks
                SET status = ?1, assigned_node = NULL, lease_until = NULL,
                    claimed_by = NULL, updated_at = ?2
              WHERE status = ?3 AND lease_until IS NOT NULL AND lease_until < ?4",
            params![STATUS_QUEUED, now, STATUS_RUNNING, now],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    if changed > 0 {
        tracing::info!(count = changed, "requeued expired fleet task leases");
    }
    Ok(changed as usize)
}

/// Create a task. When `idempotency_key` is supplied, a retry returns the
/// original task instead of inserting a duplicate.
pub fn create_task(
    conn: &Connection,
    title: &str,
    prompt: &str,
    created_by: &str,
    max_attempts: Option<i64>,
    idempotency_key: Option<&str>,
) -> Result<FleetTask, String> {
    ensure_tables(conn)?;
    let created_by = validate_actor(created_by)?;
    let title = title.trim();
    if title.is_empty() || title.len() > MAX_TITLE_LEN {
        return Err(format!("Task title must be 1-{MAX_TITLE_LEN} characters."));
    }
    let max_attempts = max_attempts.unwrap_or(DEFAULT_MAX_ATTEMPTS).max(1);
    let id = format!("ft_{}", Uuid::new_v4().simple());
    let timestamp = now_rfc3339();

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("DB error: {e}"))?;
    if let Some(key) = idempotency_key {
        if let Ok(existing) = task_by_idempotency_key(&tx, key) {
            emit_receipt_in_tx(
                &tx,
                "fleet_task_create",
                Some(&created_by),
                Some(&existing.id),
                "deduplicated retry",
            )?;
            tx.commit().map_err(|e| format!("DB error: {e}"))?;
            return Ok(existing);
        }
    }

    tx.execute(
        "INSERT INTO fleet_tasks
            (id, title, prompt, status, assigned_node, created_by, created_at, updated_at,
             result, error, attempts, max_attempts, idempotency_key, lease_until)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?6, NULL, NULL, 0, ?7, ?8, NULL)
         ON CONFLICT(idempotency_key) DO NOTHING",
        params![
            id,
            title,
            prompt,
            STATUS_QUEUED,
            created_by,
            timestamp,
            max_attempts,
            idempotency_key
        ],
    )
    .map_err(|e| format!("DB error: {e}"))?;

    // The winning row may be a concurrent insert with the same key.
    let task = if let Some(key) = idempotency_key {
        task_by_idempotency_key(&tx, key)?
    } else {
        task_by_id(&tx, &id)?
    };
    emit_receipt_in_tx(
        &tx,
        "fleet_task_create",
        Some(&created_by),
        Some(&task.id),
        &format!("created task '{}'", task.title),
    )?;
    tx.commit().map_err(|e| format!("DB error: {e}"))?;
    Ok(task)
}

/// List tasks in deterministic oldest-queued-first order. Expired leases are
/// reclaimed first so callers never see a stale "running" task.
pub fn list_tasks(
    conn: &Connection,
    status: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<FleetTask>, String> {
    ensure_tables(conn)?;
    requeue_expired_leases(conn)?;
    let limit = limit
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT);
    let (sql, param_count) = match status {
        Some(_) => (
            format!(
                "SELECT {TASK_COLS} FROM fleet_tasks WHERE status = ?1 \
                 ORDER BY created_at ASC, id ASC LIMIT ?2"
            ),
            2,
        ),
        None => (
            format!(
                "SELECT {TASK_COLS} FROM fleet_tasks \
                 ORDER BY created_at ASC, id ASC LIMIT ?1"
            ),
            1,
        ),
    };
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("Prepare error: {e}"))?;
    let rows = if param_count == 2 {
        stmt.query_map(params![status, limit], row_to_task)
    } else {
        stmt.query_map(params![limit], row_to_task)
    }
    .map_err(|e| format!("Query error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))
}

/// Atomically claim the oldest queued task that still has retry budget, with
/// a short lease so a crashed worker's task becomes reclaimable.
pub fn claim_task(conn: &Connection, node: &str, actor: &str) -> Result<Option<FleetTask>, String> {
    ensure_tables(conn)?;
    requeue_expired_leases(conn)?;
    let actor = validate_actor(actor)?;
    let node = node.trim();
    if node.is_empty() || node.len() > MAX_ACTOR_LEN {
        return Err("A valid node id is required to claim a task.".to_string());
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("DB error: {e}"))?;
    let id: Option<String> = tx
        .query_row(
            "SELECT id FROM fleet_tasks
             WHERE status = ?1 AND attempts < max_attempts
             ORDER BY created_at ASC, id ASC LIMIT 1",
            params![STATUS_QUEUED],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("Query error: {e}"))?;

    let Some(id) = id else {
        tx.commit().map_err(|e| format!("DB error: {e}"))?;
        return Ok(None);
    };

    let timestamp = now_rfc3339();
    let lease_until = lease_expiry();
    let changed = tx
        .execute(
            "UPDATE fleet_tasks
                SET status = ?1, assigned_node = ?2, lease_until = ?3,
                    claimed_by = ?4, updated_at = ?5
             WHERE id = ?6 AND status = ?7",
            params![
                STATUS_RUNNING,
                node,
                lease_until,
                &actor,
                timestamp,
                id,
                STATUS_QUEUED
            ],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    if changed == 0 {
        tx.commit().map_err(|e| format!("DB error: {e}"))?;
        return Ok(None);
    }

    let task = task_by_id(&tx, &id)?;
    emit_receipt_in_tx(
        &tx,
        "fleet_task_claim",
        Some(&task.created_by),
        Some(&task.id),
        &format!("claimed by node {node} as {actor}"),
    )?;
    tx.commit().map_err(|e| format!("DB error: {e}"))?;
    tracing::info!(task_id = %task.id, node = %node, actor = %actor, "fleet task claimed");
    Ok(Some(task))
}

/// Complete a task. Only the creator, the assigned node, or an admin may do so.
pub fn complete_task(
    conn: &Connection,
    id: &str,
    result: &str,
    actor: &str,
) -> Result<FleetTask, String> {
    ensure_tables(conn)?;
    let actor = validate_actor(actor)?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("DB error: {e}"))?;
    let current = task_by_id(&tx, id)?;
    ensure_task_actor(&tx, &current, &actor)?;
    if !matches!(current.status.as_str(), STATUS_QUEUED | STATUS_RUNNING) {
        return Err("Fleet task not found or not active.".to_string());
    }

    let timestamp = now_rfc3339();
    tx.execute(
        "UPDATE fleet_tasks SET status = ?1, result = ?2, error = NULL, \
         lease_until = NULL, updated_at = ?3 WHERE id = ?4",
        params![STATUS_COMPLETED, result, timestamp, id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let task = task_by_id(&tx, id)?;
    emit_receipt_in_tx(
        &tx,
        "fleet_task_complete",
        Some(&task.created_by),
        Some(&task.id),
        &format!("task completed by {actor}"),
    )?;
    tx.commit().map_err(|e| format!("DB error: {e}"))?;
    Ok(task)
}

/// Record a failure. While `attempts < max_attempts` the task is requeued with
/// its node released so another node can pick it up; otherwise it is terminal.
/// The read-modify-write of `attempts` is one transaction.
pub fn fail_task(
    conn: &Connection,
    id: &str,
    error: &str,
    actor: &str,
) -> Result<FleetTask, String> {
    ensure_tables(conn)?;
    let actor = validate_actor(actor)?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("DB error: {e}"))?;
    let current = task_by_id(&tx, id)?;
    ensure_task_actor(&tx, &current, &actor)?;
    if current.status == STATUS_COMPLETED || current.status == STATUS_CANCELLED {
        return Err("A completed or cancelled task cannot fail.".to_string());
    }

    let attempts = current.attempts + 1;
    let retry = attempts < current.max_attempts;
    let status = if retry { STATUS_QUEUED } else { STATUS_FAILED };
    let assigned_node: Option<String> = if retry { None } else { current.assigned_node.clone() };
    let claimed_by: Option<String> = if retry { None } else { current.claimed_by.clone() };
    let timestamp = now_rfc3339();
    tx.execute(
        "UPDATE fleet_tasks SET status = ?1, attempts = ?2, error = ?3, \
         assigned_node = ?4, lease_until = NULL, claimed_by = ?5, updated_at = ?6 WHERE id = ?7",
        params![
            status,
            attempts,
            error,
            assigned_node,
            claimed_by,
            timestamp,
            id
        ],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let task = task_by_id(&tx, id)?;
    emit_receipt_in_tx(
        &tx,
        "fleet_task_fail",
        Some(&task.created_by),
        Some(id),
        &format!("failure {attempts}/{} by {actor}: {error}", current.max_attempts),
    )?;
    tx.commit().map_err(|e| format!("DB error: {e}"))?;
    tracing::info!(task_id = %id, attempts, retry, actor = %actor, "fleet task failed");
    Ok(task)
}

/// Cancel a task. Only the creator, the assigned node, or an admin may do so.
pub fn cancel_task(conn: &Connection, id: &str, actor: &str) -> Result<FleetTask, String> {
    ensure_tables(conn)?;
    let actor = validate_actor(actor)?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("DB error: {e}"))?;
    let current = task_by_id(&tx, id)?;
    ensure_task_actor(&tx, &current, &actor)?;
    if !matches!(current.status.as_str(), STATUS_QUEUED | STATUS_RUNNING) {
        return Err("Fleet task not found or not active.".to_string());
    }

    let timestamp = now_rfc3339();
    tx.execute(
        "UPDATE fleet_tasks SET status = ?1, assigned_node = NULL, result = NULL, \
         lease_until = NULL, updated_at = ?2 WHERE id = ?3",
        params![STATUS_CANCELLED, timestamp, id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let task = task_by_id(&tx, id)?;
    emit_receipt_in_tx(
        &tx,
        "fleet_task_cancel",
        Some(&task.created_by),
        Some(&task.id),
        &format!("task cancelled by {actor}"),
    )?;
    tx.commit().map_err(|e| format!("DB error: {e}"))?;
    Ok(task)
}

pub fn task_stats(conn: &Connection) -> Result<FleetTaskStats, String> {
    ensure_tables(conn)?;
    let mut stmt = conn
        .prepare("SELECT status, COUNT(*) FROM fleet_tasks GROUP BY status")
        .map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| format!("Query error: {e}"))?;
    let mut stats = FleetTaskStats::default();
    for row in rows {
        let (status, count) = row.map_err(|e| format!("Row error: {e}"))?;
        match status.as_str() {
            STATUS_QUEUED => stats.queued += count,
            STATUS_RUNNING => stats.running += count,
            STATUS_COMPLETED => stats.completed += count,
            STATUS_FAILED => stats.failed += count,
            STATUS_CANCELLED => stats.cancelled += count,
            _ => {}
        }
    }
    stats.total = stats.queued + stats.running + stats.completed + stats.failed + stats.cancelled;
    Ok(stats)
}

// ---------------------------------------------------------------------------
// Tauri command wrappers — register all of these centrally in lib.rs.
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_create_task(
    db_path: tauri::State<'_, std::path::PathBuf>,
    title: String,
    prompt: String,
    created_by: String,
    max_attempts: Option<i64>,
    idempotency_key: Option<String>,
) -> Result<FleetTask, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, &created_by)?;
    authorize(&conn, &actor, "fleet:task_create")?;
    create_task(
        &conn,
        &title,
        &prompt,
        &actor,
        max_attempts,
        idempotency_key.as_deref(),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_list_tasks(
    db_path: tauri::State<'_, std::path::PathBuf>,
    status: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<FleetTask>, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "fleet:task_read")?;
    list_tasks(&conn, status.as_deref(), limit)
}

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_claim_task(
    db_path: tauri::State<'_, std::path::PathBuf>,
    node: String,
    actor: String,
) -> Result<Option<FleetTask>, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, &actor)?;
    authorize(&conn, &actor, "fleet:task_create")?;
    claim_task(&conn, &node, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_complete_task(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    result: String,
    actor: String,
) -> Result<FleetTask, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, &actor)?;
    authorize(&conn, &actor, "fleet:task_create")?;
    complete_task(&conn, &id, &result, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_fail_task(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    error: String,
    actor: String,
) -> Result<FleetTask, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, &actor)?;
    authorize(&conn, &actor, "fleet:task_create")?;
    fail_task(&conn, &id, &error, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_cancel_task(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    actor: String,
) -> Result<FleetTask, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, &actor)?;
    authorize(&conn, &actor, "fleet:task_create")?;
    cancel_task(&conn, &id, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn fleet_task_stats(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<FleetTaskStats, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "fleet:task_read")?;
    task_stats(&conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        conn
    }

    #[test]
    fn fleet_tasks_create_claim_complete() {
        let conn = db();
        let task = create_task(&conn, "a", "prompt", "alice", None, None).unwrap();
        assert_eq!(task.status, STATUS_QUEUED);
        let claimed = claim_task(&conn, "node-1", "bob").unwrap().unwrap();
        assert_eq!(claimed.id, task.id);
        assert!(claimed.lease_until.is_some());
        let done = complete_task(&conn, &task.id, "ok", "bob").unwrap();
        assert_eq!(done.status, STATUS_COMPLETED);
        assert!(done.lease_until.is_none());
        assert_eq!(task_stats(&conn).unwrap().completed, 1);
    }

    #[test]
    fn fleet_tasks_fail_retry_and_cancel() {
        let conn = db();
        let task = create_task(&conn, "b", "prompt", "alice", Some(2), None).unwrap();
        claim_task(&conn, "node-1", "bob").unwrap().unwrap();
        let retry = fail_task(&conn, &task.id, "err", "bob").unwrap();
        assert_eq!(retry.status, STATUS_QUEUED);
        assert_eq!(retry.attempts, 1);
        let cancelled = cancel_task(&conn, &task.id, "alice").unwrap();
        assert_eq!(cancelled.status, STATUS_CANCELLED);
        assert!(claim_task(&conn, "node-2", "bob").unwrap().is_none());
    }

    #[test]
    fn fleet_tasks_oldest_first() {
        let conn = db();
        create_task(&conn, "first", "p", "alice", None, None).unwrap();
        create_task(&conn, "second", "p", "alice", None, None).unwrap();
        let claimed = claim_task(&conn, "node-1", "bob").unwrap().unwrap();
        assert_eq!(claimed.title, "first");
    }

    #[test]
    fn fleet_tasks_idempotent_create_and_lease_reclaim() {
        let conn = db();
        let first = create_task(&conn, "same", "p", "alice", None, Some("key-1")).unwrap();
        let retry = create_task(&conn, "same", "p", "alice", None, Some("key-1")).unwrap();
        assert_eq!(first.id, retry.id);
        assert_eq!(task_stats(&conn).unwrap().total, 1);

        claim_task(&conn, "node-1", "bob").unwrap().unwrap();
        // Force the lease into the past and verify list/claim reclaims it.
        conn.execute(
            "UPDATE fleet_tasks SET lease_until = '2000-01-01T00:00:00+00:00'",
            [],
        )
        .unwrap();
        assert_eq!(requeue_expired_leases(&conn).unwrap(), 1);
        let reclaimed = claim_task(&conn, "node-2", "carol").unwrap().unwrap();
        assert_eq!(reclaimed.id, first.id);
    }
}
