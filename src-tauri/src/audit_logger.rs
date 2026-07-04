use crate::error::AppError;
use chrono::Utc;
use rusqlite::{Connection, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::str::FromStr;

/// Output format for an audit export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuditExportFormat {
    Json,
    Csv,
}

/// Severity level for an audit event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuditSeverity {
    Info,
    Warning,
    Critical,
}

impl AuditSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            AuditSeverity::Info => "info",
            AuditSeverity::Warning => "warning",
            AuditSeverity::Critical => "critical",
        }
    }
}

impl std::fmt::Display for AuditSeverity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::str::FromStr for AuditSeverity {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_lowercase().as_str() {
            "info" => Ok(AuditSeverity::Info),
            "warning" => Ok(AuditSeverity::Warning),
            "critical" => Ok(AuditSeverity::Critical),
            _ => Err(AppError::ParseError(format!(
                "Invalid audit severity: {}",
                s
            ))),
        }
    }
}

/// A single audit event.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub id: i64,
    pub event_type: String,
    pub severity: AuditSeverity,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
    pub conversation_id: Option<String>,
    pub details: String,
    pub ip_address: Option<String>,
    pub timestamp: String,
    pub integrity_hash: Option<String>,
}

impl AuditEvent {
    /// Compute a SHA-256 integrity hash over the event content.
    ///
    /// The hash covers the event type, severity, user/session/conversation IDs,
    /// details payload, IP address, and timestamp so any tampering with those
    /// fields can be detected.
    pub fn compute_integrity_hash(&self) -> String {
        let mut hasher = Sha256::new();
        hasher.update(self.event_type.as_bytes());
        hasher.update(self.severity.as_str().as_bytes());
        hasher.update(self.user_id.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.session_id.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.conversation_id.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.details.as_bytes());
        hasher.update(self.ip_address.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.timestamp.as_bytes());
        hex::encode(hasher.finalize())
    }
}

/// Verify that an audit event's stored integrity hash matches its content.
///
/// Returns `false` when the event has no stored hash or when the hash does
/// not match a fresh computation over the event fields.
pub fn verify_integrity(event: &AuditEvent) -> bool {
    event
        .integrity_hash
        .as_ref()
        .map(|stored| stored == &event.compute_integrity_hash())
        .unwrap_or(false)
}

/// Filter parameters for querying audit events.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuditFilter {
    pub event_type: Option<String>,
    pub severity: Option<AuditSeverity>,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
    pub conversation_id: Option<String>,
    pub from_timestamp: Option<String>,
    pub to_timestamp: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

/// Create the audit_events table and indexes if they do not already exist.
///
/// This is idempotent and can be called on every connection. The canonical
/// schema is also declared in migrations/013_audit_events.sql; keeping the
/// same DDL here lets the audit module create its table on demand when used
/// outside the migration path.
pub fn ensure_table(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS audit_events (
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

        CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
        CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_events(severity);
        CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id);
        CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
        CREATE INDEX IF NOT EXISTS idx_audit_conversation ON audit_events(conversation_id);
        CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_events(timestamp);
        ",
    )?;
    Ok(())
}

fn map_audit_event(row: &Row) -> Result<AuditEvent, rusqlite::Error> {
    let severity_str: String = row.get(2)?;
    let severity = AuditSeverity::from_str(&severity_str).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(
            2,
            rusqlite::types::Type::Text,
            Box::new(e),
        )
    })?;

    Ok(AuditEvent {
        id: row.get(0)?,
        event_type: row.get(1)?,
        severity,
        user_id: row.get(3)?,
        session_id: row.get(4)?,
        conversation_id: row.get(5)?,
        details: row.get(6)?,
        ip_address: row.get(7)?,
        timestamp: row.get(8)?,
        integrity_hash: row.get(9)?,
    })
}

