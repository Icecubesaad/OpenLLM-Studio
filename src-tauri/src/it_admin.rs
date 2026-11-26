use crate::audit_logger;
use crate::error::AppError;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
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
    /// Optional SIEM webhook that receives signed evidence packages.
    #[serde(default)]
    pub siem_webhook_url: Option<String>,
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
            siem_webhook_url: None,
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

    // P4 — persist the optional SIEM destination used by send_evidence_to_siem.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS siem_config (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            webhook_url TEXT NOT NULL
         );",
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO siem_config (id, webhook_url) VALUES (1, ?1)",
        params![config.siem_webhook_url.clone().unwrap_or_default()],
    )
    .map_err(|e| format!("DB error: {e}"))?;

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

/// SIEM webhook destination for signed evidence packages (P4).
pub fn get_siem_webhook_url(db_path: &Path) -> Result<Option<String>, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let result: Option<String> = conn
        .query_row(
            "SELECT webhook_url FROM siem_config WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .ok();
    Ok(result.filter(|url| !url.trim().is_empty()))
}

/// Persist or clear the SIEM webhook destination.
pub fn set_siem_webhook_url(db_path: &Path, url: Option<&str>) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS siem_config (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            webhook_url TEXT NOT NULL
         );",
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO siem_config (id, webhook_url) VALUES (1, ?1)",
        params![url.unwrap_or("").trim()],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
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

/// A signed, tamper-evident evidence package (SOC 2 / GDPR / HIPAA).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Soc2EvidencePackage {
    pub generated_at: String,
    pub organization: Option<String>,
    pub period_start: String,
    pub period_end: String,
    pub sha256: String,
    pub artifacts: Vec<EvidenceArtifact>,
    /// Framework identifier. Defaults to SOC 2 for older packages.
    #[serde(default = "default_framework")]
    pub framework: String,
    /// SHA-256 root of the device's receipt chain at generation time.
    #[serde(default)]
    pub audit_chain_root: String,
    /// Number of failed receipt-chain checks (0 is healthy).
    #[serde(default)]
    pub failed_checks: usize,
    /// Provenance: product, version, machine and generation method.
    #[serde(default)]
    pub provenance: Value,
    /// Base64 Ed25519 signature over the canonical package payload.
    #[serde(default)]
    pub signature: Option<String>,
    /// Hex public key of the canonical device signing key.
    #[serde(default)]
    pub signing_public_key: String,
    /// `pinned` when a trust anchor was configured, else `self-attested`.
    #[serde(default)]
    pub signature_trust: String,
}

fn default_framework() -> String {
    "SOC 2".to_string()
}

/// Outcome of independently verifying an evidence package.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceVerification {
    pub valid: bool,
    pub signature_valid: bool,
    pub digest_valid: bool,
    /// Trust level actually applied during verification.
    pub trust: String,
    /// Failed receipt-chain checks reported by the package.
    pub failed_checks: usize,
    pub reasons: Vec<String>,
}

