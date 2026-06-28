use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
pub struct GDPRReport {
    pub generated_at: i64,
    pub sections: Vec<GDPRSection>,
}

#[derive(Debug, Serialize)]
pub struct GDPRSection {
    pub name: &'static str,
    pub data: serde_json::Value,
}

pub struct GDPRReporter;

impl GDPRReporter {
    pub fn new() -> Self {
        Self
    }

    /// Generate a GDPR data export from all user data stored by OpenLLM Studio.
    pub fn generate_report(db_path: &Path) -> Result<Vec<u8>, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;

        let sections = vec![
            GDPRSection {
                name: "conversations",
                data: Self::export_table_json(&conn, "SELECT id, title, created_at, updated_at FROM conversations"),
            },
            GDPRSection {
                name: "messages",
                data: Self::export_table_json(&conn, "SELECT id, conversation_id, role, content, created_at FROM messages"),
            },
            GDPRSection {
                name: "agent_sessions",
                data: Self::export_table_json(&conn, "SELECT id, title, model_name, workspace_root, created_at, updated_at FROM agent_sessions"),
            },
            GDPRSection {
                name: "agent_messages",
                data: Self::export_table_json(&conn, "SELECT id, session_id, role, content, created_at FROM agent_messages"),
            },
            GDPRSection {
                name: "optimization_settings",
                data: Self::export_table_json(&conn, "SELECT * FROM optimization_settings"),
            },
            GDPRSection {
                name: "audit_events",
                data: Self::export_table_json(&conn, "SELECT event_type, user_id, details, timestamp FROM audit_events"),
            },
            GDPRSection {
                name: "licenses",
                data: Self::export_table_json(&conn, "SELECT tier, email, activated_at, expires_at FROM licenses_v2"),
            },
        ];

        // Try to write to a known location for user access
        let report = GDPRReport {
            generated_at: chrono::Utc::now().timestamp(),
            sections,
        };

        serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialization error: {e}"))
    }

    fn export_table_json(conn: &Connection, query: &str) -> serde_json::Value {
        let mut stmt = match conn.prepare(query) {
            Ok(s) => s,
            Err(_) => return serde_json::Value::Null,
        };

        let col_count = stmt.column_count();
        let col_names: Vec<String> = (0..col_count)
            .map(|i| stmt.column_name(i).unwrap_or("").to_string())
            .collect();

        let rows: Vec<serde_json::Value> = stmt
            .query_map([], |row| {
                let mut map = serde_json::Map::new();
                for i in 0..col_count {
                    let name = &col_names[i];
                    let val: String = row.get::<_, String>(i).unwrap_or_default();
                    map.insert(name.clone(), serde_json::Value::String(val));
                }
                Ok(serde_json::Value::Object(map))
            })
            .ok()
            .map(|iter| iter.filter_map(|r| r.ok()).collect())
            .unwrap_or_default();

        serde_json::Value::Array(rows)
    }
}