/// Query audit events with optional filters.
///
/// Results are returned ordered by timestamp descending (newest first),
/// then by id descending for stable ordering.
pub fn query_audit_events(
    conn: &Connection,
    filter: Option<AuditFilter>,
) -> Result<Vec<AuditEvent>, AppError> {
    ensure_table(conn)?;

    let mut clauses: Vec<&'static str> = Vec::new();
    let mut params: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(f) = &filter {
        if let Some(event_type) = &f.event_type {
            clauses.push("event_type = ?");
            params.push(event_type.clone().into());
        }
        if let Some(severity) = &f.severity {
            clauses.push("severity = ?");
            params.push(severity.to_string().into());
        }
        if let Some(user_id) = &f.user_id {
            clauses.push("user_id = ?");
            params.push(user_id.clone().into());
        }
        if let Some(session_id) = &f.session_id {
            clauses.push("session_id = ?");
            params.push(session_id.clone().into());
        }
        if let Some(conversation_id) = &f.conversation_id {
            clauses.push("conversation_id = ?");
            params.push(conversation_id.clone().into());
        }
        if let Some(from_timestamp) = &f.from_timestamp {
            clauses.push("timestamp >= ?");
            params.push(from_timestamp.clone().into());
        }
        if let Some(to_timestamp) = &f.to_timestamp {
            clauses.push("timestamp <= ?");
            params.push(to_timestamp.clone().into());
        }
    }

    let where_clause = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };

    let limit = filter.as_ref().and_then(|f| f.limit).unwrap_or(1000);
    let offset = filter.as_ref().and_then(|f| f.offset).unwrap_or(0);

    let sql = format!(
        "SELECT id, event_type, severity, user_id, session_id, conversation_id, details, ip_address, timestamp, integrity_hash
         FROM audit_events
         {}
         ORDER BY timestamp DESC, id DESC
         LIMIT ? OFFSET ?",
        where_clause
    );

    let mut stmt = conn.prepare(&sql)?;

    let mut query_params: Vec<&dyn rusqlite::ToSql> =
        params.iter().map(|p| p as &dyn rusqlite::ToSql).collect();
    query_params.push(&limit);
    query_params.push(&offset);

    let events = stmt
        .query_map(query_params.as_slice(), map_audit_event)?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(events)
}

/// Insert a new audit event and return the persisted record with integrity hash.
pub fn insert_audit_event(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
    ip_address: Option<&str>,
) -> Result<AuditEvent, AppError> {
    ensure_table(conn)?;

    let timestamp = Utc::now().to_rfc3339();
    let mut event = AuditEvent {
        id: 0,
        event_type: event_type.to_string(),
        severity,
        user_id: user_id.map(String::from),
        session_id: session_id.map(String::from),
        conversation_id: conversation_id.map(String::from),
        details: details.to_string(),
        ip_address: ip_address.map(String::from),
        timestamp,
        integrity_hash: None,
    };
    event.integrity_hash = Some(event.compute_integrity_hash());

    conn.execute(
        "INSERT INTO audit_events
         (event_type, severity, user_id, session_id, conversation_id, details, ip_address, timestamp, integrity_hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            event.event_type,
            event.severity.to_string(),
            event.user_id,
            event.session_id,
            event.conversation_id,
            event.details,
            event.ip_address,
            event.timestamp,
            event.integrity_hash,
        ],
    )?;

    event.id = conn.last_insert_rowid();
    Ok(event)
}

/// Determine whether audit logging is enabled for the current license tier.
///
/// Audit logging is a Team/Enterprise feature. On Free/Pro tiers the helper
/// returns false and no audit row is written. The result is read from the
/// same SQLite database that holds license state so the check stays local.
fn should_log_audit(conn: &Connection) -> bool {
    let tier: Result<String, rusqlite::Error> = conn.query_row(
        "SELECT tier FROM licenses_v2 ORDER BY id DESC LIMIT 1",
        [],
        |row| row.get(0),
    );
    match tier {
        Ok(t) => matches!(t.to_lowercase().as_str(), "team" | "enterprise"),
        Err(_) => false,
    }
}

