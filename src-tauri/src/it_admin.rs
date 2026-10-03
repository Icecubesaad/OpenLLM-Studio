use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::path::Path;

/// Data residency and offline/air-gapped appliance settings.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DataResidencyConfig {
    pub data_region: String,
    pub residency_requirement: String,
    pub offline_mode: bool,
    pub air_gapped: bool,
    pub updated_at: i64,
}

pub fn get_data_residency_config(db_path: &std::path::Path) -> Result<DataResidencyConfig, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS data_residency_config (
            id INTEGER PRIMARY KEY,
            data_region TEXT NOT NULL DEFAULT 'us-east',
            residency_requirement TEXT NOT NULL DEFAULT 'none',
            offline_mode INTEGER NOT NULL DEFAULT 0,
            air_gapped INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );"
    ).map_err(|e| format!("DB error: {e}"))?;
    let result = conn.query_row(
        "SELECT data_region, residency_requirement, offline_mode, air_gapped, updated_at FROM data_residency_config WHERE id = 1",
        [],
        |row| {
            Ok(DataResidencyConfig {
                data_region: row.get(0)?,
                residency_requirement: row.get(1)?,
                offline_mode: row.get::<_, i32>(2)? != 0,
                air_gapped: row.get::<_, i32>(3)? != 0,
                updated_at: row.get(4)?,
            })
        },
    );
    match result {
        Ok(c) => Ok(c),
        Err(_) => Ok(DataResidencyConfig::default()),
    }
}

pub fn set_data_residency_config(db_path: &std::path::Path, config: &DataResidencyConfig) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS data_residency_config (
            id INTEGER PRIMARY KEY,
            data_region TEXT NOT NULL DEFAULT 'us-east',
            residency_requirement TEXT NOT NULL DEFAULT 'none',
            offline_mode INTEGER NOT NULL DEFAULT 0,
            air_gapped INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );"
    ).map_err(|e| format!("DB error: {e}"))?;
    let updated_at = chrono::Utc::now().timestamp();
    conn.execute(
        "INSERT OR REPLACE INTO data_residency_config (id, data_region, residency_requirement, offline_mode, air_gapped, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![config.data_region, config.residency_requirement, config.offline_mode as i32, config.air_gapped as i32, updated_at],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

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
        machine_id: super::commands::get_machine_id(),
        total_sessions,
        total_messages,
        models_used,
        active_features: vec![],
        license_tier: license_tier.to_string(),
        disk_usage_mb: 0.0,
    })
}

// ---------------------------------------------------------------------------
// ComplianceSuite — Enterprise evidence package generation
// ---------------------------------------------------------------------------

/// A single evidence artifact inside a SOC 2 package.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceArtifact {
    pub id: String,
    pub control: String,
    pub title: String,
    pub generated_at: String,
    pub format: String,
    pub payload: String,
}

/// A tamper-evident SOC 2 evidence package.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Soc2EvidencePackage {
    pub generated_at: String,
    pub organization: Option<String>,
    pub period_start: String,
    pub period_end: String,
    pub sha256: String,
    pub artifacts: Vec<EvidenceArtifact>,
}

pub struct ComplianceSuite;

impl ComplianceSuite {
    /// Generate a SOC 2 evidence package for the given period.
    pub fn generate_soc2_evidence_package(
        db_path: &std::path::Path,
        period_start: &str,
        period_end: &str,
    ) -> Result<Soc2EvidencePackage, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let now = chrono::Utc::now();
        let org = Self::organization_name(&conn)?;

        let mut artifacts = Vec::new();

        // CC6.1 / CC7.2 — Logical access and audit logging.
        let audit_payload = crate::audit_logger::export_audit_events(
            db_path.to_string_lossy().as_ref(),
            crate::audit_logger::AuditFilter {
                from_timestamp: Some(period_start.to_string()),
                to_timestamp: Some(period_end.to_string()),
                limit: Some(10_000),
                ..Default::default()
            },
            crate::audit_logger::AuditExportFormat::Json,
        )
        .map_err(|e| format!("Audit export failed: {e}"))?;

