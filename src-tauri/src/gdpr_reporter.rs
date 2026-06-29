use crate::compliance::{AccessControlReport, DataResidencyReport};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Serialize, Deserialize)]
pub struct GdprReport {
    pub report_type: String,
    pub generated_at: i64,
    pub machine_id: String,
    pub data_summary: GdprDataSummary,
    pub access_control: Option<AccessControlReport>,
    pub data_residency: Option<DataResidencyReport>,
    pub data_categories: Vec<DataCategory>,
    pub retention_policy: String,
    pub user_rights_summary: UserRightsSummary,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GdprDataSummary {
    pub conversations: i64,
    pub messages: i64,
    pub agent_sessions: i64,
    pub shared_sessions: i64,
    pub prompts: i64,
    pub audit_events: i64,
    pub models_installed: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DataCategory {
    pub name: String,
    pub description: String,
    pub legal_basis: String,
    pub retention_days: u32,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UserRightsSummary {
    pub right_to_access: bool,
    pub right_to_erasure: bool,
    pub right_to_portability: bool,
    pub right_to_rectification: bool,
    pub automated_decision_making: bool,
}

pub struct GdprReporter;

impl GdprReporter {
    /// Generate a comprehensive GDPR report.
    pub fn generate(db_path: &Path, machine_id: &str) -> Result<GdprReport, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let data_summary = Self::collect_data_summary(&conn)?;
        Ok(GdprReport {
            report_type: "GDPR Data Protection Report".to_string(),
            generated_at: chrono::Utc::now().timestamp(),
            machine_id: machine_id.to_string(),
            data_summary,
            access_control: None,
            data_residency: None,
            data_categories: Self::data_categories(),
            retention_policy: "Data is retained locally on the user's machine. No data is transmitted to external servers.".to_string(),
            user_rights_summary: UserRightsSummary {
                right_to_access: true,
                right_to_erasure: true,
                right_to_portability: true,
                right_to_rectification: true,
                automated_decision_making: false,
            },
        })
    }

    /// Export all user data as a JSON bundle (right to data portability).
    pub fn export_user_data(db_path: &Path, user_id: &str) -> Result<String, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let conversations: Vec<serde_json::Value> = {
            let mut stmt = conn.prepare("SELECT id, model_name, title, created_at, updated_at FROM conversations")
                .map_err(|e| format!("Query error: {e}"))?;
            stmt.query_map([], |row| {
                Ok(serde_json::json!({
                    "id": row.get::<_, String>(0)?,
                    "model_name": row.get::<_, String>(1)?,
                    "title": row.get::<_, String>(2)?,
                    "created_at": row.get::<_, String>(3)?,
                    "updated_at": row.get::<_, String>(4)?,
                }))
            }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default()
        };
        let agent_sessions: Vec<serde_json::Value> = {
            let mut stmt = conn.prepare("SELECT id, title, model_name, workspace_root, created_at, updated_at FROM agent_sessions")
                .map_err(|e| format!("Query error: {e}"))?;
            stmt.query_map([], |row| {
                Ok(serde_json::json!({
                    "id": row.get::<_, String>(0)?,
                    "title": row.get::<_, String>(1)?,
                    "model_name": row.get::<_, String>(2)?,
                    "workspace_root": row.get::<_, String>(3)?,
                    "created_at": row.get::<_, String>(4)?,
                    "updated_at": row.get::<_, String>(5)?,
                }))
            }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default()
        };
        let export = serde_json::json!({
            "export_type": "GDPR Data Portability Export",
            "user_id": user_id,
            "exported_at": chrono::Utc::now().timestamp(),
            "conversations": conversations,
            "agent_sessions": agent_sessions,
        });
        serde_json::to_string_pretty(&export).map_err(|e| format!("Serialize error: {e}"))
    }

    /// Erase all user data (right to erasure).
    pub fn erase_user_data(db_path: &Path) -> Result<(), String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        conn.execute_batch(
            "DELETE FROM messages;
             DELETE FROM conversations;
             DELETE FROM agent_messages;
             DELETE FROM agent_sessions;
             DELETE FROM shared_sessions;
             DELETE FROM prompt_library;
             DELETE FROM audit_events;"
        ).map_err(|e| format!("Erase error: {e}"))?;
        Ok(())
    }

    fn collect_data_summary(conn: &Connection) -> Result<GdprDataSummary, String> {
        let count = |sql: &str| -> i64 {
            conn.query_row(sql, [], |row| row.get(0)).unwrap_or(0)
        };
        // Count installed models by scanning the model root directory for .gguf files.
        // Falls back to 0 if the directory is missing or unreadable.
        let models_dir = std::path::PathBuf::from(std::env::var("OPENLLM_MODEL_ROOT").unwrap_or_default());
        let models_installed: i64 = if models_dir.is_dir() {
            std::fs::read_dir(&models_dir)
                .map(|d| {
                    d.filter_map(|e| e.ok())
                        .filter(|e| e.path().extension().map(|x| x == "gguf").unwrap_or(false))
                        .count() as i64
                })
                .unwrap_or(0)
        } else {
            0
        };
        Ok(GdprDataSummary {
            conversations: count("SELECT COUNT(*) FROM conversations"),
            messages: count("SELECT COUNT(*) FROM messages"),
            agent_sessions: count("SELECT COUNT(*) FROM agent_sessions"),
            shared_sessions: count("SELECT COUNT(*) FROM shared_sessions"),
            prompts: count("SELECT COUNT(*) FROM prompt_library"),
            audit_events: count("SELECT COUNT(*) FROM audit_events"),
            models_installed,
        })
    }

    fn data_categories() -> Vec<DataCategory> {
        vec![
            DataCategory {
                name: "Conversation History".to_string(),
                description: "User-initiated chat conversations with AI models".to_string(),
                legal_basis: "Legitimate interest — user-requested service".to_string(),
                retention_days: 365,
            },
            DataCategory {
                name: "Agent Sessions".to_string(),
                description: "Coding agent session history and workspace context".to_string(),
                legal_basis: "Legitimate interest — user-requested service".to_string(),
                retention_days: 365,
            },
            DataCategory {
                name: "Prompt Library".to_string(),
                description: "User-created prompt templates".to_string(),
                legal_basis: "Legitimate interest — user-requested service".to_string(),
                retention_days: 0, // no expiry
            },
            DataCategory {
                name: "Audit Events".to_string(),
                description: "System action log for compliance and security".to_string(),
                legal_basis: "Legal obligation — compliance requirements".to_string(),
                retention_days: 730,
            },
        ]
    }
}

/// Render a GDPR report as a PDF.
pub fn render_gdpr_pdf(report: &GdprReport) -> Result<Vec<u8>, String> {
    // Build a simple PDF document using lopdf (already in Cargo.toml)
    use lopdf::{dictionary, Document, Object, Stream};
    let content = format!(
        "BT /F1 14 Tf 50 750 Td (GDPR Data Protection Report) Tj ET\n\
         BT /F1 10 Tf 50 720 Td (Generated: {}) Tj ET\n\
         BT /F1 10 Tf 50 700 Td (Machine ID: {}) Tj ET\n\
         BT /F1 12 Tf 50 670 Td (Data Summary) Tj ET\n\
         BT /F1 10 Tf 50 650 Td (Conversations: {}) Tj ET\n\
         BT /F1 10 Tf 50 635 Td (Messages: {}) Tj ET\n\
         BT /F1 10 Tf 50 620 Td (Agent Sessions: {}) Tj ET\n\
         BT /F1 10 Tf 50 605 Td (Shared Sessions: {}) Tj ET\n\
         BT /F1 10 Tf 50 590 Td (Prompts: {}) Tj ET\n\
         BT /F1 10 Tf 50 575 Td (Audit Events: {}) Tj ET\n\
         BT /F1 10 Tf 50 560 Td (Models Installed: {}) Tj ET\n\
         BT /F1 12 Tf 50 530 Td (User Rights) Tj ET\n\
         BT /F1 10 Tf 50 510 Td (Right to Access: Yes | Right to Erasure: Yes | Right to Portability: Yes) Tj ET\n\
         BT /F1 10 Tf 50 495 Td (Automated Decision Making: No) Tj ET\n\
         BT /F1 12 Tf 50 465 Td (Retention Policy) Tj ET\n\
         BT /F1 10 Tf 50 445 Td ({}) Tj ET",
        chrono::DateTime::from_timestamp(report.generated_at, 0)
            .map(|dt| dt.to_rfc3339()).unwrap_or_default(),
        report.machine_id,
        report.data_summary.conversations,
        report.data_summary.messages,
        report.data_summary.agent_sessions,
        report.data_summary.shared_sessions,
        report.data_summary.prompts,
        report.data_summary.audit_events,
        report.data_summary.models_installed,
        report.retention_policy,
    );
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let resources_id = doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font_id } });
    let content_id = doc.add_object(Stream::new(dictionary! { "Length" => content.len() as i64 }, content.into_bytes()));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id,
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Contents" => content_id, "Resources" => resources_id,
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
        "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1,
    }));
    let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.insert("Root".to_string(), catalog_id);
    doc.compress();
    let mut buf = Vec::new();
    doc.save_to(&mut buf).map_err(|e| format!("PDF save error: {e}"))?;
    Ok(buf)
}