/// Result of a SIEM delivery attempt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SiemDelivery {
    pub sent: bool,
    pub status: Option<u16>,
    pub reason: Option<String>,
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
        // P4 — a fresh database has no template tables yet; create them
        // idempotently before we look for a selected template.
        ensure_evidence_template_schema(&conn)?;
        let now = chrono::Utc::now();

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

        // CC6.1 — Governance evidence built from the device's real roster,
        // egress policy and receipt-chain root. No hard-coded narrative: an
        // assessor can trace every value back to a table or the signed chain.
        let governance_payload = Self::governance_snapshot(&conn)?;
        artifacts.push(EvidenceArtifact {
            id: format!("soc2-governance-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "CC6.1".to_string(),
            title: "Governance snapshot: roster, egress policy and receipt-chain root".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: governance_payload,
        });

        // A1.2 — Team policy / enforcement configuration (now real data).
        let policy_payload = Self::policy_snapshot(&conn)?;
        artifacts.push(EvidenceArtifact {
            id: format!("soc2-policy-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "A1.2".to_string(),
            title: "Team policy enforcement snapshot".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: policy_payload,
        });

        // CC6.6 — Real installed-model inventory + notary observations.
        let model_payload = Self::model_inventory_snapshot(db_path)?;
        artifacts.push(EvidenceArtifact {
            id: format!("soc2-models-{}-{}-{}", period_start, period_end, now.timestamp()),
            control: "CC6.6".to_string(),
            title: "Installed model inventory and supply-chain observations".to_string(),
            generated_at: now.to_rfc3339(),
            format: "json".to_string(),
            payload: model_payload,
        });

        // P4 — when an administrator has selected a custom template, render it
        // with live snapshot data and include it as a signed artifact of this
        // SOC 2 pack. Without a selection the pack is byte-for-byte unchanged.
        let selected_id: Option<String> = conn
            .query_row(
                "SELECT template_id FROM evidence_template_selection WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("DB error: {e}"))?;
        if let Some(id) = selected_id {
            if let Some(template) = template_by_id(&conn, &id)? {
                let rendered = render_evidence_template(db_path, &template)?;
                artifacts.push(EvidenceArtifact {
                    id: format!("soc2-template-{}-{}", template.id, now.timestamp()),
                    control: "CC1.1".to_string(),
                    title: format!("Custom evidence template: {}", template.name),
                    generated_at: now.to_rfc3339(),
                    format: "json".to_string(),
                    payload: serde_json::to_string(&rendered)
                        .map_err(|e| format!("Serialize error: {e}"))?,
                });
            }
        }

        generate_signed_package(db_path, "SOC 2", period_start, period_end, artifacts)
    }

    /// Generate a signed GDPR evidence package from the real GDPR report data.
    pub fn generate_gdpr_evidence_package(
        db_path: &std::path::Path,
        period_start: &str,
        period_end: &str,
    ) -> Result<Soc2EvidencePackage, String> {
        let report = crate::compliance_reports::gdpr_report(db_path)?;
        let artifacts = vec![EvidenceArtifact {
            id: format!("gdpr-art30-{}", period_start),
            control: "GDPR Art 30".to_string(),
            title: "GDPR data inventory, residency and subject-rights evidence".to_string(),
            generated_at: chrono::Utc::now().to_rfc3339(),
            format: "json".to_string(),
            payload: serde_json::to_string(&report).map_err(|e| format!("Serialize error: {e}"))?,
        }];
        generate_signed_package(db_path, "GDPR", period_start, period_end, artifacts)
    }

    /// Generate a signed HIPAA evidence package from the real HIPAA report data.
    pub fn generate_hipaa_evidence_package(
        db_path: &std::path::Path,
        period_start: &str,
        period_end: &str,
    ) -> Result<Soc2EvidencePackage, String> {
        let to_unix = |value: &str| -> Option<i64> {
            chrono::DateTime::parse_from_rfc3339(value)
                .ok()
                .map(|dt| dt.timestamp())
        };
        let report = crate::compliance_reports::hipaa_report(
            db_path,
            to_unix(period_start),
            to_unix(period_end),
        )?;
        let artifacts = vec![EvidenceArtifact {
            id: format!("hipaa-164312-{}-{}", period_start, period_end),
            control: "HIPAA 164.312(b)".to_string(),
            title: "HIPAA audit controls, access roster and integrity evidence".to_string(),
            generated_at: chrono::Utc::now().to_rfc3339(),
            format: "json".to_string(),
            payload: serde_json::to_string(&report).map_err(|e| format!("Serialize error: {e}"))?,
        }];
        generate_signed_package(db_path, "HIPAA", period_start, period_end, artifacts)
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
            offline_mode: bool,
            residency_requirement: String,
            /// Where the values came from: the persisted IT config or defaults.
            source: String,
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
        // Real persisted data-residency settings (025_data_residency.sql).
        let persisted: Option<(String, String, i32, i32)> = conn
            .query_row(
                "SELECT data_region, residency_requirement, offline_mode, air_gapped \
                 FROM data_residency_config WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .ok();
        let (data_region, residency_requirement, offline_mode, persisted_air_gap) =
            match persisted {
                Some((region, requirement, offline, air_gap_flag)) => (
                    region,
                    requirement,
                    offline != 0,
                    Some(air_gap_flag != 0),
                ),
                None => (
                    std::env::var("OPENLLM_DATA_REGION")
                        .unwrap_or_else(|_| "us-east".to_string()),
                    "none".to_string(),
                    false,
                    None,
                ),
            };
        let source = if persisted_air_gap.is_some() {
            "data_residency_config"
        } else {
            "defaults"
        };
        let snapshot = ResidencySnapshot {
            air_gap: persisted_air_gap.unwrap_or(air_gap),
            allowed_domains,
            data_region,
            offline_mode,
            residency_requirement,
            source: source.to_string(),
        };
        serde_json::to_string(&snapshot).map_err(|e| format!("Serialize error: {e}"))
    }

    /// Real SOC 2 governance section: the current team roster with roles,
    /// the enforced egress policy, and the SHA-256 root of the device's
    /// tamper-evident receipt chain. All values are read from the database at
    /// generation time — nothing here is a hard-coded string.
    fn governance_snapshot(conn: &Connection) -> Result<String, String> {
        let roster: Value = serde_json::from_str(&Self::access_control_snapshot(conn)?)
            .map_err(|e| format!("Deserialize roster: {e}"))?;
        let chain = audit_logger::verify_chain(conn)
            .map_err(|e| format!("Audit chain error: {e}"))?;
        let egress: Option<Value> = conn
            .query_row(
                "SELECT enabled, allowlist, deny_all FROM egress_policy WHERE id = 1",
                [],
                |row| {
                    let enabled: i64 = row.get(0)?;
                    let allowlist: String = row.get(1)?;
                    let deny_all: i64 = row.get(2)?;
                    Ok(json!({
                        "enabled": enabled != 0,
                        "deny_all": deny_all != 0,
                        "allowlist": serde_json::from_str::<Vec<String>>(&allowlist)
                            .unwrap_or_default(),
                    }))
                },
            )
            .ok();
        let snapshot = json!({
            "team_roster": roster,
            "egress_policy": egress.unwrap_or(Value::Null),
            "audit_chain": {
                "root_hash": chain.root_hash,
                "valid": chain.valid,
                "checked": chain.checked,
                "failed_indexes": chain.failed_indexes,
            },
            "signature_trust": crate::signature_trust::trust_level(),
        });
        serde_json::to_string(&snapshot).map_err(|e| format!("Serialize error: {e}"))
    }

    /// Real policy enforcement snapshot: team config, persisted egress policy,
    /// routing policy, data residency and append-only ledger state.
    fn policy_snapshot(conn: &Connection) -> Result<String, String> {
        let team_json: Option<String> = conn
            .query_row("SELECT config FROM team_enforcement_config WHERE team_id = 'default'", [], |row| row.get(0))
            .ok();
        let egress: Option<Value> = conn
            .query_row(
                "SELECT enabled, allowlist, deny_all FROM egress_policy WHERE id = 1",
                [],
                |row| {
                    let enabled: i64 = row.get(0)?;
                    let allowlist: String = row.get(1)?;
                    let deny_all: i64 = row.get(2)?;
                    Ok(json!({
                        "enabled": enabled != 0,
                        "deny_all": deny_all != 0,
                        "allowlist": serde_json::from_str::<Vec<String>>(&allowlist)
                            .unwrap_or_default(),
                    }))
                },
            )
            .ok();
        let routing: Option<Value> = conn
            .query_row(
                "SELECT allow_cloud_for_confidential, allowed_providers \
                 FROM routing_policy WHERE id = 1",
                [],
                |row| {
                    let allow_cloud: i64 = row.get(0)?;
                    let providers: String = row.get(1)?;
                    Ok(json!({
                        "allow_cloud_for_confidential": allow_cloud != 0,
                        "allowed_providers": serde_json::from_str::<Vec<String>>(&providers)
                            .unwrap_or_default(),
                    }))
                },
            )
            .ok();
        let append_only: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' \
                 AND name IN ('trg_audit_events_no_update', 'trg_audit_events_no_delete')",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(|count| count == 2)
            .unwrap_or(false);

        let snapshot = json!({
            "team_enforcement": team_json
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .unwrap_or(Value::Null),
            "egress_policy": egress.unwrap_or(Value::Null),
            "routing_policy": routing.unwrap_or(Value::Null),
            "append_only_ledger": append_only,
            "signature_trust": crate::signature_trust::trust_level(),
        });
        serde_json::to_string(&snapshot).map_err(|e| format!("Serialize error: {e}"))
    }

    /// Real model inventory + in-memory notary trust badges.
    fn model_inventory_snapshot(db_path: &Path) -> Result<String, String> {
        let mut names = Vec::new();
        if let Some(parent) = db_path.parent() {
            if let Ok(models) = crate::model_store::list_installed_models(&parent.join("models")) {
                names.extend(models.into_iter().map(|m| m.name));
            }
        }
        names.sort();
        names.dedup();
        let badges = crate::notary::current_badges();
        let snapshot = json!({
            "installed_models": names,
            "notary_badges": badges,
        });
        serde_json::to_string(&snapshot).map_err(|e| format!("Serialize error: {e}"))
    }
}

// ─── Custom evidence templates (P4) ────────────────────────────────────────
//
// A template is a named list of sections. Every section names a *real* data
// source backed by one of the snapshot builders above (or the audit log), so a
// rendered template always contains live device data — it is never a static
// narrative. A selected template is woven into SOC 2 pack generation as its
// own signed artifact.

/// Data sources a template section may reference.
pub const EVIDENCE_TEMPLATE_SOURCES: [&str; 6] = [
    "access_control",
    "data_residency",
    "governance",
    "policy",
    "model_inventory",
    "audit_log",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceTemplateSection {
    /// Stable identifier used as the artifact key inside the rendered report.
    pub key: String,
    pub title: String,
    /// One of [`EVIDENCE_TEMPLATE_SOURCES`].
    pub source: String,
    #[serde(default)]
    pub control: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceTemplate {
    pub id: String,
    pub name: String,
    /// JSON array of [`EvidenceTemplateSection`].
    pub sections_json: String,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderedSection {
    pub key: String,
    pub title: String,
    pub source: String,
    pub control: Option<String>,
    /// Live snapshot data produced by the section's source builder.
    pub data: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderedEvidenceTemplate {
    pub template_id: String,
    pub template_name: String,
    pub generated_at: String,
    pub sections: Vec<RenderedSection>,
}

/// Create the template + selection tables. Idempotent; called by the save path
/// and defensively by SOC 2 generation so a fresh database needs no migration.
pub fn ensure_evidence_template_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS evidence_templates (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sections_json TEXT NOT NULL,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS evidence_template_selection (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            template_id TEXT NOT NULL
         );",
    )
    .map_err(|e| format!("DB error: {e}"))
}

fn parse_template_sections(sections_json: &str) -> Result<Vec<EvidenceTemplateSection>, String> {
    let sections: Vec<EvidenceTemplateSection> = serde_json::from_str(sections_json)
        .map_err(|e| format!("Invalid sections_json: {e}"))?;
    if sections.is_empty() {
        return Err("An evidence template needs at least one section.".to_string());
    }
    let mut keys = std::collections::BTreeSet::new();
    for section in &sections {
        if section.key.trim().is_empty() || section.title.trim().is_empty() {
            return Err("Every template section needs a key and a title.".to_string());
        }
        if !EVIDENCE_TEMPLATE_SOURCES.contains(&section.source.as_str()) {
            return Err(format!(
                "Unknown evidence source '{}'. Expected one of: {}",
                section.source,
                EVIDENCE_TEMPLATE_SOURCES.join(", ")
            ));
        }
        if !keys.insert(section.key.as_str()) {
            return Err(format!("Duplicate template section key '{}'.", section.key));
        }
    }
    Ok(sections)
}

fn row_to_template(row: &rusqlite::Row<'_>) -> rusqlite::Result<EvidenceTemplate> {
    Ok(EvidenceTemplate {
        id: row.get(0)?,
        name: row.get(1)?,
        sections_json: row.get(2)?,
        created_by: row.get(3)?,
        created_at: row.get(4)?,
    })
}

fn template_by_id(conn: &Connection, id: &str) -> Result<Option<EvidenceTemplate>, String> {
    conn.query_row(
        "SELECT id, name, sections_json, created_by, created_at \
         FROM evidence_templates WHERE id = ?1",
        rusqlite::params![id],
        row_to_template,
    )
    .optional()
    .map_err(|e| format!("DB error: {e}"))
}

/// The template currently selected for SOC 2 pack generation, if any.
pub fn selected_evidence_template(db_path: &Path) -> Result<Option<EvidenceTemplate>, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_evidence_template_schema(&conn)?;
    let id: Option<String> = conn
        .query_row(
            "SELECT template_id FROM evidence_template_selection WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("DB error: {e}"))?;
    match id {
        Some(id) => template_by_id(&conn, &id),
        None => Ok(None),
    }
}

/// Insert a new template, or update the name/sections of an existing one.
pub fn save_evidence_template(
    db_path: &Path,
    id: Option<&str>,
    name: &str,
    sections_json: &str,
    created_by: &str,
) -> Result<EvidenceTemplate, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_evidence_template_schema(&conn)?;
    let sections = parse_template_sections(sections_json)?;
    let name = name.trim();
    if name.is_empty() {
        return Err("An evidence template needs a name.".to_string());
    }
    let now = chrono::Utc::now().to_rfc3339();
    let canonical_sections = serde_json::to_string(&sections)
        .map_err(|e| format!("Serialize error: {e}"))?;
    let author = if created_by.trim().is_empty() {
        "local-operator"
    } else {
        created_by.trim()
    };

    let template_id = match id {
        Some(existing) if !existing.trim().is_empty() => {
            if template_by_id(&conn, existing)?.is_none() {
                return Err(format!("Unknown evidence template '{existing}'."));
            }
            conn.execute(
                "UPDATE evidence_templates SET name = ?1, sections_json = ?2 WHERE id = ?3",
                rusqlite::params![name, canonical_sections, existing],
            )
            .map_err(|e| format!("DB error: {e}"))?;
            existing.to_string()
        }
        _ => {
            let new_id = format!("evt_{}", uuid::Uuid::new_v4().simple());
            conn.execute(
                "INSERT INTO evidence_templates (id, name, sections_json, created_by, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![new_id, name, canonical_sections, author, now],
            )
            .map_err(|e| format!("DB error: {e}"))?;
            new_id
        }
    };
    template_by_id(&conn, &template_id)?.ok_or_else(|| "Failed to save template.".to_string())
}

pub fn list_evidence_templates(db_path: &Path) -> Result<Vec<EvidenceTemplate>, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_evidence_template_schema(&conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, sections_json, created_by, created_at \
             FROM evidence_templates ORDER BY created_at, id",
        )
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], row_to_template)
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

/// Select (or clear, with `None`) the template woven into SOC 2 packs.
pub fn select_evidence_template(db_path: &Path, id: Option<&str>) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_evidence_template_schema(&conn)?;
    if let Some(id) = id {
        if template_by_id(&conn, id)?.is_none() {
            return Err(format!("Unknown evidence template '{id}'."));
        }
        conn.execute(
            "INSERT INTO evidence_template_selection (id, template_id) VALUES (1, ?1) \
             ON CONFLICT(id) DO UPDATE SET template_id = excluded.template_id",
            rusqlite::params![id],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    } else {
        conn.execute("DELETE FROM evidence_template_selection WHERE id = 1", [])
            .map_err(|e| format!("DB error: {e}"))?;
    }
    Ok(())
}

/// Render a template with live device data from the existing snapshot builders.
pub fn render_evidence_template(
    db_path: &Path,
    template: &EvidenceTemplate,
) -> Result<RenderedEvidenceTemplate, String> {
    let sections = parse_template_sections(&template.sections_json)?;
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let mut rendered = Vec::with_capacity(sections.len());
    for section in sections {
        let payload = match section.source.as_str() {
            "access_control" => ComplianceSuite::access_control_snapshot(&conn)?,
            "data_residency" => ComplianceSuite::data_residency_snapshot(&conn)?,
            "governance" => ComplianceSuite::governance_snapshot(&conn)?,
            "policy" => ComplianceSuite::policy_snapshot(&conn)?,
            "model_inventory" => ComplianceSuite::model_inventory_snapshot(db_path)?,
            "audit_log" => audit_logger::export_audit_events(
                db_path.to_string_lossy().as_ref(),
                audit_logger::AuditFilter::default(),
                audit_logger::AuditExportFormat::Json,
            )
            .map_err(|e| format!("Audit export failed: {e}"))?,
            other => return Err(format!("Unsupported evidence source '{other}'.")),
        };
        let data: Value =
            serde_json::from_str(&payload).map_err(|e| format!("Invalid snapshot JSON: {e}"))?;
        rendered.push(RenderedSection {
            key: section.key,
            title: section.title,
            source: section.source,
            control: section.control,
            data,
        });
    }
    Ok(RenderedEvidenceTemplate {
        template_id: template.id.clone(),
        template_name: template.name.clone(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        sections: rendered,
    })
}

/// Author of a template mutation: the licence-derived authoritative identity
/// on governed installs, never a renderer-supplied string.
fn evidence_template_author(db_path: &Path) -> String {
    let author = crate::team_host::rbac::open_governance_db(db_path)
        .ok()
        .map(|conn| crate::team_host::rbac::resolve_authoritative_claim(&conn))
        .unwrap_or_default();
    let author = author.trim().to_string();
    if author.is_empty() {
        "local-operator".to_string()
    } else {
        author
    }
}

/// Read gate for template list/render: soft-fails open on standalone installs.
pub fn require_evidence_template_read(db_path: &Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)
        .map_err(|e| e.to_string())?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::AuditRead,
    )
    .map_err(|e| e.to_string())
}

/// Canonical, deterministic payload covered by an evidence-package signature.
/// Signature, public key, digest and environment-dependent trust level are
/// excluded so a package verifies identically on every machine.
fn package_payload(package: &Soc2EvidencePackage) -> String {
    let mut artifacts: Vec<String> = package
        .artifacts
        .iter()
        .map(|artifact| format!("{}:{}", artifact.id, artifact.payload))
        .collect();
    artifacts.sort();
    format!(
        "evidence-package-v1\nframework={}\ngenerated_at={}\norganization={}\n\
         period_start={}\nperiod_end={}\naudit_chain_root={}\nfailed_checks={}\n\
         provenance={}\nartifacts={}",
        package.framework,
        package.generated_at,
        package.organization.clone().unwrap_or_default(),
        package.period_start,
        package.period_end,
        package.audit_chain_root,
        package.failed_checks,
        serde_json::to_string(&package.provenance).unwrap_or_default(),
        artifacts.join("\n")
    )
}

/// Build and sign a package with the canonical device Ed25519 key.
fn generate_signed_package(
    db_path: &Path,
    framework: &str,
    period_start: &str,
    period_end: &str,
    artifacts: Vec<EvidenceArtifact>,
) -> Result<Soc2EvidencePackage, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let chain = audit_logger::verify_chain(&conn).map_err(|e| format!("Audit chain error: {e}"))?;

    let mut package = Soc2EvidencePackage {
        generated_at: chrono::Utc::now().to_rfc3339(),
        organization: ComplianceSuite::organization_name(&conn)?,
        period_start: period_start.to_string(),
        period_end: period_end.to_string(),
        sha256: String::new(),
        artifacts,
        framework: framework.to_string(),
        audit_chain_root: chain.root_hash,
        failed_checks: chain.failed_indexes.len(),
        provenance: json!({
            "product": env!("CARGO_PKG_NAME"),
            "version": env!("CARGO_PKG_VERSION"),
            "machine_id": super::commands::get_machine_id(),
            "method": "device-generated; verify with verify_evidence_package",
        }),
        signature: None,
        signing_public_key: String::new(),
        signature_trust: crate::signature_trust::trust_level().to_string(),
    };

    let digest = format!("{:x}", sha2::Sha256::digest(package_payload(&package).as_bytes()));
    package.sha256 = digest.clone();
    let key = audit_logger::load_or_create_signing_key()
        .map_err(|e| format!("Cannot load device signing key: {e}"))?;
    package.signature = Some(
        audit_logger::sign_hash(&key, &digest).map_err(|e| format!("Cannot sign package: {e}"))?,
    );
    package.signing_public_key = audit_logger::receipt_public_key_hex()
        .map_err(|e| format!("Cannot read signing public key: {e}"))?;
    Ok(package)
}