        artifacts.push(EvidenceArtifact {
            id: format!("soc2-audit-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "CC7.2".to_string(),
            title: "Audit logging evidence".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: audit_payload,
        });

        // CC6.1 — Access control report.
        let access_payload = Self::access_control_snapshot(&conn)?;
        artifacts.push(EvidenceArtifact {
            id: format!("soc2-access-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "CC6.1".to_string(),
            title: "Logical access control snapshot".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: access_payload,
        });

        // CC6.3 — Data residency configuration.
        let residency_payload = Self::data_residency_snapshot(&conn)?;
        artifacts.push(EvidenceArtifact {
            id: format!("soc2-residency-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "CC6.3".to_string(),
            title: "Data residency and air-gap configuration".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: residency_payload,
        });

        // A1.2 — Team policy / enforcement configuration.
        let policy_payload = Self::policy_snapshot(&conn)?;
        artifacts.push(EvidenceArtifact {
            id: format!("soc2-policy-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "A1.2".to_string(),
            title: "Team policy enforcement snapshot".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: policy_payload,
        });

        // Compute a top-level integrity hash over sorted artifact ids + payloads.
        let mut hasher_inputs: Vec<String> = artifacts
            .iter()
            .map(|a| format!("{}:{}", a.id, a.payload))
            .collect();
        hasher_inputs.sort();
        let combined = hasher_inputs.join("\n");
        let sha256 = format!("{:x}", sha2::Sha256::digest(combined.as_bytes()));

        Ok(Soc2EvidencePackage {
            generated_at: now.to_rfc3339(),
            organization: org,
            period_start: period_start.to_string(),
            period_end: period_end.to_string(),
            sha256,
            artifacts,
        })
    }

    fn organization_name(conn: &Connection) -> Result<Option<String>, String> {
        let json: Option<String> = conn
            .query_row("SELECT config_json FROM deployment_config WHERE id = 1", [], |row| row.get(0))
            .ok();
        if let Some(json) = json {
            let config: DeploymentConfig = serde_json::from_str(&json)
                .map_err(|e| format!("Deserialize deployment config: {e}"))?;
            return Ok(config.organization_name);
        }
        Ok(None)
    }

    pub fn access_control_snapshot(conn: &Connection) -> Result<String, String> {
        #[derive(Serialize)]
        struct AccessEntry {
            email: String,
            role: String,
            status: String,
            last_active: Option<String>,
        }
        let mut stmt = conn
            .prepare("SELECT email, role, status, last_active FROM team_members ORDER BY email")
            .map_err(|e| format!("Prepare error: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AccessEntry {
                    email: row.get(0)?,
                    role: row.get(1)?,
                    status: row.get(2)?,
                    last_active: row.get(3)?,
                })
            })
            .map_err(|e| format!("Query error: {e}"))?;
        let entries: Vec<AccessEntry> = rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Row error: {e}"))?;
        serde_json::to_string(&entries).map_err(|e| format!("Serialize error: {e}"))
    }

    pub fn data_residency_snapshot(conn: &Connection) -> Result<String, String> {
        #[derive(Serialize)]
        struct ResidencySnapshot {
            air_gap: bool,
            allowed_domains: Vec<String>,
            data_region: String,
        }
        let json: Option<String> = conn
            .query_row("SELECT config_json FROM deployment_config WHERE id = 1", [], |row| row.get(0))
            .ok();
        let (air_gap, allowed_domains) = if let Some(json) = json {
            let config: DeploymentConfig = serde_json::from_str(&json)
                .map_err(|e| format!("Deserialize deployment config: {e}"))?;
            (config.air_gap, config.allowed_domains)
        } else {
            (false, vec![])
        };
        let snapshot = ResidencySnapshot {
            air_gap,
            allowed_domains,
            data_region: std::env::var("OPENLLM_DATA_REGION").unwrap_or_else(|_| "us-east".to_string()),
        };
        serde_json::to_string(&snapshot).map_err(|e| format!("Serialize error: {e}"))
    }

    fn policy_snapshot(conn: &Connection) -> Result<String, String> {
        let json: Option<String> = conn
            .query_row("SELECT config FROM team_enforcement_config WHERE team_id = 'default'", [], |row| row.get(0))
            .ok();
        Ok(json.unwrap_or_else(|| "{}".to_string()))
    }
}

// ─── Tauri command wrappers ───────────────────────────────────────────
// These expose the plain functions above as `#[tauri::command]` handlers so
// the frontend can invoke them. The db_path is injected via Tauri State.

/// Apply deployment configuration (MDM/silent install).
#[tauri::command]
pub async fn apply_deployment_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: DeploymentConfig,
) -> Result<(), String> {
    apply_deployment_config(db_path.as_path(), &config)
}

/// Load the current deployment configuration.
#[tauri::command]
pub async fn load_deployment_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<DeploymentConfig, String> {
    load_deployment_config(db_path.as_path())
}

/// Get auto-update settings.
#[tauri::command]
pub async fn get_auto_update_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<AutoUpdateConfig, String> {
    get_auto_update_config(db_path.as_path())
}

/// Set auto-update settings.
#[tauri::command]
pub async fn set_auto_update_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: AutoUpdateConfig,
) -> Result<(), String> {
    set_auto_update_config(db_path.as_path(), &config)
}

