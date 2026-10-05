//! Evidence behind the GDPR and HIPAA report downloads: real counts and
//! settings read from this device's database, not static claims.

use crate::audit_logger::{self, AuditFilter};
use chrono::{DateTime, Utc};
use rusqlite::Connection;
use serde_json::{json, Map, Value};

const DISCLAIMER: &str =
    "Evidence summary generated from this device's records. It is not a compliance certification or legal advice.";

const INVENTORY_TABLES: &[&str] = &[
    "conversations",
    "messages",
    "agent_sessions",
    "agent_messages",
    "saved_agent_sessions",
    "projects",
    "prompts",
    "team_members",
    "audit_events",
];

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

/// Row counts for every table that holds personal or operational data.
pub fn data_inventory(conn: &Connection) -> Value {
    let mut out = Map::new();
    for table in INVENTORY_TABLES {
        if table_exists(conn, table) {
            let n: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap_or(0);
            out.insert((*table).to_string(), json!(n));
        }
    }
    Value::Object(out)
}

/// Team roster by role and status.
pub fn roster_summary(conn: &Connection) -> Value {
    let mut out = Map::new();
    if !table_exists(conn, "team_members") {
        return Value::Object(out);
    }
    if let Ok(mut stmt) = conn.prepare("SELECT role, status, COUNT(*) FROM team_members GROUP BY role, status") {
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)));
        if let Ok(rows) = rows {
            for (role, status, n) in rows.flatten() {
                out.insert(format!("{role}:{status}"), json!(n));
            }
        }
    }
    Value::Object(out)
}

fn rfc3339_from_unix(ts: i64) -> Option<String> {
    DateTime::<Utc>::from_timestamp(ts, 0).map(|d| d.to_rfc3339())
}

/// Counts, spread and tamper check over the audit trail in a period.
pub fn audit_stats(conn: &Connection, from_ts: Option<i64>, to_ts: Option<i64>) -> Value {
    let filter = AuditFilter {
        from_timestamp: from_ts.and_then(rfc3339_from_unix),
        to_timestamp: to_ts.and_then(rfc3339_from_unix),
        limit: Some(1_000_000),
        ..Default::default()
    };
    let events = match audit_logger::query_audit_events(conn, Some(filter)) {
        Ok(e) => e,
        Err(e) => return json!({ "error": format!("Audit trail could not be read: {e}") }),
    };
    let mut by_severity: Map<String, Value> = Map::new();
    let mut by_type: std::collections::BTreeMap<String, i64> = Default::default();
    let mut failed_integrity = 0;
    for ev in &events {
        let sev = ev.severity.to_string();
        let n = by_severity.get(&sev).and_then(|v| v.as_i64()).unwrap_or(0) + 1;
        by_severity.insert(sev, json!(n));
        *by_type.entry(ev.event_type.clone()).or_default() += 1;
        if !audit_logger::verify_integrity(ev) {
            failed_integrity += 1;
        }
    }
    json!({
        "events": events.len(),
        "by_severity": by_severity,
        "by_type": by_type,
        "earliest": events.last().map(|e| e.timestamp.clone()),
        "latest": events.first().map(|e| e.timestamp.clone()),
        "integrity": {
            "checked": events.len(),
            "failed": failed_integrity,
            "method": "SHA-256 over each event's fields, compared with the stored hash",
        },
    })
}

pub fn gdpr_report(db_path: &std::path::Path) -> Result<Value, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let residency = crate::it_admin::get_data_residency_config(db_path).ok();
    Ok(json!({
        "type": "GDPR Compliance Report",
        "generated_at": Utc::now().to_rfc3339(),
        "disclaimer": DISCLAIMER,
        "data_location": "A local SQLite database on this device",
        "data_inventory": data_inventory(&conn),
        "data_residency": residency.map(|r| json!({
            "air_gapped": r.air_gapped,
            "offline_mode": r.offline_mode,
            "data_region": r.data_region,
            "residency_requirement": r.residency_requirement,
        })),
        "team_roster": roster_summary(&conn),
        "subject_rights": {
            "access_and_portability": "export_user_data returns conversations, agent sessions, settings and audit events as JSON",
            "erasure": "erase_user_data removes conversations, sessions, projects, prompts and the team roster; the audit trail is kept and the erasure itself is logged",
        },
        "audit_trail": audit_stats(&conn, None, None),
    }))
}

pub fn hipaa_report(db_path: &std::path::Path, from_ts: Option<i64>, to_ts: Option<i64>) -> Result<Value, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    Ok(json!({
        "type": "HIPAA Compliance Report",
        "generated_at": Utc::now().to_rfc3339(),
        "disclaimer": DISCLAIMER,
        "period": {
            "from": from_ts.and_then(rfc3339_from_unix),
            "to": to_ts.and_then(rfc3339_from_unix),
        },
        "audit_controls": audit_stats(&conn, from_ts, to_ts),
        "access_control": {
            "roster": roster_summary(&conn),
            "roles": "admin, member, viewer; only admins manage seats and roles",
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    fn seeded() -> NamedTempFile {
        let tmp = NamedTempFile::new().unwrap();
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversations (id TEXT);
             INSERT INTO conversations VALUES ('a'), ('b');
             CREATE TABLE team_members (id TEXT, email TEXT, name TEXT, role TEXT, status TEXT, invite_token TEXT, joined_at TEXT, last_active TEXT);
             INSERT INTO team_members VALUES ('1','a@x.co','A','admin','active',NULL,'2024-01-01T00:00:00Z',NULL),
                                              ('2','b@x.co','B','member','invited','t','2024-01-01T00:00:00Z',NULL);",
        )
        .unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        audit_logger::log_audit_event(&conn, "login", audit_logger::AuditSeverity::Info, Some("u1"), None, None, "ok");
        audit_logger::log_audit_event(&conn, "tool_call", audit_logger::AuditSeverity::Warning, Some("u1"), None, None, "rm");
        tmp
    }

    #[test]
    fn gdpr_report_contains_real_counts_not_static_claims() {
        let tmp = seeded();
        let report = gdpr_report(tmp.path()).unwrap();
        assert_eq!(report["data_inventory"]["conversations"], 2);
        assert_eq!(report["data_inventory"]["audit_events"], 2);
        assert_eq!(report["team_roster"]["admin:active"], 1);
        assert_eq!(report["audit_trail"]["events"], 2);
        assert_eq!(report["audit_trail"]["integrity"]["failed"], 0);
        assert!(report["disclaimer"].as_str().unwrap().contains("not a compliance certification"));
    }

    #[test]
    fn hipaa_report_flags_a_tampered_audit_event() {
        let tmp = seeded();
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute("UPDATE audit_events SET details = 'edited' WHERE event_type = 'tool_call'", []).unwrap();
        let report = hipaa_report(tmp.path(), None, None).unwrap();
        assert_eq!(report["audit_controls"]["integrity"]["failed"], 1);
        assert_eq!(report["audit_controls"]["by_severity"]["warning"], 1);
    }

    #[test]
    fn period_filters_the_audit_trail() {
        let tmp = seeded();
        let future = Utc::now().timestamp() + 86_400;
        let report = hipaa_report(tmp.path(), Some(future), None).unwrap();
        assert_eq!(report["audit_controls"]["events"], 0);
    }
}
