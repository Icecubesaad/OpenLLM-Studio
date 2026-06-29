use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// IT deployment configuration applied via JSON file at install time.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeploymentConfig {
    pub license_key: Option<String>,
    pub model_paths: Vec<String>,
    pub disabled_features: Vec<String>,
    pub sso_config: Option<crate::sso::SsoConfig>,
    pub proxy_settings: Option<ProxyConfig>,
    pub auto_update: AutoUpdateConfig,
    pub air_gap: bool,
    pub allowed_domains: Vec<String>,
    pub seat_limit: Option<u32>,
    pub organization_name: Option<String>,
}

/// Proxy configuration for environments with network restrictions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyConfig {
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub no_proxy: Vec<String>,
    pub proxy_auth: Option<ProxyAuth>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyAuth {
    pub username: String,
    pub password: String,
}

/// Auto-update control for IT-managed deployments.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoUpdateConfig {
    pub enabled: bool,
    pub update_channel: String, // "stable", "beta", "nightly"
    pub check_interval_hours: u32,
    pub require_admin_approval: bool,
}

impl Default for AutoUpdateConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            update_channel: "stable".to_string(),
            check_interval_hours: 24,
            require_admin_approval: false,
        }
    }
}

impl Default for DeploymentConfig {
    fn default() -> Self {
        Self {
            license_key: None,
            model_paths: vec![],
            disabled_features: vec![],
            sso_config: None,
            proxy_settings: None,
            auto_update: AutoUpdateConfig::default(),
            air_gap: false,
            allowed_domains: vec![],
            seat_limit: None,
            organization_name: None,
        }
    }
}

/// Apply a deployment configuration from a JSON file.
/// Called during silent install or MDM push.
pub fn apply_deployment_config(db_path: &Path, config: &DeploymentConfig) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    // Ensure config table exists
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS deployment_config (
            id INTEGER PRIMARY KEY,
            config_json TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS auto_update_config (
            id INTEGER PRIMARY KEY,
            enabled INTEGER NOT NULL DEFAULT 1,
            update_channel TEXT NOT NULL DEFAULT 'stable',
            check_interval_hours INTEGER NOT NULL DEFAULT 24,
            require_admin_approval INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS proxy_config (
            id INTEGER PRIMARY KEY,
            http_proxy TEXT,
            https_proxy TEXT,
            no_proxy TEXT,
            proxy_username TEXT,
            proxy_password TEXT
        );"
    ).map_err(|e| format!("DB error: {e}"))?;

    // Store deployment config
    let json = serde_json::to_string(config).map_err(|e| format!("Serialize error: {e}"))?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT OR REPLACE INTO deployment_config (id, config_json, applied_at) VALUES (1, ?1, ?2)",
        rusqlite::params![json, now],
    ).map_err(|e| format!("DB error: {e}"))?;

    // Store auto-update config
    conn.execute(
        "INSERT OR REPLACE INTO auto_update_config (id, enabled, update_channel, check_interval_hours, require_admin_approval)
         VALUES (1, ?1, ?2, ?3, ?4)",
        rusqlite::params![
            config.auto_update.enabled as i32,
            config.auto_update.update_channel,
            config.auto_update.check_interval_hours as i32,
            config.auto_update.require_admin_approval as i32,
        ],
    ).map_err(|e| format!("DB error: {e}"))?;

    // Store proxy config if provided
    if let Some(ref proxy) = config.proxy_settings {
        let no_proxy = proxy.no_proxy.join(",");
        conn.execute(
            "INSERT OR REPLACE INTO proxy_config (id, http_proxy, https_proxy, no_proxy, proxy_username, proxy_password)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![proxy.http_proxy, proxy.https_proxy, no_proxy, proxy.proxy_auth.as_ref().map(|a| a.username.clone()), proxy.proxy_auth.as_ref().map(|a| a.password.clone())],
        ).map_err(|e| format!("DB error: {e}"))?;
    }

    Ok(())
}

/// Load the current deployment configuration.
pub fn load_deployment_config(db_path: &Path) -> Result<DeploymentConfig, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let json: String = conn.query_row(
        "SELECT config_json FROM deployment_config WHERE id = 1",
        [],
        |row| row.get(0),
    ).map_err(|_| "No deployment config found".to_string())?;
    serde_json::from_str(&json).map_err(|e| format!("Deserialize error: {e}"))
}

/// Get auto-update configuration.
pub fn get_auto_update_config(db_path: &Path) -> Result<AutoUpdateConfig, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let result = conn.query_row(
        "SELECT enabled, update_channel, check_interval_hours, require_admin_approval FROM auto_update_config WHERE id = 1",
        [],
        |row| Ok(AutoUpdateConfig {
            enabled: row.get::<_, i32>(0)? != 0,
            update_channel: row.get(1)?,
            check_interval_hours: row.get::<_, i32>(2)? as u32,
            require_admin_approval: row.get::<_, i32>(3)? != 0,
        }),
    );
    match result {
        Ok(c) => Ok(c),
        Err(_) => Ok(AutoUpdateConfig::default()),
    }
}

/// Set auto-update configuration.
pub fn set_auto_update_config(db_path: &Path, config: &AutoUpdateConfig) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS auto_update_config (
            id INTEGER PRIMARY KEY,
            enabled INTEGER NOT NULL DEFAULT 1,
            update_channel TEXT NOT NULL DEFAULT 'stable',
            check_interval_hours INTEGER NOT NULL DEFAULT 24,
            require_admin_approval INTEGER NOT NULL DEFAULT 0
        );"
    ).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO auto_update_config (id, enabled, update_channel, check_interval_hours, require_admin_approval)
         VALUES (1, ?1, ?2, ?3, ?4)",
        rusqlite::params![config.enabled as i32, config.update_channel, config.check_interval_hours as i32, config.require_admin_approval as i32],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Get proxy configuration.
