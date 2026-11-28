//! E7 — generate a filled-in deployment bundle from an approved intake.
//!
//! The VPC deployment templates under `deploy/` are embedded with `include_str!`
//! so a shipped binary can produce a bundle without reading the source tree.
//! Intake values are sanitised before being written, obvious secret-shaped
//! tokens are redacted, and the baseline is reduced to a list of key names —
//! no baseline values or secret material ever reach the bundle or a receipt.
//!
//! Output layout (under `<app_data>/deploy-bundles/<deployment_id>/`):
//!   <target file>   substituted template
//!   intake.json     sanitised intake summary
//!   manifest.json   file paths + SHA-256 of every generated file

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::OnceLock;
use uuid::Uuid;

/// Startup-injected authorization / identity / receipt hooks. Keeping them as
/// function pointers lets this file be `#[path]`-included by standalone tests.
pub type DeployAuthorizer = fn(&Connection, &str, &str) -> Result<(), String>;
pub type DeployClaimResolver = fn(&Connection) -> String;
pub type DeployReceiptLogger =
    fn(&Connection, &str, Option<&str>, Option<&str>, &str) -> Result<(), String>;

static AUTHORIZER: OnceLock<DeployAuthorizer> = OnceLock::new();
static CLAIM_RESOLVER: OnceLock<DeployClaimResolver> = OnceLock::new();
static RECEIPT_LOGGER: OnceLock<DeployReceiptLogger> = OnceLock::new();

pub fn set_authorizer(authorizer: DeployAuthorizer) {
    let _ = AUTHORIZER.set(authorizer);
}
pub fn set_claim_resolver(resolver: DeployClaimResolver) {
    let _ = CLAIM_RESOLVER.set(resolver);
}
pub fn set_receipt_logger(logger: DeployReceiptLogger) {
    let _ = RECEIPT_LOGGER.set(logger);
}

fn effective_actor(conn: &Connection) -> String {
    match CLAIM_RESOLVER.get() {
        Some(resolve) => resolve(conn),
        None => String::new(),
    }
}

fn authorize(conn: &Connection, actor: &str, permission: &str) -> Result<(), String> {
    match AUTHORIZER.get() {
        Some(check) => check(conn, actor, permission),
        None => {
            #[cfg(test)]
            {
                Ok(())
            }
            #[cfg(not(test))]
            {
                Err("Deployment bundle authorization is unavailable; refusing (fail closed)".to_string())
            }
        }
    }
}

fn emit_receipt(
    conn: &Connection,
    event_type: &str,
    actor: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) {
    if let Some(logger) = RECEIPT_LOGGER.get() {
        if let Err(error) = logger(conn, event_type, actor, correlation_id, details) {
            tracing::warn!(event_type, %error, "failed to write deployment bundle receipt");
        }
    }
}

const HELM_VALUES: &str = include_str!("../../deploy/helm/values.yaml");
const ECS_TASK: &str = include_str!("../../deploy/ecs/task-definition.json");
const TERRAFORM_VARIABLES: &str = include_str!("../../deploy/terraform/variables.tf");
const COMPOSE: &str = include_str!("../../deploy/docker-compose.yml");

pub const TARGETS: [&str; 4] = ["helm", "ecs", "terraform", "compose"];