/// Independently verify a signed evidence package (P4).
///
/// Checks the digest, the Ed25519 signature with the embedded public key, the
/// pinned trust anchor when configured, and the package's own failed-check
/// count. No network access and no local key file is required.
pub fn verify_evidence_package(json: &str) -> Result<EvidenceVerification, AppError> {
    let mut value: Value = serde_json::from_str(json)?;
    let signature = value
        .get("signature")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let public_key = value
        .get("signing_public_key")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let stored_digest = value
        .get("sha256")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let mut reasons = Vec::new();
    // Exclude signature-derived fields from the canonical payload. Remove the
    // keys entirely so `#[serde(default)]` applies (an explicit JSON null would
    // fail to deserialize into the plain String fields).
    if let Value::Object(map) = &mut value {
        for key in ["signature", "signing_public_key", "signature_trust"] {
            map.remove(key);
        }
    }
    let package: Soc2EvidencePackage = serde_json::from_value(value)?;

    let digest = format!(
        "{:x}",
        sha2::Sha256::digest(package_payload(&package).as_bytes())
    );
    let digest_valid = stored_digest
        .as_deref()
        .map(|stored| stored.eq_ignore_ascii_case(&digest))
        .unwrap_or(false);
    if !digest_valid {
        reasons.push("Evidence package digest does not match its contents".to_string());
    }

    let signature_valid = match (&signature, &public_key) {
        (Some(sig), Some(pubkey)) => {
            match audit_logger::verify_signature_with_public_key(pubkey, &digest, sig) {
                Ok(true) => true,
                Ok(false) => {
                    reasons.push("Evidence package signature does not match its digest".to_string());
                    false
                }
                Err(e) => {
                    reasons.push(format!("Evidence package signature could not be verified: {e}"));
                    false
                }
            }
        }
        _ => {
            reasons.push("Evidence package is missing its signature or public key".to_string());
            false
        }
    };

    // P2 — pinned trust check (self-attested when no anchor is configured).
    let configured = crate::signature_trust::pinned_public_key_hex().ok();
    let trust = if configured.is_some() {
        "pinned"
    } else {
        "self-attested"
    }
    .to_string();
    let mut trust_ok = true;
    if let (Some(pinned), Some(sig)) = (configured.as_ref(), signature.as_ref()) {
        let payload = hex::decode(&digest).unwrap_or_default();
        if !crate::signature_trust::verify_with_pinned_key(pinned, sig, &payload) {
            reasons.push("Evidence package signer is not the pinned trust anchor".to_string());
            trust_ok = false;
        }
    }

    let failed_checks = package.failed_checks;
    if failed_checks > 0 {
        reasons.push(format!(
            "Evidence package reports {failed_checks} failed receipt-chain checks"
        ));
    }

    Ok(EvidenceVerification {
        valid: digest_valid && signature_valid && trust_ok && failed_checks == 0 && reasons.is_empty(),
        signature_valid,
        digest_valid,
        trust,
        failed_checks,
        reasons,
    })
}