/// Get proxy configuration from the IT-managed proxy_config table.
#[tauri::command]
pub async fn get_proxy_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<ProxyConfig>, String> {
    get_proxy_config(db_path.as_path())
}

/// Export a GPO/ADMX template for IT-managed deployment.
#[tauri::command]
pub async fn export_gpo_template_command() -> Result<String, String> {
    Ok(generate_gpo_template())
}

/// Generate an IT usage report for the current license tier.
#[tauri::command]
pub async fn generate_it_usage_report_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_tier: String,
) -> Result<ItUsageReport, String> {
    generate_it_usage_report(db_path.as_path(), &license_tier)
}

#[cfg(test)]
mod compliance_tests {
    use super::*;
    use crate::audit_logger;
    use std::path::PathBuf;

    fn temp_db_path() -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!("openllm-compliance-test-{}.db", std::process::id()));
        path
    }

    fn setup_audit_events(db_path: &std::path::Path) {
        let conn = Connection::open(db_path).expect("open db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                severity TEXT NOT NULL,
                user_id TEXT,
                session_id TEXT,
                conversation_id TEXT,
                details TEXT NOT NULL,
                ip_address TEXT,
                timestamp TEXT NOT NULL,
                integrity_hash TEXT
            );"
        ).unwrap();
        conn.execute(
            "INSERT INTO audit_events (event_type, severity, details, timestamp, integrity_hash)
             VALUES ('login', 'info', 'admin login', '2026-06-01T00:00:00Z', 'hash-1')",
            [],
        ).unwrap();
    }

    fn setup_deployment_config(db_path: &std::path::Path) {
        let conn = Connection::open(db_path).expect("open db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS deployment_config (
                id INTEGER PRIMARY KEY,
                config_json TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );"
        ).unwrap();
        let config = DeploymentConfig {
            license_key: None,
            model_paths: vec![],
            disabled_features: vec![],
            sso_config: None,
            proxy_settings: None,
            auto_update: AutoUpdateConfig::default(),
            air_gap: true,
            allowed_domains: vec!["internal.local".to_string()],
            seat_limit: None,
            organization_name: Some("Acme Corp".to_string()),
        };
        let json = serde_json::to_string(&config).unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO deployment_config (id, config_json, applied_at) VALUES (1, ?1, ?2)",
            rusqlite::params![json, "2026-06-01T00:00:00Z"],
        ).unwrap();
    }

    fn setup_team_members(db_path: &std::path::Path) {
        let conn = Connection::open(db_path).expect("open db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                status TEXT NOT NULL DEFAULT 'active',
                invite_token TEXT,
                joined_at TEXT NOT NULL,
                last_active TEXT
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'a@example.com', 'Admin', 'admin', 'active', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }

    #[test]
    fn compliance_evidence_package_has_artifacts() {
        let db_path = temp_db_path();
        let _ = std::fs::remove_file(&db_path);
        setup_deployment_config(&db_path);
        setup_audit_events(&db_path);
        setup_team_members(&db_path);

        let pkg = ComplianceSuite::generate_soc2_evidence_package(
            &db_path,
            "2026-06-01",
            "2026-06-30",
        )
        .expect("generate package");

        assert_eq!(pkg.organization, Some("Acme Corp".to_string()));
        assert_eq!(pkg.period_start, "2026-06-01");
        assert_eq!(pkg.period_end, "2026-06-30");
        assert!(!pkg.sha256.is_empty());
        assert!(!pkg.artifacts.is_empty());

        let controls: Vec<&str> = pkg.artifacts.iter().map(|a| a.control.as_str()).collect();
        assert!(controls.contains(&"CC7.2"));
        assert!(controls.contains(&"CC6.1"));
        assert!(controls.contains(&"CC6.3"));
        assert!(controls.contains(&"A1.2"));

        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn compliance_data_residency_default() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        let json = ComplianceSuite::data_residency_snapshot(&conn).expect("snapshot");
        assert!(json.contains("\"air_gap\":false"));
        assert!(json.contains("\"data_region\":\"us-east\""));
    }

    #[test]
    fn compliance_access_control_snapshot() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                status TEXT NOT NULL DEFAULT 'active',
                invite_token TEXT,
                joined_at TEXT NOT NULL,
                last_active TEXT
            );"
        ).unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'a@example.com', 'Admin', 'admin', 'active', '2026-01-01T00:00:00Z')",
            [],
        ).unwrap();

        let json = ComplianceSuite::access_control_snapshot(&conn).expect("snapshot");
        assert!(json.contains("a@example.com"));
        assert!(json.contains("admin"));
    }
}