/// Only an approved intake may produce a deployment bundle. Kept local so this
/// module remains self-contained when `#[path]`-included by integration tests.
const APPROVED_STATUS: &str = "approved";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IntakeSummary {
    pub intake_id: String,
    pub owner: String,
    pub use_case: String,
    pub data_class: String,
    pub traffic: String,
    pub model_preference: String,
    pub tier: String,
    /// Key names only — baseline values are deliberately not exported.
    pub baseline_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BundleFile {
    pub path: String,
    pub sha256: String,
    pub bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeployBundleManifest {
    pub deployment_id: String,
    pub intake_id: String,
    pub target: String,
    pub created_at: String,
    pub intake: IntakeSummary,
    pub files: Vec<BundleFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeployBundle {
    pub deployment_id: String,
    pub directory: String,
    pub target: String,
    pub manifest_path: String,
    pub files: Vec<BundleFile>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Remove control characters and redact obvious secret-shaped tokens before a
/// value is written into a bundle or a manifest.
pub fn sanitize_value(raw: &str, max_len: usize) -> String {
    let mut out = String::new();
    for ch in raw.chars().take(max_len) {
        if ch.is_control() {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    let redactions = [
        "sk-", "ollm_live_", "akia", "ghp_", "xoxb-", "-----begin", "api_key=",
        "apikey=", "password=", "token=", "secret=",
    ];
    out.split_whitespace()
        .map(|word| {
            let lower = word.to_ascii_lowercase();
            if redactions.iter().any(|needle| lower.contains(needle)) {
                "[REDACTED]".to_string()
            } else {
                word.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

/// Return only the top-level key *names* of the baseline JSON, sorted. Values
/// (which may encode sensitive operational data) are never exported.
pub fn baseline_keys(baseline_json: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(baseline_json) else {
        return Vec::new();
    };
    let mut keys: Vec<String> = match value {
        serde_json::Value::Object(map) => map.keys().cloned().collect(),
        other => vec![format!("({})", match other {
            serde_json::Value::Array(_) => "array",
            serde_json::Value::String(_) => "string",
            serde_json::Value::Number(_) => "number",
            serde_json::Value::Bool(_) => "bool",
            serde_json::Value::Null => "null",
            serde_json::Value::Object(_) => unreachable!(),
        })],
    };
    keys.sort();
    keys.truncate(50);
    keys
}

/// Replace `__TOKEN__` placeholders. Unknown tokens are left untouched (the
/// shipped deployment templates contain operator-supplied ARNs / image names).
pub fn substitute(template: &str, replacements: &[(&str, &str)]) -> String {
    let mut out = template.to_string();
    for (key, value) in replacements {
        out = out.replace(&format!("__{key}__"), value);
    }
    out
}

fn ensure_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))
        .map_err(|e| format!("DB error: {e}"))
}

fn read_intake_summary(conn: &Connection, intake_id: &str) -> Result<IntakeSummary, String> {
    ensure_tables(conn)?;
    let row: Option<(String, String, String, String, String, Option<String>, String, String)> = conn
        .query_row(
            "SELECT owner, use_case, data_class, traffic, model_preference, tier, baseline_json, status \
             FROM use_cases WHERE id = ?1",
            params![intake_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("DB error: {e}"))?;
    let (owner, use_case, data_class, traffic, model, tier, baseline, status) =
        row.ok_or_else(|| "Use case not found.".to_string())?;
    // Bundles are approval-gated artifacts. Submitted / triaged / rejected
    // intakes must never reach the deployment templates.
    if !status.trim().eq_ignore_ascii_case(APPROVED_STATUS) {
        return Err(format!(
            "Intake must be approved before a deployment bundle can be generated (current status: {status})."
        ));
    }
    Ok(IntakeSummary {
        intake_id: intake_id.to_string(),
        owner: sanitize_value(&owner, 200),
        use_case: sanitize_value(&use_case, 300),
        data_class: sanitize_value(&data_class, 100),
        traffic: sanitize_value(&traffic, 200),
        model_preference: sanitize_value(&model, 200),
        tier: sanitize_value(tier.as_deref().unwrap_or("untriaged"), 50),
        baseline_keys: baseline_keys(&baseline),
    })
}

fn template_and_filename(target: &str) -> Result<(&'static str, &'static str), String> {
    match target {
        "helm" => Ok((HELM_VALUES, "values.yaml")),
        "ecs" => Ok((ECS_TASK, "task-definition.json")),
        "terraform" => Ok((TERRAFORM_VARIABLES, "variables.tf")),
        "compose" => Ok((COMPOSE, "docker-compose.yml")),
        other => Err(format!(
            "Unsupported deployment target '{other}'; expected one of {}",
            TARGETS.join(", ")
        )),
    }
}

/// Write one file and return its manifest entry (path relative to the bundle
/// directory, SHA-256 of the exact bytes, and size).
fn write_bundle_file(dir: &Path, name: &str, bytes: &[u8]) -> Result<BundleFile, String> {
    let path = dir.join(name);
    std::fs::write(&path, bytes).map_err(|e| format!("Failed to write {}: {e}", path.display()))?;
    Ok(BundleFile {
        path: name.to_string(),
        sha256: sha256_hex(bytes),
        bytes: bytes.len(),
    })
}

/// Generate the bundle on disk. `db_path` is the managed app database; the
/// bundle directory is derived from its parent (the app-data directory).
pub fn generate_bundle(
    db_path: &Path,
    intake_id: &str,
    target: &str,
) -> Result<DeployBundle, String> {
    let (template, filename) = template_and_filename(target)?;
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let intake = read_intake_summary(&conn, intake_id)?;

    let deployment_id = format!("dep_{}", Uuid::new_v4().simple());
    let app_data = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let dir = app_data.join("deploy-bundles").join(&deployment_id);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create bundle directory {}: {e}", dir.display()))?;

    let replacements: Vec<(&str, &str)> = vec![
        ("DEPLOYMENT_ID", &deployment_id),
        ("INTAKE_ID", &intake.intake_id),
        ("OWNER", &intake.owner),
        ("USE_CASE", &intake.use_case),
        ("DATA_CLASS", &intake.data_class),
        ("TRAFFIC", &intake.traffic),
        ("MODEL_PREFERENCE", &intake.model_preference),
        ("TIER", &intake.tier),
    ];
    let header = format!(
        "# OpenLLM Studio deployment bundle\n\
         # deployment_id: __DEPLOYMENT_ID__\n\
         # intake_id: __INTAKE_ID__\n\
         # owner: __OWNER__\n\
         # use_case: __USE_CASE__\n\
         # data_class: __DATA_CLASS__\n\
         # traffic: __TRAFFIC__\n\
         # model_preference: __MODEL_PREFERENCE__\n\
         # tier: __TIER__\n\
         # baseline keys: (see intake.json — values are never exported)\n\n"
    );
    let rendered = if target == "ecs" {
        // JSON has no comment syntax; the sidecar `intake.json` carries the
        // substituted metadata instead.
        substitute(template, &replacements)
    } else {
        format!("{}{}", substitute(&header, &replacements), substitute(template, &replacements))
    };

    let mut files = vec![write_bundle_file(&dir, filename, rendered.as_bytes())?];
    let intake_json = serde_json::to_string_pretty(&intake)
        .map_err(|e| format!("Failed to serialize intake summary: {e}"))?;
    files.push(write_bundle_file(
        &dir,
        "intake.json",
        intake_json.as_bytes(),
    )?);

    let manifest = DeployBundleManifest {
        deployment_id: deployment_id.clone(),
        intake_id: intake_id.to_string(),
        target: target.to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
        intake,
        files: files.clone(),
    };
    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize bundle manifest: {e}"))?;
    let manifest_path = dir.join("manifest.json");
    std::fs::write(&manifest_path, manifest_json.as_bytes())
        .map_err(|e| format!("Failed to write manifest: {e}"))?;

    Ok(DeployBundle {
        deployment_id,
        directory: dir.to_string_lossy().to_string(),
        target: target.to_string(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        files,
    })
}

/// Tauri command. Writes are gated with `policy:write`; the receipt carries the
/// deployment id and target only — no intake values or paths that could leak
/// local filesystem layout into the ledger.
#[tauri::command(rename_all = "snake_case")]
pub fn deploy_bundle_generate(
    db_path: tauri::State<'_, std::path::PathBuf>,
    intake_id: String,
    target: String,
) -> Result<DeployBundle, String> {
    let conn = Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let actor = effective_actor(&conn);
    authorize(&conn, &actor, "bundle:write")?;
    let bundle = generate_bundle(db_path.as_path(), &intake_id, &target)?;
    emit_receipt(
        &conn,
        "deploy.bundle_generated",
        if actor.is_empty() { None } else { Some(&actor) },
        Some(&bundle.deployment_id),
        &format!("intake={intake_id} target={}", bundle.target),
    );
    Ok(bundle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn seeded_db(dir: &Path) -> PathBuf {
        let db = dir.join("app.db");
        let conn = Connection::open(&db).unwrap();
        ensure_tables(&conn).unwrap();
        conn.execute(
            "INSERT INTO use_cases
                (id, owner, use_case, data_class, traffic, model_preference, baseline_json,
                 tier, status, created_at, updated_at)
             VALUES ('uc-1', 'alice@example.com', 'Support copilot', 'internal', '10 rps',
                     'llama3.2:1b', ?1, 'tier1', 'approved', '2026-01-01T00:00:00+00:00',
                     '2026-01-01T00:00:00+00:00')",
            params![r#"{"manual_hours":12,"secret":"ollm_live_supersecret"}"#],
        )
        .unwrap();
        drop(conn);
        db
    }

    #[test]
    fn bundle_files_have_matching_sha256_manifest() {
        let dir = tempdir().unwrap();
        let db = seeded_db(dir.path());
        let bundle = generate_bundle(&db, "uc-1", "helm").unwrap();
        assert!(Path::new(&bundle.manifest_path).exists());
        assert_eq!(bundle.files.len(), 2);
        for file in &bundle.files {
            let full = Path::new(&bundle.directory).join(&file.path);
            let bytes = std::fs::read(&full).unwrap();
            assert_eq!(file.bytes, bytes.len());
            assert_eq!(file.sha256, sha256_hex(&bytes), "{}", file.path);
        }
        let manifest: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&bundle.manifest_path).unwrap()).unwrap();
        assert_eq!(manifest["deployment_id"], bundle.deployment_id);
        assert_eq!(manifest["files"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn bundle_substitutes_values_and_never_echoes_secrets() {
        let dir = tempdir().unwrap();
        let db = seeded_db(dir.path());
        for target in TARGETS {
            let bundle = generate_bundle(&db, "uc-1", target).unwrap();
            let rendered = std::fs::read_to_string(
                Path::new(&bundle.directory).join(&bundle.files[0].path),
            )
            .unwrap();
            let intake =
                std::fs::read_to_string(Path::new(&bundle.directory).join("intake.json")).unwrap();
            let manifest =
                std::fs::read_to_string(Path::new(&bundle.manifest_path)).unwrap();
            assert!(manifest.contains(&bundle.deployment_id));
            assert!(intake.contains("alice@example.com"));
            assert!(intake.contains("manual_hours"));
            assert!(!intake.contains("ollm_live_supersecret"));
            assert!(!intake.contains("secret\":"));
            assert!(!rendered.contains("ollm_live_supersecret"));
            if target != "ecs" {
                assert!(rendered.contains(&bundle.deployment_id));
                assert!(rendered.contains("Support copilot"));
            }
        }
    }

    #[test]
    fn unsupported_target_and_missing_intake_are_rejected() {
        let dir = tempdir().unwrap();
        let db = seeded_db(dir.path());
        assert!(generate_bundle(&db, "uc-1", "kubernetes").is_err());
        assert!(generate_bundle(&db, "missing", "helm").is_err());
    }

    #[test]
    fn sanitizer_redacts_secret_shaped_words() {
        let clean = sanitize_value("alice\nexample.com ollm_live_abc123", 500);
        assert!(!clean.contains('\n'));
        assert!(clean.contains("[REDACTED]"));
        assert!(!clean.contains("ollm_live_abc123"));
    }
}
