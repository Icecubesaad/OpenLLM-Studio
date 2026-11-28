use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::path::Path;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageRecord {
    pub id: i64,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
    pub event_type: String,
    pub model_name: Option<String>,
    pub provider: Option<String>,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub duration_ms: Option<i64>,
    pub cost_cents: f64,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UsageStats {
    pub total_completions: i64,
    pub total_prompt_tokens: i64,
    pub total_completion_tokens: i64,
    pub total_tokens: i64,
    pub total_duration_ms: i64,
    pub total_cost_cents: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageByMember {
    pub user_id: String,
    pub completions: i64,
    pub total_tokens: i64,
    pub total_cost_cents: f64,
    pub last_active: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageByModel {
    pub model_name: String,
    pub completions: i64,
    pub total_tokens: i64,
    pub total_cost_cents: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TeamUsageRow {
    pub period: String,
    pub user_id: String,
    pub model_name: String,
    pub provider: Option<String>,
    pub completions: i64,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub cost_cents: f64,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TeamUsageReport {
    pub period: String,
    pub rows: Vec<TeamUsageRow>,
    pub total_completions: i64,
    pub total_tokens: i64,
    pub total_cost_cents: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamBillingStats {
    pub period: String,
    pub seats: i64,
    pub active_users: i64,
    pub total_completions: i64,
    pub total_tokens: i64,
    pub estimated_cost_cents: f64,
    pub seat_cost_cents: f64,
    pub total_due_cents: f64,
    pub by_member: Vec<UsageByMember>,
    pub by_model: Vec<UsageByModel>,
}

/// Signed attestation over the current team billing stats plus the fleet task
/// rollup. The device key signs a stable JSON claim so a meter reader can prove
/// the figures came from this device and were not edited in the database.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageAttestation {
    pub generated_at: String,
    pub period: String,
    pub billing_stats: TeamBillingStats,
    /// Fleet task state rollup, included so metering covers distributed work.
    pub fleet_rollup: crate::fleet_tasks::FleetTaskStats,
    /// SHA-256 of the signed claim (all fields above except the signature).
    pub attestation_hash: String,
    /// Base64 Ed25519 signature over `attestation_hash`.
    pub signature: String,
    pub signing_public_key: String,
    pub disclaimer: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UsageRecentRecord {
    pub model_name: String,
    pub completion_tokens: i64,
    pub duration_ms: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UsageQuery {
    pub user_id: Option<String>,
    pub model_name: Option<String>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub limit: Option<i64>,
}

// ---------------------------------------------------------------------------
// UsageTracker
// ---------------------------------------------------------------------------

pub struct UsageTracker;

impl UsageTracker {
    fn open_connection(db_path: &Path) -> Result<Connection, String> {
        let conn = crate::team_host::open_native_connection(db_path)
            .map_err(|e| format!("DB error: {e}"))?;
        Self::ensure_table_on_connection(&conn)?;
        Ok(conn)
    }

    fn ensure_table_on_connection(conn: &Connection) -> Result<(), String> {
        conn.execute_batch(include_str!("../migrations/021_usage_metrics.sql"))
            .map_err(|e| format!("Migration error: {e}"))
    }

    /// Ensure the usage_metrics table exists.
    pub fn ensure_table(db_path: &Path) -> Result<(), String> {
        let conn = crate::team_host::open_native_connection(db_path)
            .map_err(|e| format!("DB error: {e}"))?;
        Self::ensure_table_on_connection(&conn)?;
        Ok(())
    }

    /// Record a usage event after a chat completion or agent turn.
    pub fn record(
        db_path: &Path,
        user_id: Option<String>,
        session_id: Option<String>,
        event_type: &str,
        model_name: Option<String>,
        provider: Option<String>,
        prompt_tokens: i64,
        completion_tokens: i64,
        duration_ms: Option<i64>,
    ) -> Result<(), String> {
        let conn = Self::open_connection(db_path)?;
        let now = chrono::Utc::now().to_rfc3339();
        let total = prompt_tokens + completion_tokens;

        // Rough cost estimation (in cents) for cloud providers
        let cost_cents = match provider.as_deref() {
            Some("openrouter") => {
                prompt_tokens as f64 * 0.000_015 + completion_tokens as f64 * 0.000_06
            }
            Some("openai") => prompt_tokens as f64 * 0.000_01 + completion_tokens as f64 * 0.000_03,
            Some("claude") => prompt_tokens as f64 * 0.000_03 + completion_tokens as f64 * 0.000_15,
            _ => 0.0, // local inference is free
        };

        conn.execute(
            "INSERT INTO usage_metrics (user_id, session_id, event_type, model_name, provider, prompt_tokens, completion_tokens, total_tokens, duration_ms, cost_cents, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            rusqlite::params![
                user_id, session_id, event_type, model_name, provider,
                prompt_tokens, completion_tokens, total, duration_ms, cost_cents, now
            ],
        )
        .map_err(|e| format!("Insert error: {e}"))?;

        Ok(())
    }

    /// Query aggregated usage stats.
    pub fn get_stats(db_path: &Path, query: &UsageQuery) -> Result<UsageStats, String> {
        let conn = Self::open_connection(db_path)?;
        let mut sql = String::from(
            "SELECT COUNT(*), COALESCE(SUM(prompt_tokens),0), COALESCE(SUM(completion_tokens),0),
                    COALESCE(SUM(total_tokens),0), COALESCE(SUM(duration_ms),0), COALESCE(SUM(cost_cents),0)
             FROM usage_metrics WHERE 1=1"
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

        if let Some(ref uid) = query.user_id {
            sql.push_str(" AND user_id = ?");
            params.push(Box::new(uid.clone()));
        }
        if let Some(ref m) = query.model_name {
            sql.push_str(" AND model_name = ?");
            params.push(Box::new(m.clone()));
        }

        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        let row = conn
            .query_row(&sql, param_refs.as_slice(), |row| {
                Ok(UsageStats {
                    total_completions: row.get(0)?,
                    total_prompt_tokens: row.get(1)?,
                    total_completion_tokens: row.get(2)?,
                    total_tokens: row.get(3)?,
                    total_duration_ms: row.get(4)?,
                    total_cost_cents: row.get(5)?,
                })
            })
            .map_err(|e| format!("Query error: {e}"))?;

        Ok(row)
    }

    /// Get usage grouped by member.
    pub fn get_by_member(db_path: &Path) -> Result<Vec<UsageByMember>, String> {
        let conn = Self::open_connection(db_path)?;
        let mut stmt = conn.prepare(
            "SELECT COALESCE(user_id, 'unknown'), COUNT(*), SUM(total_tokens), SUM(cost_cents), MAX(created_at)
             FROM usage_metrics GROUP BY user_id ORDER BY SUM(total_tokens) DESC"
        ).map_err(|e| format!("Query error: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(UsageByMember {
                    user_id: row.get(0)?,
                    completions: row.get(1)?,
                    total_tokens: row.get(2)?,
                    total_cost_cents: row.get(3)?,
                    last_active: row.get(4)?,
                })
            })
            .map_err(|e| format!("Query error: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {e}"))?;

        Ok(rows)
    }

    /// Get usage grouped by model.
    pub fn get_by_model(db_path: &Path) -> Result<Vec<UsageByModel>, String> {
        let conn = Self::open_connection(db_path)?;
        let mut stmt = conn.prepare(
            "SELECT COALESCE(model_name, 'unknown'), COUNT(*), SUM(total_tokens), SUM(cost_cents)
             FROM usage_metrics GROUP BY model_name ORDER BY SUM(total_tokens) DESC"
        ).map_err(|e| format!("Query error: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(UsageByModel {
                    model_name: row.get(0)?,
                    completions: row.get(1)?,
                    total_tokens: row.get(2)?,
                    total_cost_cents: row.get(3)?,
                })
            })
            .map_err(|e| format!("Query error: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {e}"))?;

        Ok(rows)
    }

    /// Aggregate raw usage_metrics rows into team_usage_rollup for a given period (YYYY-MM).
    pub fn rollup_period(db_path: &Path, period: &str) -> Result<(), String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_usage_rollup (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                period TEXT NOT NULL,
                user_id TEXT NOT NULL,
                model_name TEXT NOT NULL,
                provider TEXT,
                completions INTEGER NOT NULL DEFAULT 0,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                cost_cents REAL NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                UNIQUE(period, user_id, model_name, provider)
            );
            CREATE INDEX IF NOT EXISTS idx_team_usage_rollup_period ON team_usage_rollup(period);
            CREATE INDEX IF NOT EXISTS idx_team_usage_rollup_user ON team_usage_rollup(user_id);"
        ).map_err(|e| format!("Migration error: {e}"))?;

        // Delete existing rollup for this period so the insert is idempotent.
        conn.execute("DELETE FROM team_usage_rollup WHERE period = ?1", [period])
            .map_err(|e| format!("Delete error: {e}"))?;

        conn.execute(
            "INSERT INTO team_usage_rollup
             (period, user_id, model_name, provider, completions, prompt_tokens, completion_tokens, total_tokens, cost_cents, updated_at)
             SELECT
                substr(created_at, 1, 7) AS period,
                COALESCE(user_id, 'unknown') AS user_id,
                COALESCE(model_name, 'unknown') AS model_name,
                provider,
                COUNT(*) AS completions,
                SUM(prompt_tokens) AS prompt_tokens,
                SUM(completion_tokens) AS completion_tokens,
                SUM(total_tokens) AS total_tokens,
                SUM(cost_cents) AS cost_cents,
                datetime('now')
             FROM usage_metrics
             WHERE substr(created_at, 1, 7) = ?1
             GROUP BY period, user_id, model_name, provider",
            [period],
        ).map_err(|e| format!("Rollup error: {e}"))?;
        Ok(())
    }

    /// Query the pre-aggregated team usage rollup for a period.
    pub fn team_usage_report(db_path: &Path, period: &str) -> Result<TeamUsageReport, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        Self::ensure_table(db_path)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_usage_rollup (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                period TEXT NOT NULL,
                user_id TEXT NOT NULL,
                model_name TEXT NOT NULL,
                provider TEXT,
                completions INTEGER NOT NULL DEFAULT 0,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                cost_cents REAL NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                UNIQUE(period, user_id, model_name, provider)
            );"
        ).map_err(|e| format!("Migration error: {e}"))?;

        let mut stmt = conn.prepare(
            "SELECT period, user_id, model_name, provider, completions, prompt_tokens, completion_tokens, total_tokens, cost_cents, updated_at
             FROM team_usage_rollup WHERE period = ?1 ORDER BY total_tokens DESC"
        ).map_err(|e| format!("Prepare error: {e}"))?;
        let rows = stmt.query_map([period], |row| {
            Ok(TeamUsageRow {
                period: row.get(0)?,
                user_id: row.get(1)?,
                model_name: row.get(2)?,
                provider: row.get(3)?,
                completions: row.get(4)?,
                prompt_tokens: row.get(5)?,
                completion_tokens: row.get(6)?,
                total_tokens: row.get(7)?,
                cost_cents: row.get(8)?,
                updated_at: row.get(9)?,
            })
        }).map_err(|e| format!("Query error: {e}"))?;

        let mut rows_vec = Vec::new();
        let mut total_completions = 0i64;
        let mut total_tokens = 0i64;
        let mut total_cost = 0.0f64;
        for row in rows {
            let r = row.map_err(|e| format!("Row error: {e}"))?;
            total_completions += r.completions;
            total_tokens += r.total_tokens;
            total_cost += r.cost_cents;
            rows_vec.push(r);
        }

        Ok(TeamUsageReport {
            period: period.to_string(),
            rows: rows_vec,
            total_completions,
            total_tokens,
            total_cost_cents: total_cost,
        })
    }

    /// Compute billing-ready stats for a period: seats, tokens, estimated compute cost, and seat fees.
    pub fn team_billing_stats(
        db_path: &Path,
        period: &str,
        seat_price_cents_per_month: f64,
    ) -> Result<TeamBillingStats, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        Self::ensure_table(db_path)?;

        // Count active seats from team_members if the table exists.
        let seats: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM team_members",
                [],
                |row| row.get(0),
            )
            .unwrap_or(1);

        // Reuse the team usage report for token/cost totals.
        let report = Self::team_usage_report(db_path, period)?;
        let active_users: i64 = report.rows.iter().map(|r| r.user_id.clone()).collect::<std::collections::HashSet<_>>().len() as i64;

        let seat_cost = seats.max(1) as f64 * seat_price_cents_per_month;
        let total_due = report.total_cost_cents + seat_cost;

        let by_member = Self::get_by_member(db_path)?;
        let by_model = Self::get_by_model(db_path)?;

        Ok(TeamBillingStats {
            period: period.to_string(),
            seats: seats.max(1),
            active_users,
            total_completions: report.total_completions,
            total_tokens: report.total_tokens,
            estimated_cost_cents: report.total_cost_cents,
            seat_cost_cents: seat_cost,
            total_due_cents: total_due,
            by_member,
            by_model,
        })
    }

    /// Newest `limit` inference records (ascending by time) for the metrics
    /// chart. Rows without a duration still chart as token volume.
    pub fn get_recent(db_path: &Path, limit: i64) -> Result<Vec<UsageRecentRecord>, String> {
        let conn = Self::open_connection(db_path)?;
        let mut stmt = conn.prepare(
            "SELECT COALESCE(model_name, 'unknown'), completion_tokens, duration_ms, created_at
             FROM usage_metrics
             ORDER BY created_at DESC LIMIT ?1"
        ).map_err(|e| format!("Query error: {e}"))?;

        let mut rows = stmt
            .query_map([limit.clamp(1, 500)], |row| {
                Ok(UsageRecentRecord {
                    model_name: row.get(0)?,
                    completion_tokens: row.get(1)?,
                    duration_ms: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(|e| format!("Query error: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {e}"))?;
        rows.reverse();
        Ok(rows)
    }
}

/// Build a signed metering attestation for `period`. The claim bundles the
/// team billing stats with the live fleet rollup and is signed with the same
/// device Ed25519 key used for action receipts.
pub fn build_usage_attestation(
    db_path: &Path,
    period: &str,
    seat_price_cents_per_month: f64,
) -> Result<UsageAttestation, String> {
    let billing = UsageTracker::team_billing_stats(db_path, period, seat_price_cents_per_month)?;
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let fleet = crate::fleet_tasks::task_stats(&conn)?;
    let generated_at = chrono::Utc::now().to_rfc3339();
    let signing_public_key = crate::audit_logger::receipt_public_key_hex()
        .map_err(|e| e.to_string())?;

    let claim = serde_json::json!({
        "generated_at": generated_at,
        "period": period,
        "billing_stats": billing,
        "fleet_rollup": fleet,
    });
    let mut hasher = sha2::Sha256::new();
    hasher.update(claim.to_string().as_bytes());
    let digest = hex::encode(hasher.finalize());

    let key = crate::audit_logger::load_or_create_signing_key().map_err(|e| e.to_string())?;
    let signature = crate::audit_logger::sign_hash(&key, &digest).map_err(|e| e.to_string())?;

    Ok(UsageAttestation {
        generated_at,
        period: period.to_string(),
        billing_stats: billing,
        fleet_rollup: fleet,
        attestation_hash: digest,
        signature,
        signing_public_key,
        disclaimer: "Device-generated metering evidence, signed by this device key. Not an invoice."
            .to_string(),
    })
}

/// Verify that an attestation's claim hash still matches its fields AND that
/// the device signature is valid over that hash. Recomputing the claim digest
/// catches edits to the billing/rollup figures, not just to the signature.
pub fn verify_usage_attestation(att: &UsageAttestation) -> Result<bool, String> {
    let claim = serde_json::json!({
        "generated_at": att.generated_at,
        "period": att.period,
        "billing_stats": att.billing_stats,
        "fleet_rollup": att.fleet_rollup,
    });
    let mut hasher = sha2::Sha256::new();
    hasher.update(claim.to_string().as_bytes());
    if hex::encode(hasher.finalize()) != att.attestation_hash {
        return Ok(false);
    }
    crate::audit_logger::verify_signature_with_public_key(
        &att.signing_public_key,
        &att.attestation_hash,
        &att.signature,
    )
    .map_err(|e| e.to_string())
}

/// Tauri command: signed metering attestation for a billing period.
#[tauri::command(rename_all = "snake_case")]
pub fn usage_attestation(
    db_path: tauri::State<'_, std::path::PathBuf>,
    period: Option<String>,
    seat_price_cents_per_month: Option<f64>,
) -> Result<UsageAttestation, String> {
    let period = period
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| chrono::Utc::now().format("%Y-%m").to_string());
    build_usage_attestation(
        db_path.as_path(),
        &period,
        seat_price_cents_per_month.unwrap_or(0.0),
    )
}

/// Alias used by the panel: signed attestation as a JSON string.
#[tauri::command(rename_all = "snake_case")]
pub fn attest_usage(
    db_path: tauri::State<'_, std::path::PathBuf>,
    period: Option<String>,
    seat_price_cents_per_month: Option<f64>,
) -> Result<String, String> {
    let att = usage_attestation(db_path, period, seat_price_cents_per_month)?;
    serde_json::to_string(&att).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn seed_usage(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS usage_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT,
                session_id TEXT,
                event_type TEXT NOT NULL,
                model_name TEXT,
                provider TEXT,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER,
                cost_cents REAL DEFAULT 0,
                created_at TEXT NOT NULL
            );"
        ).unwrap();
        conn.execute(
            "INSERT INTO usage_metrics (user_id, model_name, provider, prompt_tokens, completion_tokens, total_tokens, cost_cents, created_at, event_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'chat_completion')",
            rusqlite::params!["alice@example.com", "llama3", "local", 100, 50, 150, 0.0, "2026-07-01T12:00:00Z"],
        ).unwrap();
        conn.execute(
            "INSERT INTO usage_metrics (user_id, model_name, provider, prompt_tokens, completion_tokens, total_tokens, cost_cents, created_at, event_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'chat_completion')",
            rusqlite::params!["alice@example.com", "llama3", "local", 80, 20, 100, 0.0, "2026-07-02T12:00:00Z"],
        ).unwrap();
        conn.execute(
            "INSERT INTO usage_metrics (user_id, model_name, provider, prompt_tokens, completion_tokens, total_tokens, cost_cents, created_at, event_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'chat_completion')",
            rusqlite::params!["bob@example.com", "qwen2.5", "openai", 200, 100, 300, 0.3, "2026-07-03T12:00:00Z"],
        ).unwrap();
    }

    #[test]
    fn usage_report_rollup_period() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("usage.db");
        let conn = Connection::open(&db_path).unwrap();
        seed_usage(&conn);
        drop(conn);

        UsageTracker::rollup_period(&db_path, "2026-07").unwrap();
        let report = UsageTracker::team_usage_report(&db_path, "2026-07").unwrap();

        assert_eq!(report.period, "2026-07");
        assert_eq!(report.total_completions, 3);
        assert_eq!(report.total_tokens, 550);
        assert!(report.total_cost_cents > 0.0);
        assert_eq!(report.rows.len(), 2);

        let alice = report.rows.iter().find(|r| r.user_id == "alice@example.com").unwrap();
        assert_eq!(alice.total_tokens, 250);
        assert_eq!(alice.completions, 2);
    }

    #[test]
    fn usage_report_billing_stats() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("usage.db");
        let conn = Connection::open(&db_path).unwrap();
        seed_usage(&conn);
        drop(conn);

        // Aggregate raw usage_metrics into rollup before billing.
        UsageTracker::rollup_period(&db_path, "2026-07").unwrap();

        // No team_members table means seats fallback to 1.
        let stats = UsageTracker::team_billing_stats(&db_path, "2026-07", 3000.0).unwrap();
        assert_eq!(stats.period, "2026-07");
        assert_eq!(stats.total_tokens, 550);
        assert!(stats.total_due_cents > stats.seat_cost_cents);
        assert_eq!(stats.seat_cost_cents, 3000.0);
    }

    fn query() -> UsageQuery {
        UsageQuery {
            user_id: None,
            model_name: None,
            from_date: None,
            to_date: None,
            limit: None,
        }
    }

    #[test]
    fn record_creates_schema_before_insert_and_query() {
        let temp_dir = tempfile::tempdir().unwrap();
        let db_path = temp_dir.path().join("usage.db");

        UsageTracker::record(
            &db_path,
            Some("alice@example.com".to_string()),
            Some("session-1".to_string()),
            "chat_completion",
            Some("llama3".to_string()),
            Some("openai".to_string()),
            10,
            20,
            Some(150),
        )
        .expect("record should create the usage schema");

        let stats = UsageTracker::get_stats(&db_path, &query()).unwrap();
        assert_eq!(stats.total_completions, 1);
        assert_eq!(stats.total_prompt_tokens, 10);
        assert_eq!(stats.total_completion_tokens, 20);
        assert_eq!(stats.total_tokens, 30);
        assert_eq!(stats.total_duration_ms, 150);

        let members = UsageTracker::get_by_member(&db_path).unwrap();
        assert_eq!(members.len(), 1);
        assert_eq!(members[0].user_id, "alice@example.com");

        let models = UsageTracker::get_by_model(&db_path).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].model_name, "llama3");
    }

    #[test]
    fn every_query_repairs_a_missing_usage_schema() {
        let temp_dir = tempfile::tempdir().unwrap();
        let db_path = temp_dir.path().join("fresh.db");

        assert_eq!(
            UsageTracker::get_stats(&db_path, &query())
                .unwrap()
                .total_completions,
            0
        );
        assert!(UsageTracker::get_by_member(&db_path).unwrap().is_empty());
        assert!(UsageTracker::get_by_model(&db_path).unwrap().is_empty());

        let conn = crate::team_host::open_native_connection(&db_path).unwrap();
        let table_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'usage_metrics'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table_count, 1);
    }

    #[test]
    fn usage_attestation_signs_billing_and_fleet_rollup() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("attest.db");
        let conn = Connection::open(&db_path).unwrap();
        seed_usage(&conn);
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_members (
                 id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT, status TEXT, joined_at TEXT
             );
             INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'alice@example.com', 'Alice', 'admin', 'active', '2026-07-01T00:00:00Z');",
        )
        .unwrap();
        drop(conn);
        UsageTracker::rollup_period(&db_path, "2026-07").unwrap();

        // Seed one fleet task so the rollup is non-trivial.
        let conn = Connection::open(&db_path).unwrap();
        crate::fleet_tasks::ensure_tables(&conn).unwrap();
        conn.execute(
            "INSERT INTO fleet_tasks (id, title, prompt, status, created_by, created_at, updated_at)
             VALUES ('t1', 'task', 'prompt', 'completed', 'alice', '2026-07-01T00:00:00Z', '2026-07-01T00:00:00Z')",
            [],
        )
        .unwrap();
        drop(conn);

        let att = build_usage_attestation(&db_path, "2026-07", 3000.0).unwrap();
        assert_eq!(att.period, "2026-07");
        assert_eq!(att.billing_stats.total_tokens, 550);
        assert_eq!(att.billing_stats.seats, 1);
        assert_eq!(att.fleet_rollup.completed, 1);
        assert_eq!(att.attestation_hash.len(), 64);
        assert!(!att.signature.is_empty());
        assert!(verify_usage_attestation(&att).unwrap());

        // Tampering with the claim invalidates the signature.
        let mut tampered = att.clone();
        tampered.billing_stats.total_tokens += 1;
        assert!(!verify_usage_attestation(&tampered).unwrap());
    }
}