/// Lightweight helper that constructs and inserts an audit event.
///
/// Errors are logged via `eprintln!` (which is redirected to the app log file
/// in release builds) and are never propagated, so a failure here cannot crash
/// a user-facing operation.
pub fn log_audit_event(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
) {
    if !should_log_audit(conn) {
        return;
    }
    if let Err(e) = insert_audit_event(
        conn,
        event_type,
        severity,
        user_id,
        session_id,
        conversation_id,
        details,
        None,
    ) {
        eprintln!("[AUDIT] Failed to log audit event '{}': {}", event_type, e);
    }
}

/// Convenience helper that opens the database at `db_path`, logs the event,
/// and silently closes the connection. Useful for call sites that do not
/// already hold a `Connection`.
pub fn log_audit_event_at_path(
    db_path: &std::path::Path,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
) {
    let Ok(conn) = Connection::open(db_path) else {
        return;
    };
    log_audit_event(
        &conn,
        event_type,
        severity,
        user_id,
        session_id,
        conversation_id,
        details,
    );
}

/// Compute a SHA-256 hex hash over the provided bytes.
fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

/// Escape a field value for RFC 4180-compatible CSV output.
///
/// Fields containing commas, quotes, or newlines are wrapped in double quotes,
/// and embedded quotes are doubled.
fn csv_escape(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn format_csv_row(event: &AuditEvent) -> String {
    let fields = [
        event.id.to_string(),
        csv_escape(&event.timestamp),
        csv_escape(&event.event_type),
        csv_escape(event.severity.as_str()),
        csv_escape(event.user_id.as_deref().unwrap_or("")),
        csv_escape(event.session_id.as_deref().unwrap_or("")),
        csv_escape(event.conversation_id.as_deref().unwrap_or("")),
        csv_escape(&event.details),
        csv_escape(event.ip_address.as_deref().unwrap_or("")),
        csv_escape(event.integrity_hash.as_deref().unwrap_or("")),
    ];
    fields.join(",")
}

/// Export audit events matching `filter` as an immutable JSON or CSV payload.
///
/// The function queries the database at `db_path`, serializes the matching
/// events, and appends an `export_integrity` SHA-256 hash so the export can be
/// verified later. Each event retains its own `integrity_hash` field.
///
/// # JSON format
/// A JSON object with an `events` array and a top-level `export_integrity`
/// hash computed over the canonical JSON string of the object before the hash
/// field is added.
///
/// # CSV format
/// A header row followed by one row per event, terminated by a trailer row
/// `export_integrity,<sha256>` where the hash is computed over the entire CSV
/// body (header + rows) before the trailer line is appended.
pub fn export_audit_events(
    db_path: &str,
    filter: AuditFilter,
    format: AuditExportFormat,
) -> Result<String, AppError> {
    let conn = Connection::open(db_path)?;
    let events = query_audit_events(&conn, Some(filter))?;

    match format {
        AuditExportFormat::Json => {
            let mut payload = serde_json::json!({ "events": events });
            let canonical = serde_json::to_string(&payload)?;
            let export_integrity = sha256_hex(canonical.as_bytes());
            if let Some(obj) = payload.as_object_mut() {
                obj.insert(
                    "export_integrity".to_string(),
                    serde_json::Value::String(export_integrity),
                );
            }
            Ok(serde_json::to_string(&payload)?)
        }
        AuditExportFormat::Csv => {
            let mut lines: Vec<String> = vec![
                "id,timestamp,event_type,severity,user_id,session_id,conversation_id,details,ip_address,integrity_hash".to_string(),
            ];
            for event in &events {
                lines.push(format_csv_row(event));
            }
            let body = lines.join("\n");
            let export_integrity = sha256_hex(body.as_bytes());
            Ok(format!("{}\nexport_integrity,{}\n", body, export_integrity))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Duration;

    fn in_memory_conn() -> Connection {
        Connection::open_in_memory().expect("in-memory db")
    }

    #[test]
    fn test_ensure_table_creates_schema() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_insert_and_query() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let event = insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user@example.com"),
            Some("session-1"),
            Some("conv-1"),
            "{\"message\":\"hello\"}",
            Some("127.0.0.1"),
        )
        .unwrap();

        assert_eq!(event.event_type, "agent_message");
        assert_eq!(event.severity, AuditSeverity::Info);
        assert!(event.integrity_hash.is_some());
        assert!(event.id > 0);

        let results = query_audit_events(&conn, None).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, event.id);
        assert_eq!(results[0].integrity_hash, event.integrity_hash);
    }

    #[test]
    fn test_query_returns_events_newest_first() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "first", None).unwrap();
        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "second", None).unwrap();
        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "third", None).unwrap();

        let results = query_audit_events(&conn, None).unwrap();
        assert_eq!(results.len(), 3);
        assert_eq!(results[0].details, "third");
        assert_eq!(results[1].details, "second");
        assert_eq!(results[2].details, "first");
    }

    #[test]
    fn test_filter_by_event_type() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "{}", None).unwrap();
        insert_audit_event(&conn, "tool_call", AuditSeverity::Info, None, None, None, "{}", None).unwrap();

        let filter = AuditFilter {
            event_type: Some("tool_call".to_string()),
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].event_type, "tool_call");
    }

    #[test]
    fn test_filter_by_severity() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "{}", None).unwrap();
        insert_audit_event(&conn, "agent_message", AuditSeverity::Warning, None, None, None, "{}", None).unwrap();

        let filter = AuditFilter {
            event_type: None,
            severity: Some(AuditSeverity::Warning),
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].severity, AuditSeverity::Warning);
    }

    #[test]
    fn test_filter_by_user_id() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user-a"),
            None,
            None,
            "{}",
            None,
        )
        .unwrap();
        insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user-b"),
            None,
            None,
            "{}",
            None,
        )
        .unwrap();

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: Some("user-a".to_string()),
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].user_id.as_deref(), Some("user-a"));
    }

    #[test]
    fn test_filter_by_timestamp_range() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let first = insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "first", None).unwrap();
        sleep(Duration::from_millis(20));
        let second = insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "second", None).unwrap();

        let to_filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: Some(first.timestamp.clone()),
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(to_filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, first.id);

        let from_filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: Some(second.timestamp.clone()),
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(from_filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, second.id);
    }

    #[test]
    fn test_pagination_limit_offset() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        for i in 0..5 {
            insert_audit_event(
                &conn,
                "agent_message",
                AuditSeverity::Info,
                None,
                None,
                None,
                &format!("event-{}", i),
                None,
            )
            .unwrap();
        }

        let page = |offset| AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: Some(2),
            offset: Some(offset),
        };

        let results = query_audit_events(&conn, Some(page(0))).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].details, "event-4");
        assert_eq!(results[1].details, "event-3");

        let results = query_audit_events(&conn, Some(page(2))).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].details, "event-2");
        assert_eq!(results[1].details, "event-1");

        let results = query_audit_events(&conn, Some(page(4))).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].details, "event-0");
    }

    #[test]
    fn test_integrity_verification() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let event = insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user@example.com"),
            Some("session-1"),
            Some("conv-1"),
            "{\"message\":\"hello\"}",
            Some("127.0.0.1"),
        )
        .unwrap();

        assert!(verify_integrity(&event));

        let mut tampered = event.clone();
        tampered.details = "{\"message\":\"tampered\"}".to_string();
        assert!(!verify_integrity(&tampered));

        let loaded = query_audit_events(&conn, None).unwrap();
        assert_eq!(loaded.len(), 1);
        assert!(verify_integrity(&loaded[0]));
    }

    #[test]
    fn test_severity_from_str() {
        assert_eq!(
            AuditSeverity::from_str("warning").unwrap(),
            AuditSeverity::Warning
        );
        assert!(AuditSeverity::from_str("unknown").is_err());
    }

    #[test]
    fn test_integrity_hash_changes_with_content() {
        let mut event = AuditEvent {
            id: 1,
            event_type: "agent_message".to_string(),
            severity: AuditSeverity::Info,
            user_id: None,
            session_id: None,
            conversation_id: None,
            details: "{\"a\":1}".to_string(),
            ip_address: None,
            timestamp: "2024-01-01T00:00:00Z".to_string(),
            integrity_hash: None,
        };

        let hash1 = event.compute_integrity_hash();
        event.details = "{\"a\":2}".to_string();
        let hash2 = event.compute_integrity_hash();

        assert_ne!(hash1, hash2);
    }

    fn temp_db_path() -> (String, tempfile::NamedTempFile) {
        let file = tempfile::NamedTempFile::new().expect("temp file");
        let path = file.path().to_string_lossy().to_string();
        (path, file)
    }

    fn seed_events(db_path: &str) {
        let conn = Connection::open(db_path).expect("open temp db");
        insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user@example.com"),
            Some("session-1"),
            Some("conv-1"),
            "{\"message\":\"hello\"}",
            Some("127.0.0.1"),
        )
        .unwrap();
        insert_audit_event(
            &conn,
            "tool_call",
            AuditSeverity::Warning,
            Some("user@example.com"),
            None,
            Some("conv-1"),
            "{\"tool\":\"read_file\"}",
            Some("192.168.1.1"),
        )
        .unwrap();
    }

    #[test]
    fn test_export_audit_events_json() {
        let (db_path, _file) = temp_db_path();
        seed_events(&db_path);

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let output = export_audit_events(&db_path, filter, AuditExportFormat::Json).unwrap();

        assert!(output.contains("\"events\""));
        assert!(output.contains("\"export_integrity\""));

        let parsed: serde_json::Value = serde_json::from_str(&output).unwrap();
        let events = parsed.get("events").unwrap().as_array().unwrap();
        assert_eq!(events.len(), 2);

        let export_hash = parsed
            .get("export_integrity")
            .unwrap()
            .as_str()
            .unwrap();
        assert_eq!(export_hash.len(), 64);
        assert!(events[0].get("integrity_hash").unwrap().as_str().is_some());
    }

    #[test]
    fn test_export_audit_events_csv() {
        let (db_path, _file) = temp_db_path();
        seed_events(&db_path);

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let output = export_audit_events(&db_path, filter, AuditExportFormat::Csv).unwrap();

        let header = "id,timestamp,event_type,severity,user_id,session_id,conversation_id,details,ip_address,integrity_hash";
        assert!(output.starts_with(header));
        assert!(output.contains("agent_message"));
        assert!(output.contains("tool_call"));
        assert!(output.contains("127.0.0.1"));
        assert!(output.contains("192.168.1.1"));
        assert!(output.contains("\nexport_integrity,"));

        let lines: Vec<&str> = output.trim_end().split('\n').collect();
        let trailer = lines.last().unwrap();
        assert!(trailer.starts_with("export_integrity,"));
        let hash = trailer.strip_prefix("export_integrity,").unwrap();
        assert_eq!(hash.len(), 64);
    }

    #[test]
    fn test_export_audit_events_deterministic() {
        let (db_path, _file) = temp_db_path();
        seed_events(&db_path);

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let json1 = export_audit_events(&db_path, filter.clone(), AuditExportFormat::Json).unwrap();
        let json2 = export_audit_events(&db_path, filter.clone(), AuditExportFormat::Json).unwrap();
        assert_eq!(json1, json2);

        let csv1 = export_audit_events(&db_path, filter.clone(), AuditExportFormat::Csv).unwrap();
        let csv2 = export_audit_events(&db_path, filter, AuditExportFormat::Csv).unwrap();
        assert_eq!(csv1, csv2);
    }
}
