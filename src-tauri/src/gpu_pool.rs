//! GPU capacity pool (O3): verified model sync, deterministic scheduling against
//! *free* VRAM, and per-department chargeback.
//!
//! The module is deliberately self-contained (no `crate::` paths) so the same
//! source can be unit tested in-place and `#[path]`-included by the integration
//! tests in `tests/gpu_pool_tests.rs`. The `#[tauri::command]` wrappers at the
//! bottom open the managed canonical database path and delegate to the pure
//! functions.
//!
//! Every mutating function requires a non-empty `created_by` actor. An empty or
//! whitespace-only actor is rejected (fail closed) and every accepted actor is
//! logged as an audit note — an unset local profile is not an identity.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::Duration;
use uuid::Uuid;

/// A scheduled inference job, or a usage/chargeback event, in the shared ledger.
pub const JOB_KIND_SCHEDULED: &str = "scheduled";
pub const JOB_KIND_USAGE: &str = "usage";

const MAX_ACTOR_LEN: usize = 128;
const MAX_NAME_LEN: usize = 160;
const MAX_DEPARTMENT_LEN: usize = 160;

/// A worker registered with the capacity pool.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PoolNode {
    pub id: String,
    pub name: String,
    pub vram_gb: f64,
    /// SHA-256 hashes of the model files this node reports as present.
    pub model_hashes: Vec<String>,
    pub healthy: bool,
    /// RFC 3339 timestamp of the last heartbeat.
    pub last_seen: String,
}

/// One row of the `gpu_pool_jobs` ledger.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PoolJob {
    pub id: String,
    /// `scheduled` (an inference placement) or `usage` (a chargeback event).
    pub kind: String,
    pub model_hash: String,
    pub estimated_vram: f64,
    pub node_id: String,
    pub status: String,
    pub tokens: i64,
    pub seconds: f64,
    pub department: Option<String>,
    pub created_by: String,
    pub created_at: String,
}

/// Accumulated chargeback for one department.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct DepartmentChargeback {
    pub department: String,
    pub tokens: i64,
    pub seconds: f64,
    pub events: i64,
}

/// Aggregate pool view for the utilization/chargeback dashboard.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct PoolStats {
    pub node_count: i64,
    pub healthy_nodes: i64,
    pub total_vram_gb: f64,
    pub scheduled_jobs: i64,
    pub usage_events: i64,
    pub total_tokens: i64,
    pub total_seconds: f64,
    pub chargeback: Vec<DepartmentChargeback>,
}

/// Create the two pool tables and their indexes. Safe to call repeatedly.
pub fn ensure_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS gpu_pool_nodes (
             id TEXT PRIMARY KEY,
             name TEXT NOT NULL UNIQUE,
             vram_gb REAL NOT NULL,
             model_hashes TEXT NOT NULL,
             healthy INTEGER NOT NULL DEFAULT 1,
             last_seen TEXT NOT NULL,
             created_by TEXT NOT NULL,
             registered_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS gpu_pool_jobs (
             id TEXT PRIMARY KEY,
             kind TEXT NOT NULL,
             model_hash TEXT NOT NULL,
             estimated_vram REAL NOT NULL,
             node_id TEXT NOT NULL,
             status TEXT NOT NULL,
             tokens INTEGER NOT NULL DEFAULT 0,
             seconds REAL NOT NULL DEFAULT 0,
             department TEXT,
             created_by TEXT NOT NULL,
             created_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_gpu_pool_jobs_node ON gpu_pool_jobs(node_id, kind, status);
         CREATE INDEX IF NOT EXISTS idx_gpu_pool_jobs_dept ON gpu_pool_jobs(department, kind);",
    )
    .map_err(|e| format!("DB error: {e}"))
}

/// Open a connection with the same pragmas used by the rest of the app. Kept
/// self-contained so integration tests can open a temporary file database.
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

/// Fail closed: an empty/unknown local profile is not a valid actor.
fn validate_actor(actor: &str) -> Result<String, String> {
    let actor = actor.trim();
    if actor.is_empty() || actor.len() > MAX_ACTOR_LEN {
        return Err("A valid actor is required for GPU pool operations.".to_string());
    }
    tracing::info!(actor = %actor, "gpu_pool audit: actor accepted for mutation; RBAC validation pending");
    Ok(actor.to_string())
}