// ─── Evidence export authorization ────────────────────────────────────

/// Gate compliance/evidence exports against the RBAC permission matrix.
///
/// A standalone install (no recorded owner, no active team members and no SSO
/// enforcement) keeps its existing local-operator behaviour. As soon as team
/// governance is configured, only an Owner/Admin actor holding
/// `compliance:export` may generate evidence packages or reports.
pub fn require_compliance_export_for_conn(conn: &Connection) -> Result<(), String> {
    use crate::team_host::rbac::{
        ensure_rbac_schema, get_enforce_sso, get_owner_email, require_permission, Permission,
    };

    ensure_rbac_schema(conn)?;

    let active_members: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM team_members WHERE status = 'active'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let governed = get_owner_email(conn).is_some() || get_enforce_sso(conn) || active_members > 0;
    if !governed {
        return Ok(());
    }

    // Untrusted claim: `resolve_actor` validates it against active membership
    // (plus licence seat / SSO session where applicable).
    let claim: String = conn
        .query_row(
            "SELECT email FROM user_profile ORDER BY id DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap_or_default();
    require_permission(conn, &claim, Permission::ComplianceExport).map_err(|e| e.to_string())
}

/// Path-based form for commands that do not already hold a Connection.
pub fn require_compliance_export(db_path: &Path) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    require_compliance_export_for_conn(&conn)
}

