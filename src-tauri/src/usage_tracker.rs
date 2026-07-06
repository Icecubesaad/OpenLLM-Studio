use rusqlite::Connection;
use serde::{Deserialize, Serialize};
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

#[derive(Debug, Serialize, Deserialize)]
pub struct UsageByMember {
    pub user_id: String,
    pub completions: i64,
    pub total_tokens: i64,
    pub total_cost_cents: f64,
    pub last_active: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UsageByModel {
    pub model_name: String,
    pub completions: i64,
    pub total_tokens: i64,
    pub total_cost_cents: f64,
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
    /// Ensure the usage_metrics table exists.
    pub fn ensure_table(db_path: &Path) -> Result<(), String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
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
            );
            CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_metrics(user_id);
            CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_metrics(model_name);
            CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_metrics(created_at);",
        )
        .map_err(|e| format!("Migration error: {e}"))?;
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
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let now = chrono::Utc::now().to_rfc3339();
        let total = prompt_tokens + completion_tokens;

        // Rough cost estimation (in cents) for cloud providers
        let cost_cents = match provider.as_deref() {
            Some("openrouter") => prompt_tokens as f64 * 0.000_015 + completion_tokens as f64 * 0.000_06,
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
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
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

        let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let row = conn.query_row(&sql, param_refs.as_slice(), |row| {
            Ok(UsageStats {
                total_completions: row.get(0)?,
                total_prompt_tokens: row.get(1)?,
                total_completion_tokens: row.get(2)?,
                total_tokens: row.get(3)?,
                total_duration_ms: row.get(4)?,
                total_cost_cents: row.get(5)?,
            })
        }).map_err(|e| format!("Query error: {e}"))?;

        Ok(row)
    }

    /// Get usage grouped by member.
    pub fn get_by_member(db_path: &Path) -> Result<Vec<UsageByMember>, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT COALESCE(user_id, 'unknown'), COUNT(*), SUM(total_tokens), SUM(cost_cents), MAX(created_at)
             FROM usage_metrics GROUP BY user_id ORDER BY SUM(total_tokens) DESC"
        ).map_err(|e| format!("Query error: {e}"))?;

        let rows = stmt.query_map([], |row| {
            Ok(UsageByMember {
                user_id: row.get(0)?,
                completions: row.get(1)?,
                total_tokens: row.get(2)?,
                total_cost_cents: row.get(3)?,
                last_active: row.get(4)?,
            })
        }).map_err(|e| format!("Query error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;

        Ok(rows)
    }

    /// Get usage grouped by model.
    pub fn get_by_model(db_path: &Path) -> Result<Vec<UsageByModel>, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT COALESCE(model_name, 'unknown'), COUNT(*), SUM(total_tokens), SUM(cost_cents)
             FROM usage_metrics GROUP BY model_name ORDER BY SUM(total_tokens) DESC"
        ).map_err(|e| format!("Query error: {e}"))?;

        let rows = stmt.query_map([], |row| {
            Ok(UsageByModel {
                model_name: row.get(0)?,
                completions: row.get(1)?,
                total_tokens: row.get(2)?,
                total_cost_cents: row.get(3)?,
            })
        }).map_err(|e| format!("Query error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;

        Ok(rows)
    }
}