/// Normalize a hash list: trim, drop blanks, de-duplicate and sort so equality
/// checks are deterministic regardless of the order a worker reports.
fn normalize_hashes(hashes: &[String]) -> Vec<String> {
    hashes
        .iter()
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn encode_hashes(hashes: &[String]) -> Result<String, String> {
    serde_json::to_string(&normalize_hashes(hashes)).map_err(|e| format!("Hash encode error: {e}"))
}

fn decode_hashes(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn row_to_node(row: &Row<'_>) -> rusqlite::Result<PoolNode> {
    Ok(PoolNode {
        id: row.get(0)?,
        name: row.get(1)?,
        vram_gb: row.get(2)?,
        model_hashes: decode_hashes(&row.get::<_, String>(3)?),
        healthy: row.get::<_, i64>(4)? != 0,
        last_seen: row.get(5)?,
    })
}

fn row_to_job(row: &Row<'_>) -> rusqlite::Result<PoolJob> {
    Ok(PoolJob {
        id: row.get(0)?,
        kind: row.get(1)?,
        model_hash: row.get(2)?,
        estimated_vram: row.get(3)?,
        node_id: row.get(4)?,
        status: row.get(5)?,
        tokens: row.get(6)?,
        seconds: row.get(7)?,
        department: row.get(8)?,
        created_by: row.get(9)?,
        created_at: row.get(10)?,
    })
}

const NODE_COLS: &str = "id, name, vram_gb, model_hashes, healthy, last_seen";
const JOB_COLS: &str =
    "id, kind, model_hash, estimated_vram, node_id, status, tokens, seconds, department, created_by, created_at";

fn node_by_id(conn: &Connection, id: &str) -> Result<PoolNode, String> {
    conn.query_row(
        &format!("SELECT {NODE_COLS} FROM gpu_pool_nodes WHERE id = ?1"),
        params![id],
        row_to_node,
    )
    .optional()
    .map_err(|e| format!("Query error: {e}"))?
    .ok_or_else(|| "GPU pool node not found.".to_string())
}

fn node_by_name(conn: &Connection, name: &str) -> Result<PoolNode, String> {
    conn.query_row(
        &format!("SELECT {NODE_COLS} FROM gpu_pool_nodes WHERE name = ?1"),
        params![name],
        row_to_node,
    )
    .optional()
    .map_err(|e| format!("Query error: {e}"))?
    .ok_or_else(|| "GPU pool node not found.".to_string())
}

/// Register (or re-register by name) a worker in the pool.
pub fn register_node(
    conn: &Connection,
    name: &str,
    vram_gb: f64,
    model_hashes: &[String],
    created_by: &str,
) -> Result<PoolNode, String> {
    ensure_tables(conn)?;
    let created_by = validate_actor(created_by)?;
    let name = name.trim();
    if name.is_empty() || name.len() > MAX_NAME_LEN {
        return Err(format!("Node name must be 1-{MAX_NAME_LEN} characters."));
    }
    if !vram_gb.is_finite() || vram_gb < 0.0 {
        return Err("Node VRAM must be a non-negative number.".to_string());
    }
    let hashes = encode_hashes(model_hashes)?;
    let id = format!("poolnode_{}", Uuid::new_v4().simple());
    let timestamp = now_rfc3339();
    // A repeated registration refreshes capacity/hashes/health but keeps the
    // original id and the actor that first registered the node.
    conn.execute(
        "INSERT INTO gpu_pool_nodes
             (id, name, vram_gb, model_hashes, healthy, last_seen, created_by, registered_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?5)
         ON CONFLICT(name) DO UPDATE SET
             vram_gb = excluded.vram_gb,
             model_hashes = excluded.model_hashes,
             healthy = 1,
             last_seen = excluded.last_seen",
        params![id, name, vram_gb, hashes, timestamp, created_by],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    node_by_name(conn, name)
}

/// Record a heartbeat: refresh `last_seen`, mark healthy, and optionally update
/// the reported model hashes and VRAM.
pub fn heartbeat(
    conn: &Connection,
    node_id: &str,
    model_hashes: Option<&[String]>,
    vram_gb: Option<f64>,
    created_by: &str,
) -> Result<PoolNode, String> {
    ensure_tables(conn)?;
    let _actor = validate_actor(created_by)?;
    let mut node = node_by_id(conn, node_id)?;
    if let Some(hashes) = model_hashes {
        node.model_hashes = normalize_hashes(hashes);
    }
    if let Some(vram) = vram_gb {
        if !vram.is_finite() || vram < 0.0 {
            return Err("Node VRAM must be a non-negative number.".to_string());
        }
        node.vram_gb = vram;
    }
    node.healthy = true;
    node.last_seen = now_rfc3339();
    let hashes = encode_hashes(&node.model_hashes)?;
    conn.execute(
        "UPDATE gpu_pool_nodes SET vram_gb = ?1, model_hashes = ?2, healthy = 1, last_seen = ?3
         WHERE id = ?4",
        params![node.vram_gb, hashes, node.last_seen, node.id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(node)
}

/// Mark a node unhealthy (e.g. after a missed heartbeat window).
pub fn set_healthy(conn: &Connection, node_id: &str, healthy: bool, created_by: &str) -> Result<PoolNode, String> {
    ensure_tables(conn)?;
    let _actor = validate_actor(created_by)?;
    let mut node = node_by_id(conn, node_id)?;
    node.healthy = healthy;
    conn.execute(
        "UPDATE gpu_pool_nodes SET healthy = ?1 WHERE id = ?2",
        params![i64::from(healthy), node.id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(node)
}

/// List pool nodes in a stable order (name, then id).
pub fn list_nodes(conn: &Connection) -> Result<Vec<PoolNode>, String> {
    ensure_tables(conn)?;
    let mut stmt = conn
        .prepare(&format!("SELECT {NODE_COLS} FROM gpu_pool_nodes ORDER BY name ASC, id ASC"))
        .map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt
        .query_map([], row_to_node)
        .map_err(|e| format!("Query error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))
}

/// Compare expected model hashes with the hashes recorded for a node.
///
/// Returns a sorted, de-duplicated list of differences: hashes the worker is
/// missing *and* unexpected hashes it reports that are not in the expected set.
/// An empty list means the node is in sync.
pub fn verify_model_sync(
    conn: &Connection,
    node_id: &str,
    expected_hashes: &[String],
) -> Result<Vec<String>, String> {
    let node = node_by_id(conn, node_id)?;
    let expected: BTreeSet<String> = normalize_hashes(expected_hashes).into_iter().collect();
    let actual: BTreeSet<String> = node.model_hashes.into_iter().collect();
    Ok(expected.symmetric_difference(&actual).cloned().collect())
}

/// VRAM still available per node after accounting for active scheduled jobs.
fn free_vram_by_node(conn: &Connection) -> Result<BTreeMap<String, f64>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT node_id, COALESCE(SUM(estimated_vram), 0) FROM gpu_pool_jobs
             WHERE kind = ?1 AND status = ?2 GROUP BY node_id",
        )
        .map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt
        .query_map(params![JOB_KIND_SCHEDULED, JOB_KIND_SCHEDULED], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
        })
        .map_err(|e| format!("Query error: {e}"))?;
    let mut used = BTreeMap::new();
    for row in rows {
        let (node_id, reserved) = row.map_err(|e| format!("Row error: {e}"))?;
        used.insert(node_id, reserved.max(0.0));
    }
    Ok(used)
}

/// Place a job on the healthy node with the most free VRAM.
///
/// Ties are broken by node id (ascending) so the choice is deterministic. A
/// node with insufficient free VRAM is not eligible; if no node qualifies an
/// error is returned rather than silently overloading the pool.
pub fn schedule_job(
    conn: &Connection,
    model_hash: &str,
    estimated_vram: f64,
    created_by: &str,
) -> Result<PoolJob, String> {
    ensure_tables(conn)?;
    let created_by = validate_actor(created_by)?;
    let model_hash = model_hash.trim();
    if model_hash.is_empty() {
        return Err("A model hash is required to schedule a job.".to_string());
    }
    if !estimated_vram.is_finite() || estimated_vram < 0.0 {
        return Err("Estimated VRAM must be a non-negative number.".to_string());
    }

    let used = free_vram_by_node(conn)?;
    let mut candidates: Vec<(f64, String)> = list_nodes(conn)?
        .into_iter()
        .filter(|node| node.healthy)
        .map(|node| {
            let free = (node.vram_gb - used.get(&node.id).copied().unwrap_or(0.0)).max(0.0);
            (free, node.id)
        })
        .filter(|(free, _)| *free + f64::EPSILON >= estimated_vram)
        .collect();
    candidates.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.cmp(&b.1))
    });
    let (_, node_id) = candidates
        .first()
        .ok_or_else(|| "No healthy node has enough free VRAM for this job.".to_string())?;

    let id = format!("job_{}", Uuid::new_v4().simple());
    let timestamp = now_rfc3339();
    conn.execute(
        "INSERT INTO gpu_pool_jobs
             (id, kind, model_hash, estimated_vram, node_id, status, tokens, seconds,
              department, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, NULL, ?7, ?8)",
        params![
            id,
            JOB_KIND_SCHEDULED,
            model_hash,
            estimated_vram,
            node_id,
            JOB_KIND_SCHEDULED, // status "scheduled" keeps the slot reserved
            created_by,
            timestamp
        ],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    job_by_id(conn, &id)
}

fn job_by_id(conn: &Connection, id: &str) -> Result<PoolJob, String> {
    conn.query_row(
        &format!("SELECT {JOB_COLS} FROM gpu_pool_jobs WHERE id = ?1"),
        params![id],
        row_to_job,
    )
    .optional()
    .map_err(|e| format!("Query error: {e}"))?
    .ok_or_else(|| "GPU pool job not found.".to_string())
}

/// Record a usage event for chargeback. Usage rows live in the same ledger as
/// scheduled jobs (`kind = "usage"`) so a single table backs both views.
pub fn record_usage(
    conn: &Connection,
    node_id: &str,
    tokens: i64,
    seconds: f64,
    department: &str,
    created_by: &str,
) -> Result<PoolJob, String> {
    ensure_tables(conn)?;
    let created_by = validate_actor(created_by)?;
    // Validate the node exists; usage for an unknown worker is rejected.
    let _node = node_by_id(conn, node_id)?;
    let department = department.trim();
    if department.is_empty() || department.len() > MAX_DEPARTMENT_LEN {
        return Err(format!("Department must be 1-{MAX_DEPARTMENT_LEN} characters."));
    }
    if tokens < 0 {
        return Err("Tokens must be non-negative.".to_string());
    }
    if !seconds.is_finite() || seconds < 0.0 {
        return Err("Seconds must be a non-negative number.".to_string());
    }

    let id = format!("usage_{}", Uuid::new_v4().simple());
    let timestamp = now_rfc3339();
    conn.execute(
        "INSERT INTO gpu_pool_jobs
             (id, kind, model_hash, estimated_vram, node_id, status, tokens, seconds,
              department, created_by, created_at)
         VALUES (?1, ?2, '', 0, ?3, 'recorded', ?4, ?5, ?6, ?7, ?8)",
        params![id, JOB_KIND_USAGE, node_id, tokens, seconds, department, created_by, timestamp],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    job_by_id(conn, &id)
}

/// Aggregate node capacity, scheduled placements, usage totals and per-department
/// chargeback. Deterministic: departments are ordered alphabetically.
pub fn pool_stats(conn: &Connection) -> Result<PoolStats, String> {
    ensure_tables(conn)?;
    let mut stats = PoolStats::default();

    stats.node_count = conn
        .query_row("SELECT COUNT(*) FROM gpu_pool_nodes", [], |row| row.get(0))
        .map_err(|e| format!("Query error: {e}"))?;
    stats.healthy_nodes = conn
        .query_row(
            "SELECT COUNT(*) FROM gpu_pool_nodes WHERE healthy = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("Query error: {e}"))?;
    stats.total_vram_gb = conn
        .query_row("SELECT COALESCE(SUM(vram_gb), 0) FROM gpu_pool_nodes", [], |row| {
            row.get(0)
        })
        .map_err(|e| format!("Query error: {e}"))?;
    stats.scheduled_jobs = conn
        .query_row(
            "SELECT COUNT(*) FROM gpu_pool_jobs WHERE kind = ?1",
            params![JOB_KIND_SCHEDULED],
            |row| row.get(0),
        )
        .map_err(|e| format!("Query error: {e}"))?;

    let usage: (i64, i64, f64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(tokens), 0), COALESCE(SUM(seconds), 0)
             FROM gpu_pool_jobs WHERE kind = ?1",
            params![JOB_KIND_USAGE],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| format!("Query error: {e}"))?;
    stats.usage_events = usage.0;
    stats.total_tokens = usage.1;
    stats.total_seconds = usage.2;

    let mut stmt = conn
        .prepare(
            "SELECT department, SUM(tokens), SUM(seconds), COUNT(*)
             FROM gpu_pool_jobs
             WHERE kind = ?1 AND department IS NOT NULL
             GROUP BY department ORDER BY department ASC",
        )
        .map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt
        .query_map(params![JOB_KIND_USAGE], |row| {
            Ok(DepartmentChargeback {
                department: row.get(0)?,
                tokens: row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                seconds: row.get::<_, Option<f64>>(2)?.unwrap_or(0.0),
                events: row.get(3)?,
            })
        })
        .map_err(|e| format!("Query error: {e}"))?;
    stats.chargeback = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;
    Ok(stats)
}

// ---------------------------------------------------------------------------
// Tauri command wrappers — register all of these centrally in lib.rs.
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_register_node(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    vram_gb: f64,
    model_hashes: Vec<String>,
    created_by: String,
) -> Result<PoolNode, String> {
    let conn = open_connection(db_path.as_path())?;
    register_node(&conn, &name, vram_gb, &model_hashes, &created_by)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_heartbeat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    node_id: String,
    model_hashes: Option<Vec<String>>,
    vram_gb: Option<f64>,
    created_by: String,
) -> Result<PoolNode, String> {
    let conn = open_connection(db_path.as_path())?;
    heartbeat(
        &conn,
        &node_id,
        model_hashes.as_deref(),
        vram_gb,
        &created_by,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_list_nodes(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<PoolNode>, String> {
    let conn = open_connection(db_path.as_path())?;
    list_nodes(&conn)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_verify_model_sync(
    db_path: tauri::State<'_, std::path::PathBuf>,
    node_id: String,
    expected_hashes: Vec<String>,
) -> Result<Vec<String>, String> {
    let conn = open_connection(db_path.as_path())?;
    verify_model_sync(&conn, &node_id, &expected_hashes)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_schedule_job(
    db_path: tauri::State<'_, std::path::PathBuf>,
    model_hash: String,
    estimated_vram: f64,
    created_by: String,
) -> Result<PoolJob, String> {
    let conn = open_connection(db_path.as_path())?;
    schedule_job(&conn, &model_hash, estimated_vram, &created_by)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_record_usage(
    db_path: tauri::State<'_, std::path::PathBuf>,
    node_id: String,
    tokens: i64,
    seconds: f64,
    department: String,
    created_by: String,
) -> Result<PoolJob, String> {
    let conn = open_connection(db_path.as_path())?;
    record_usage(&conn, &node_id, tokens, seconds, &department, &created_by)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gpu_pool_stats(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<PoolStats, String> {
    let conn = open_connection(db_path.as_path())?;
    pool_stats(&conn)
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
    fn actor_is_required() {
        let conn = db();
        assert!(register_node(&conn, "node-a", 24.0, &[], "").is_err());
        assert!(schedule_job(&conn, "hash", 4.0, "   ").is_err());
        assert!(record_usage(&conn, "x", 1, 1.0, "eng", "").is_err());
    }

    #[test]
    fn sync_mismatch_is_detected() {
        let conn = db();
        let node = register_node(
            &conn,
            "node-a",
            24.0,
            &["aaa".into(), "bbb".into()],
            "alice",
        )
        .unwrap();
        assert!(verify_model_sync(&conn, &node.id, &["bbb".into(), "aaa".into()])
            .unwrap()
            .is_empty());

        let mismatch = verify_model_sync(
            &conn,
            &node.id,
            &["aaa".into(), "ccc".into(), "ddd".into()],
        )
        .unwrap();
        assert_eq!(mismatch, vec!["bbb".to_string(), "ccc".to_string(), "ddd".to_string()]);
    }

    #[test]
    fn chargeback_accumulates() {
        let conn = db();
        let node = register_node(&conn, "node-a", 24.0, &[], "alice").unwrap();
        record_usage(&conn, &node.id, 100, 10.0, "research", "alice").unwrap();
        record_usage(&conn, &node.id, 50, 5.0, "research", "alice").unwrap();
        record_usage(&conn, &node.id, 20, 2.0, "legal", "alice").unwrap();
        let stats = pool_stats(&conn).unwrap();
        assert_eq!(stats.total_tokens, 170);
        assert_eq!(stats.usage_events, 3);
        assert_eq!(stats.chargeback.len(), 2);
        assert_eq!(stats.chargeback[0].department, "legal");
        assert_eq!(stats.chargeback[1].tokens, 150);
    }
}