/// Gate IT policy writes the same way evidence exports are gated: standalone
/// installs keep their local-operator behaviour, governed installs require
/// `policy:write` from a resolved actor.
pub fn require_policy_write(db_path: &Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)
        .map_err(|e| e.to_string())?;
    crate::team_host::rbac::require_actor_permission_from_profile(
        &conn,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|e| e.to_string())
}

/// Sentinel returned in place of a stored proxy password on every renderer-
/// facing view. The real value stays in `proxy_config.proxy_password` for the
/// proxy client; it is never serialized back to the webview.
pub const PROXY_PASSWORD_MASK: &str = "****";

/// Gate proxy-configuration reads with `audit:read`. On a standalone install
/// `require_actor_permission` logs a WARN and allows the local operator; once
/// governance is configured the licence-derived authoritative actor must hold
/// the read permission.
pub fn require_proxy_read(db_path: &Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)
        .map_err(|e| e.to_string())?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::AuditRead,
    )
    .map_err(|e| e.to_string())
}

/// Renderer-safe view of [`get_proxy_config`]: identical to the stored config
/// except that `proxy_auth.password` is replaced with [`PROXY_PASSWORD_MASK`].
pub fn get_proxy_config_masked(db_path: &Path) -> Result<Option<ProxyConfig>, String> {
    let mut config = get_proxy_config(db_path)?;
    if let Some(ref mut proxy) = config {
        if let Some(ref mut auth) = proxy.proxy_auth {
            if !auth.password.is_empty() {
                auth.password = PROXY_PASSWORD_MASK.to_string();
            }
        }
    }
    Ok(config)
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
    require_policy_write(db_path.as_path())?;
    apply_deployment_config(db_path.as_path(), &config)
}

