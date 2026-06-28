use rusqlite::Connection;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub event_type: String,
    pub user_id: Option<String>,
    pub details: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditFilter {
    pub event_type: Option<String>,
    pub user_id: Option<String>,
    pub from_timestamp: Option<i64>,
    pub to_timestamp: Option<i64>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

pub struct AuditLogger {
    db_path: std::path::PathBuf,
}

impl AuditLogger {
    pub fn new(db_path: std::path::PathBuf) -> Self {
        Self { db_path }
    }

    /// Log an audit event. Events are append-only and immutable.
    pub fn log_event(&self, event: AuditEvent) -> Result<(), String> {
        let conn = Connection::open(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        conn.execute(
            "INSERT INTO audit_events (event_type, user_id, details, timestamp)
             VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![
                event.event_type,
                event.user_id,
                event.details,
                event.timestamp,
            ],
        )
        .map_err(|e| format!("Failed to log audit event: {e}"))?;
        Ok(())
    }

    /// Query audit events with optional filters.
    pub fn query_events(&self, filter: AuditFilter) -> Result<Vec<AuditEvent>, String> {
        let conn = Connection::open(&self.db_path).map_err(|e| format!("DB error: {e}"))?;

        let mut sql = String::from(
            "SELECT event_type, user_id, details, timestamp FROM audit_events WHERE 1=1",
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

        if let Some(ref event_type) = filter.event_type {
            sql.push_str(" AND event_type = ?");
            params.push(Box::new(event_type.clone()));
        }
        if let Some(ref user_id) = filter.user_id {
            sql.push_str(" AND user_id = ?");
            params.push(Box::new(user_id.clone()));
        }
        if let Some(from) = filter.from_timestamp {
            sql.push_str(" AND timestamp >= ?");
            params.push(Box::new(from));
        }
        if let Some(to) = filter.to_timestamp {
            sql.push_str(" AND timestamp <= ?");
            params.push(Box::new(to));
        }

        sql.push_str(" ORDER BY timestamp DESC");

        if let Some(limit) = filter.limit {
            sql.push_str(&format!(" LIMIT {limit}"));
        }
        if let Some(offset) = filter.offset {
            sql.push_str(&format!(" OFFSET {offset}"));
        }

        let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("Query error: {e}"))?;
        let events = stmt
            .query_map(param_refs.as_slice(), |row| {
                Ok(AuditEvent {
                    event_type: row.get(0)?,
                    user_id: row.get(1)?,
                    details: row.get(2)?,
                    timestamp: row.get(3)?,
                })
            })
            .map_err(|e| format!("Query error: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {e}"))?;

        Ok(events)
    }

    /// Export all events as JSON.
    pub fn export_all(&self) -> Result<Vec<AuditEvent>, String> {
        self.query_events(AuditFilter {
            event_type: None,
            user_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        })
    }
}
