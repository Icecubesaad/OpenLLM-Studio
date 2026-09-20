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

#[cfg(test)]
mod tests {
    use super::*;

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
}