/// Load the current deployment configuration.
#[tauri::command]
pub async fn load_deployment_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<DeploymentConfig, String> {
    let mut config = load_deployment_config(db_path.as_path())?;
    // The persisted deployment JSON also carries proxy_settings; mask that
    // password too so no renderer-facing path can recover the plaintext.
    if let Some(ref mut proxy) = config.proxy_settings {
        if let Some(ref mut auth) = proxy.proxy_auth {
            if !auth.password.is_empty() {
                auth.password = PROXY_PASSWORD_MASK.to_string();
            }
        }
    }
    Ok(config)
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
    require_policy_write(db_path.as_path())?;
    set_auto_update_config(db_path.as_path(), &config)
}

/// Get proxy configuration from the IT-managed proxy_config table.
///
/// Gated by `audit:read` once governance is configured, and always returns a
/// masked password so the stored credential cannot be scraped from the webview.
#[tauri::command]
pub async fn get_proxy_config_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<ProxyConfig>, String> {
    require_proxy_read(db_path.as_path())?;
    get_proxy_config_masked(db_path.as_path())
}

/// Save (create or update) a custom evidence template.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_template_save(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: Option<String>,
    name: String,
    sections_json: String,
) -> Result<EvidenceTemplate, String> {
    require_policy_write(db_path.as_path())?;
    let author = evidence_template_author(db_path.as_path());
    save_evidence_template(
        db_path.as_path(),
        id.as_deref(),
        &name,
        &sections_json,
        &author,
    )
}

/// List all saved custom evidence templates.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_template_list(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<EvidenceTemplate>, String> {
    require_evidence_template_read(db_path.as_path())?;
    list_evidence_templates(db_path.as_path())
}

/// Render a template with live data from the device's snapshot builders.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_template_render(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
) -> Result<RenderedEvidenceTemplate, String> {
    require_evidence_template_read(db_path.as_path())?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    ensure_evidence_template_schema(&conn)?;
    let template = template_by_id(&conn, &id)?
        .ok_or_else(|| format!("Unknown evidence template '{id}'."))?;
    render_evidence_template(db_path.as_path(), &template)
}

/// Choose which template (if any) is woven into SOC 2 pack generation.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_template_select(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: Option<String>,
) -> Result<(), String> {
    require_policy_write(db_path.as_path())?;
    select_evidence_template(db_path.as_path(), id.as_deref())
}

/// The currently selected template, if any.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_template_selected(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<EvidenceTemplate>, String> {
    require_evidence_template_read(db_path.as_path())?;
    selected_evidence_template(db_path.as_path())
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
    require_compliance_export(db_path.as_path())?;
    generate_it_usage_report(db_path.as_path(), &license_tier)
}

// ─── Signed evidence verification + SIEM delivery ─────────────────────────

