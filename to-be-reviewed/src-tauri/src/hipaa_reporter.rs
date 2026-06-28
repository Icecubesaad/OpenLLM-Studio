use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
pub struct HIPAAReport {
    pub generated_at: i64,
    pub report_type: &'static str,
    pub sections: Vec<HIPAASection>,
}

#[derive(Debug, Serialize)]
pub struct HIPAASection {
    pub title: &'static str,
    pub entries: Vec<serde_json::Value>,
}

pub struct HIPAAReporter;

impl HIPAAReporter {
    pub fn new() -> Self {
        Self
    }

    /// Generate a HIPAA audit report for compliance purposes.
    /// Tracks every user action, data access, and system event.
    pub fn generate_report(db_path: &Path) -> Result<Vec<u8>, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;

        let sections = vec![
            HIPAASection {
                title: "User Activity Log",
                entries: Self::query_json(
                    &conn,
                    "SELECT event_type, user_id, details, timestamp FROM audit_events ORDER BY timestamp DESC LIMIT 1000",
                ),
            },
            HIPAASection {
                title: "Agent Session Access",
                entries: Self::query_json(
                    &conn,
                    "SELECT id, title, model_name, workspace_root, created_at, updated_at FROM agent_sessions ORDER BY created_at DESC",
                ),
            },
            HIPAASection {
                title: "Conversation History",
                entries: Self::query_json(
                    &conn,
                    "SELECT c.id, c.title, c.created_at, COUNT(m.id) as message_count
                     FROM conversations c LEFT JOIN messages m ON c.id = m.conversation_id
                     GROUP BY c.id ORDER BY c.created_at DESC",
                ),
            },
            HIPAASection {
                title: "Model Access Log",
                entries: Self::query_json(
                    &conn,
                    "SELECT model_name, COUNT(*) as use_count, MIN(created_at) as first_used, MAX(created_at) as last_used
                     FROM agent_sessions GROUP BY model_name ORDER BY use_count DESC",
                ),
            },
        ];

        let report = HIPAAReport {
            generated_at: chrono::Utc::now().timestamp(),
            report_type: "HIPAA Audit Report",
            sections,
        };

        serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialization error: {e}"))
    }

    fn query_json(conn: &Connection, query: &str) -> Vec<serde_json::Value> {
        let mut stmt = match conn.prepare(query) {
            Ok(s) => s,
            Err(_) => return vec![],
        };

        let col_count = stmt.column_count();
        let col_names: Vec<String> = (0..col_count)
            .map(|i| stmt.column_name(i).unwrap_or("").to_string())
            .collect();

        stmt.query_map([], |row| {
            let mut map = serde_json::Map::new();
            for i in 0..col_count {
                let name = &col_names[i];
                // Try integer first, then string
                if let Ok(val) = row.get::<_, i64>(i) {
                    map.insert(name.clone(), serde_json::Value::Number(val.into()));
                } else if let Ok(val) = row.get::<_, f64>(i) {
                    if let Some(n) = serde_json::Number::from_f64(val) {
                        map.insert(name.clone(), serde_json::Value::Number(n));
                    }
                } else {
                    let val: String = row.get::<_, String>(i).unwrap_or_default();
                    map.insert(name.clone(), serde_json::Value::String(val));
                }
            }
            Ok(serde_json::Value::Object(map))
        })
        .ok()
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
    }
}
