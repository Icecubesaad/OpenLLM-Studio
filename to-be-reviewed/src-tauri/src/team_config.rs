use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamConfig {
    pub host: Option<String>,
    pub token: Option<String>,
    pub team_id: Option<String>,
    pub admin_email: Option<String>,

    /// Settings enforced by the team admin (pushed from admin dashboard).
    #[serde(default)]
    pub enforcement: TeamEnforcement,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamEnforcement {
    /// List of features to disable for team members (e.g. ["cloud_providers"])
    #[serde(default)]
    pub disabled_features: Vec<String>,

    /// Model host machine LAN IP:port
    #[serde(default)]
    pub model_host: Option<String>,

    /// Whether to force local-only mode
    #[serde(default)]
    pub force_local_only: bool,
}

impl Default for TeamEnforcement {
    fn default() -> Self {
        Self {
            disabled_features: vec![],
            model_host: None,
            force_local_only: false,
        }
    }
}

impl Default for TeamConfig {
    fn default() -> Self {
        Self {
            host: None,
            token: None,
            team_id: None,
            admin_email: None,
            enforcement: TeamEnforcement::default(),
        }
    }
}

pub struct TeamConfigManager;

impl TeamConfigManager {
    pub fn new() -> Self {
        Self
    }

    /// Export team config to JSON byte vector.
    pub fn export_config() -> Result<Vec<u8>, String> {
        let config = TeamConfig::default();
        serde_json::to_vec_pretty(&config).map_err(|e| format!("Serialization error: {e}"))
    }

    /// Import team config from JSON byte vector.
    pub fn import_config(data: &[u8]) -> Result<TeamConfig, String> {
        serde_json::from_slice(data).map_err(|e| format!("Deserialization error: {e}"))
    }

    /// Save team config to the SQLite database.
    pub fn save_to_db(db_path: &Path, config: &TeamConfig) -> Result<(), String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let json = serde_json::to_string(config).map_err(|e| format!("Serialization error: {e}"))?;
        conn.execute(
            "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_config', ?1, ?2)",
            rusqlite::params![json, chrono::Utc::now().timestamp()],
        )
        .map_err(|e| format!("DB error: {e}"))?;
        Ok(())
    }

    /// Load team config from the SQLite database.
    pub fn load_from_db(db_path: &Path) -> Result<TeamConfig, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let json: String = conn
            .query_row(
                "SELECT value FROM enterprise_config WHERE key = 'team_config' ORDER BY applied_at DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .map_err(|_| "No team config found".to_string())?;
        serde_json::from_str(&json).map_err(|e| format!("Deserialization error: {e}"))
    }
}