/// Tauri command form of [`verify_evidence_package`]. Exposed to the frontend
/// under the canonical name `verify_evidence_package`.
#[tauri::command(rename = "verify_evidence_package")]
pub fn verify_evidence_package_command(json: String) -> Result<EvidenceVerification, String> {
    verify_evidence_package(&json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_siem_webhook_url_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<String>, String> {
    require_compliance_export(db_path.as_path())?;
    get_siem_webhook_url(db_path.as_path())
}

#[tauri::command]
pub fn set_siem_webhook_url_command(
    db_path: tauri::State<'_, std::path::PathBuf>,
    url: Option<String>,
) -> Result<(), String> {
    require_policy_write(db_path.as_path())?;
    set_siem_webhook_url(db_path.as_path(), url.as_deref())
}

/// Send a signed evidence package to the configured SIEM webhook (P4).
///
/// Requires `compliance:export` once governance is configured and honours the
/// egress policy; standalone installs keep their local-operator behaviour.
#[tauri::command]
pub async fn send_evidence_to_siem(
    db_path: tauri::State<'_, std::path::PathBuf>,
    json: String,
) -> Result<SiemDelivery, String> {
    if let Err(error) = require_compliance_export(db_path.as_path()) {
        tracing::warn!("[it_admin] SIEM delivery blocked by RBAC: {error}");
        return Err(error);
    }

    let url = match get_siem_webhook_url(db_path.as_path())? {
        Some(url) => url,
        None => {
            return Ok(SiemDelivery {
                sent: false,
                status: None,
                reason: Some("No SIEM webhook URL configured".to_string()),
            })
        }
    };
    crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;

    // Fail fast on malformed JSON so we never POST a garbage evidence package.
    let body: Value = serde_json::from_str(&json).map_err(|e| format!("Invalid evidence JSON: {e}"))?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Cannot build SIEM client: {e}"))?;
    let response = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("SIEM delivery failed: {e}"))?;
    let status = response.status().as_u16();
    Ok(siem_delivery_for_status(status))
}

/// Shared status interpretation for both the interactive and the scheduled
/// delivery path. A non-2xx response is reported as not sent; it is never
/// treated as success.
fn siem_delivery_for_status(status: u16) -> SiemDelivery {
    let sent = (200..300).contains(&status);
    SiemDelivery {
        sent,
        status: Some(status),
        reason: if sent {
            None
        } else {
            Some(format!("SIEM webhook returned HTTP {status}"))
        },
    }
}

/// Blocking SIEM delivery for the background evidence scheduler, which has no
/// Tauri `State` and no interactive user. Delivery still goes ONLY to the
/// configured webhook (never to an untrusted schedule recipient string), still
/// re-runs the egress policy, and still re-checks the redirect targets.
pub fn deliver_evidence_blocking(db_path: &Path, json: &str) -> Result<SiemDelivery, String> {
    let url = get_siem_webhook_url(db_path)?
        .ok_or_else(|| "No SIEM webhook URL configured".to_string())?;
    crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
    // Fail fast on malformed JSON so we never POST a garbage evidence package.
    let body: Value = serde_json::from_str(json).map_err(|e| format!("Invalid evidence JSON: {e}"))?;
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Cannot build SIEM client: {e}"))?;
    let response = client
        .post(&url)
        .json(&body)
        .send()
        .map_err(|e| format!("SIEM delivery failed: {}", crate::egress::describe_reqwest_error(&e)))?;
    Ok(siem_delivery_for_status(response.status().as_u16()))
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
        // Use a real signed receipt so the evidence package verifies cleanly.
        audit_logger::log_receipt(
            &conn,
            "login",
            audit_logger::AuditSeverity::Info,
            Some("admin@example.com"),
            None,
            None,
            None,
            None,
            None,
            "admin login",
        )
        .expect("seed signed audit receipt");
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
            siem_webhook_url: Some("https://siem.example.com/events".to_string()),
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
    fn soc2_governance_section_uses_real_roster_egress_and_chain_root() {
        // Other tests mutate the trust-anchor env vars process-globally;
        // serialize so this evidence package is verified against a stable anchor.
        let _trust_guard = crate::signature_trust::TRUST_ENV_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let db_path = temp_db_path();
        let _ = std::fs::remove_file(&db_path);
        setup_deployment_config(&db_path);
        setup_audit_events(&db_path);
        setup_team_members(&db_path);
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS egress_policy (
                    id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL,
                    allowlist TEXT NOT NULL, deny_all INTEGER NOT NULL
                 );
                 INSERT OR REPLACE INTO egress_policy (id, enabled, allowlist, deny_all)
                 VALUES (1, 1, '[\"internal.local\"]', 1);",
            )
            .unwrap();
        }

        let pkg = ComplianceSuite::generate_soc2_evidence_package(
            &db_path,
            "2026-06-01",
            "2026-06-30",
        )
        .expect("generate package");
        let artifact = pkg
            .artifacts
            .iter()
            .find(|a| a.control == "CC6.1" && a.title.contains("Governance snapshot"))
            .expect("governance artifact");
        let snapshot: Value = serde_json::from_str(&artifact.payload).unwrap();

        // Real team roster with roles, not a hard-coded narrative.
        assert!(artifact.payload.contains("a@example.com"));
        assert!(artifact.payload.contains("admin"));
        assert!(snapshot["team_roster"].is_array());
        // Real persisted egress policy.
        assert_eq!(snapshot["egress_policy"]["enabled"], true);
        assert_eq!(snapshot["egress_policy"]["deny_all"], true);
        assert_eq!(snapshot["egress_policy"]["allowlist"][0], "internal.local");
        // Real receipt-chain root from the device's audit chain.
        assert_eq!(snapshot["audit_chain"]["root_hash"], pkg.audit_chain_root);
        assert!(snapshot["audit_chain"]["checked"].as_i64().unwrap() > 0);

        let verification =
            verify_evidence_package(&serde_json::to_string(&pkg).unwrap()).unwrap();
        assert!(verification.valid, "{:?}", verification.reasons);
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
    fn evidence_export_gate_is_admin_only_once_governed() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("gate.db");

        // Standalone installs are unchanged: local operator is allowed.
        require_compliance_export(&db_path).unwrap();

        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS user_profile (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS team_members (
                 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                 role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
                 joined_at TEXT NOT NULL
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'viewer@example.com', 'Viewer', 'viewer', 'active', '1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO user_profile (id, email) VALUES (1, 'viewer@example.com')",
            [],
        )
        .unwrap();

        assert!(require_compliance_export_for_conn(&conn).is_err());

        conn.execute("UPDATE team_members SET role = 'admin' WHERE id = 'm1'", [])
            .unwrap();
        assert!(require_compliance_export_for_conn(&conn).is_ok());
    }

    fn signed_db() -> tempfile::NamedTempFile {
        let file = tempfile::NamedTempFile::new().expect("temp file");
        let conn = Connection::open(file.path()).expect("open db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
                joined_at TEXT NOT NULL, last_active TEXT
             );",
        )
        .unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        audit_logger::log_audit_event(
            &conn,
            "login",
            audit_logger::AuditSeverity::Info,
            Some("u1"),
            None,
            None,
            "ok",
        );
        file
    }

    #[test]
    fn evidence_package_is_signed_and_detects_tampering() {
        let db = signed_db();
        let package = ComplianceSuite::generate_soc2_evidence_package(
            db.path(),
            "2026-06-01",
            "2026-06-30",
        )
        .expect("generate signed package");

        assert_eq!(package.framework, "SOC 2");
        assert_eq!(package.sha256.len(), 64);
        assert!(package.signature.as_ref().unwrap().len() > 64);
        assert_eq!(package.signing_public_key.len(), 64);
        assert!(!package.audit_chain_root.is_empty());
        assert_eq!(package.failed_checks, 0);
        assert!(package.provenance.get("product").is_some());

        let json = serde_json::to_string(&package).unwrap();
        let verification = verify_evidence_package(&json).expect("verify package");
        assert!(verification.valid, "{:?}", verification.reasons);
        assert!(verification.signature_valid);
        assert!(verification.digest_valid);

        let mut value: Value = serde_json::from_str(&json).unwrap();
        value["artifacts"][0]["payload"] = Value::String("tampered".to_string());
        let tampered = serde_json::to_string(&value).unwrap();
        let bad = verify_evidence_package(&tampered).expect("verify tampered package");
        assert!(!bad.valid);
        assert!(!bad.digest_valid);
        assert!(!bad.signature_valid);
    }

    #[test]
    fn gdpr_and_hipaa_packages_are_signed() {
        let db = signed_db();
        for (framework, package) in [
            (
                "GDPR",
                ComplianceSuite::generate_gdpr_evidence_package(
                    db.path(),
                    "2026-06-01",
                    "2026-06-30",
                )
                .expect("gdpr package"),
            ),
            (
                "HIPAA",
                ComplianceSuite::generate_hipaa_evidence_package(
                    db.path(),
                    "2026-06-01",
                    "2026-06-30",
                )
                .expect("hipaa package"),
            ),
        ] {
            assert_eq!(package.framework, framework);
            let verification =
                verify_evidence_package(&serde_json::to_string(&package).unwrap()).unwrap();
            assert!(verification.valid, "{framework}: {:?}", verification.reasons);
        }
    }

    #[test]
    fn policy_template_section_uses_real_data() {
        let conn = Connection::open_in_memory().unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        let snapshot: Value =
            serde_json::from_str(&ComplianceSuite::policy_snapshot(&conn).unwrap()).unwrap();
        assert!(snapshot.get("team_enforcement").is_some());
        assert!(snapshot.get("egress_policy").is_some());
        assert!(snapshot.get("routing_policy").is_some());
        assert_eq!(snapshot["append_only_ledger"], false);
        assert!(snapshot["signature_trust"].is_string());
    }

    #[test]
    fn siem_webhook_url_round_trips() {
        let db = tempfile::NamedTempFile::new().unwrap();
        assert_eq!(get_siem_webhook_url(db.path()).unwrap(), None);
        set_siem_webhook_url(db.path(), Some("https://siem.example.com/events")).unwrap();
        assert_eq!(
            get_siem_webhook_url(db.path()).unwrap(),
            Some("https://siem.example.com/events".to_string())
        );
        set_siem_webhook_url(db.path(), None).unwrap();
        assert_eq!(get_siem_webhook_url(db.path()).unwrap(), None);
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

    #[test]
    fn evidence_template_save_list_render_uses_real_snapshot_data() {
        let db = tempfile::NamedTempFile::new().unwrap();
        {
            let conn = Connection::open(db.path()).unwrap();
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS team_members (
                    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
                    joined_at TEXT NOT NULL, last_active TEXT
                 );",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO team_members (id, email, name, role, status, joined_at)
                 VALUES ('m1', 'template-admin@example.com', 'Admin', 'admin', 'active', '1')",
                [],
            )
            .unwrap();
        }

        let sections = json!([
            {"key": "roster", "title": "Logical access", "source": "access_control", "control": "CC6.1"},
            {"key": "residency", "title": "Residency", "source": "data_residency"}
        ])
        .to_string();
        let template = save_evidence_template(
            db.path(),
            None,
            "  Quarterly access review  ",
            &sections,
            "admin@example.com",
        )
        .unwrap();
        assert!(!template.id.is_empty());
        assert_eq!(template.name, "Quarterly access review");
        assert_eq!(template.created_by, "admin@example.com");

        let listed = list_evidence_templates(db.path()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, template.id);

        let rendered = render_evidence_template(db.path(), &template).unwrap();
        assert_eq!(rendered.sections.len(), 2);
        assert_eq!(rendered.sections[0].source, "access_control");
        assert_eq!(rendered.sections[0].control.as_deref(), Some("CC6.1"));
        // The rendered section carries the *real* roster row, not a placeholder.
        let rendered_json = serde_json::to_string(&rendered).unwrap();
        assert!(rendered_json.contains("template-admin@example.com"));
        assert!(rendered_json.contains("\"data\""));

        // Unknown sources and duplicate keys are rejected at save time.
        let bad_source = json!([{"key":"x","title":"x","source":"make_stuff_up"}]).to_string();
        assert!(save_evidence_template(db.path(), None, "Bad", &bad_source, "a").is_err());
        let duplicate = json!([
            {"key":"x","title":"x","source":"policy"},
            {"key":"x","title":"y","source":"policy"}
        ])
        .to_string();
        assert!(save_evidence_template(db.path(), None, "Bad", &duplicate, "a").is_err());

        // Updating keeps id and original author.
        let updated = save_evidence_template(
            db.path(),
            Some(&template.id),
            "Renamed",
            &sections,
            "someone-else@example.com",
        )
        .unwrap();
        assert_eq!(updated.id, template.id);
        assert_eq!(updated.name, "Renamed");
        assert_eq!(updated.created_by, template.created_by);

        select_evidence_template(db.path(), Some(&template.id)).unwrap();
        assert_eq!(
            selected_evidence_template(db.path()).unwrap().unwrap().id,
            template.id
        );
        select_evidence_template(db.path(), None).unwrap();
        assert!(selected_evidence_template(db.path()).unwrap().is_none());
    }

    #[test]
    fn selected_template_is_woven_into_signed_soc2_package() {
        let _trust_guard = crate::signature_trust::TRUST_ENV_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let db = signed_db();
        {
            let conn = Connection::open(db.path()).unwrap();
            conn.execute(
                "INSERT OR IGNORE INTO team_members (id, email, name, role, status, joined_at)
                 VALUES ('m1', 'template-admin@example.com', 'Admin', 'admin', 'active', '1')",
                [],
            )
            .unwrap();
        }
        let sections =
            json!([{"key":"roster","title":"Roster","source":"access_control","control":"CC6.1"}])
                .to_string();
        let template = save_evidence_template(
            db.path(),
            None,
            "Board evidence pack",
            &sections,
            "admin@example.com",
        )
        .unwrap();
        select_evidence_template(db.path(), Some(&template.id)).unwrap();

        let pkg = ComplianceSuite::generate_soc2_evidence_package(
            db.path(),
            "2026-06-01",
            "2026-06-30",
        )
        .expect("generate package");
        let artifact = pkg
            .artifacts
            .iter()
            .find(|a| a.control == "CC1.1")
            .expect("template-driven artifact");
        assert!(artifact.title.contains("Board evidence pack"));
        assert!(artifact.payload.contains("roster"));
        assert!(artifact.payload.contains("template-admin@example.com"));

        let verification = verify_evidence_package(&serde_json::to_string(&pkg).unwrap()).unwrap();
        assert!(verification.valid, "{:?}", verification.reasons);
    }
}