pub fn get_proxy_config(db_path: &Path) -> Result<Option<ProxyConfig>, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let result = conn.query_row(
        "SELECT http_proxy, https_proxy, no_proxy, proxy_username, proxy_password FROM proxy_config WHERE id = 1",
        [],
        |row| {
            let http: Option<String> = row.get(0)?;
            let https: Option<String> = row.get(1)?;
            let no_proxy_str: Option<String> = row.get(2)?;
            let user: Option<String> = row.get(3)?;
            let pass: Option<String> = row.get(4)?;
            if http.is_none() && https.is_none() && no_proxy_str.is_none() {
                return Ok(None);
            }
            Ok(Some(ProxyConfig {
                http_proxy: http,
                https_proxy: https,
                no_proxy: no_proxy_str.map(|s| s.split(',').map(|x| x.to_string()).collect()).unwrap_or_default(),
                proxy_auth: match (user, pass) {
                    (Some(u), Some(p)) => Some(ProxyAuth { username: u, password: p }),
                    _ => None,
                },
            }))
        },
    );
    match result {
        Ok(c) => Ok(c),
        Err(_) => Ok(None),
    }
}

/// Generate a Windows Group Policy (GPO) ADMX/ADML template.
/// This is XML-based and can be imported into Active Directory.
pub fn generate_gpo_template() -> String {
    // ADMX template for OpenLLM Studio IT-managed settings
    format!(r#"<?xml version="1.0" encoding="utf-8"?>
<policyDefinitions xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  revision="1.0"
                  schemaVersion="1.0">
  <policyNamespaces>
    <target prefix="openllm" namespace="OpenLLM.Policies.1.0" />
  </policyNamespaces>
  <supersededAdm path="" />
  <resources minRequiredRevision="1.0" />
  <categories>
    <category name="OpenLLMStudio" displayName="$(string.OpenLLMStudio)">
      <parentCategory ref="Applications" />
    </category>
  </categories>
  <policies>
    <policy name="DisableTelemetry" class="User"
            displayName="$(string.DisableTelemetry)"
            explainText="$(string.DisableTelemetryExplain)"
            key="SOFTWARE\Policies\OpenLLMStudio"
            valueName="DisableTelemetry">
      <parentCategory ref="OpenLLMStudio" />
      <supportedOn ref="WINDOWS:SUPPORTED_Windows10" />
      <enabledValue>
        <decimal value="1" />
      </enabledValue>
      <disabledValue>
        <decimal value="0" />
      </disabledValue>
    </policy>
    <policy name="DisableAutoUpdate" class="User"
            displayName="$(string.DisableAutoUpdate)"
            explainText="$(string.DisableAutoUpdateExplain)"
            key="SOFTWARE\Policies\OpenLLMStudio"
            valueName="DisableAutoUpdate">
      <parentCategory ref="OpenLLMStudio" />
      <supportedOn ref="WINDOWS:SUPPORTED_Windows10" />
      <enabledValue>
        <decimal value="1" />
      </enabledValue>
      <disabledValue>
        <decimal value="0" />
      </disabledValue>
    </policy>
    <policy name="SetModelPath" class="Machine"
            displayName="$(string.SetModelPath)"
            explainText="$(string.SetModelPathExplain)"
            key="SOFTWARE\Policies\OpenLLMStudio"
            valueName="ModelPath">
      <parentCategory ref="OpenLLMStudio" />
      <supportedOn ref="WINDOWS:SUPPORTED_Windows10" />
      <elements>
        <text id="ModelPath" valueName="ModelPath" />
      </elements>
    </policy>
    <policy name="EnforceAirGap" class="Machine"
            displayName="$(string.EnforceAirGap)"
            explainText="$(string.EnforceAirGapExplain)"
            key="SOFTWARE\Policies\OpenLLMStudio"
            valueName="EnforceAirGap">
      <parentCategory ref="OpenLLMStudio" />
      <supportedOn ref="WINDOWS:SUPPORTED_Windows10" />
      <enabledValue>
        <decimal value="1" />
      </enabledValue>
      <disabledValue>
        <decimal value="0" />
      </disabledValue>
    </policy>
  </policies>
</policyDefinitions>"#)
}

/// Generate usage reporting summary for IT admins.
#[derive(Debug, Serialize, Deserialize)]
pub struct ItUsageReport {
    pub generated_at: i64,
    pub machine_id: String,
    pub total_sessions: i64,
    pub total_messages: i64,
    pub models_used: Vec<String>,
    pub active_features: Vec<String>,
    pub license_tier: String,
    pub disk_usage_mb: f64,
}

pub fn generate_it_usage_report(db_path: &Path, license_tier: &str) -> Result<ItUsageReport, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let total_sessions: i64 = conn.query_row(
        "SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0)
    ).unwrap_or(0);
    let total_messages: i64 = conn.query_row(
        "SELECT COUNT(*) FROM messages", [], |row| row.get(0)
    ).unwrap_or(0);
    let mut stmt = conn.prepare(
        "SELECT DISTINCT model_name FROM agent_sessions WHERE model_name != ''"
    ).map_err(|e| format!("Query error: {e}"))?;
    let models_used: Vec<String> = stmt.query_map([], |row| row.get(0))
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();

    Ok(ItUsageReport {
        generated_at: chrono::Utc::now().timestamp(),
        machine_id: super::commands::get_machine_id_for_it_report(),
        total_sessions,
        total_messages,
        models_used,
        active_features: vec![],
        license_tier: license_tier.to_string(),
        disk_usage_mb: 0.0,
    })
}
