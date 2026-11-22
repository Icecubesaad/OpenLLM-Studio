//! Compliance Passport — a signed, verifiable evidence bundle for the PROVE
//! pillar. It composes the device's real data inventory, audit-chain state and
//! control mappings into one canonical JSON document signed with the same
//! device Ed25519 key used for Action Receipts.
//!
//! This is evidence for an assessor, not a certification.

use crate::audit_logger::{
    self, AuditExportFormat, ChainVerification,
};
use crate::compliance_reports;
use crate::egress;
use crate::error::AppError;
use crate::model_store;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

const DISCLAIMER: &str = "This Compliance Passport is a device-generated evidence summary. It is not a certification or legal advice. Controls marked 'self-attested' were not independently verified at generation time.";

/// The SBOM pipeline is not wired into the build yet. The digest derived from
/// this marker is intentionally unsigned-as-evidence: `sbom_generated: false`
/// and `sbom_status: "placeholder"` travel with it so no consumer can present
/// the hash as a real software bill of materials.
const SBOM_PLACEHOLDER_MARKER: &[u8] = b"SBOM_NOT_GENERATED_PLACEHOLDER";

/// Surfaced by `verify_passport` whenever the SBOM status is not `"generated"`.
const SBOM_PLACEHOLDER_REASON: &str = "SBOM not generated (placeholder digest)";

/// P3/P1 hardening: append-only triggers for the receipt ledger. Included here
/// (rather than in the startup migration runner) so normal UPDATE-based
/// maintenance keeps working until an administrator opts in.
const APPEND_ONLY_SQL: &str = include_str!("../migrations/044_append_only_evidence.sql");
const DROP_APPEND_ONLY_SQL: &str = "DROP TRIGGER IF EXISTS trg_audit_events_no_update; \
     DROP TRIGGER IF EXISTS trg_audit_events_no_delete;";

/// A control with its cross-framework mapping.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ComplianceControl {
    pub id: String,
    pub title: String,
    /// Framework references, e.g. "NIST AI 600-1 MEASURE 2.6".
    pub frameworks: Vec<String>,
    /// Where the evidence for this control can be found in the passport.
    pub evidence: String,
    pub status: String,
}

/// Signed evidence bundle describing this device's posture.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompliancePassport {
    pub generated_at: String,
    pub product: Value,
    pub data_inventory: Value,
    pub posture: Value,
    pub controls: Vec<ComplianceControl>,
    pub audit_chain: ChainVerification,
    /// Raw SBOM digest. Meaningless while `sbom_generated` is false.
    pub sbom_hash: String,
    /// `"generated"` only when a real, reproducible SBOM was produced.
    #[serde(default)]
    pub sbom_status: String,
    /// False for the placeholder digest; consumers must not treat `sbom_hash`
    /// as evidence while this is false.
    #[serde(default)]
    pub sbom_generated: bool,
    pub approved_models: Vec<String>,
    pub classification_policy: Value,
    /// Real egress policy snapshot taken at generation time.
    #[serde(default)]
    pub egress_policy: Value,
    /// Models actually installed on this device at generation time.
    #[serde(default)]
    pub installed_models: Vec<String>,
    /// `pinned` when a trust anchor is configured, otherwise `self-attested`.
    #[serde(default)]
    pub signature_trust: String,
    pub disclaimer: String,
    /// Base64 Ed25519 signature over the canonical JSON of every field above.
    pub signature: Option<String>,
    /// Hex public key that produced `signature`.
    pub signing_public_key: String,
}

/// Outcome of verifying a passport's signature and self-reported checks.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PassportVerification {
    pub valid: bool,
    pub signature_valid: bool,
    pub chain_valid: bool,
    /// `pinned` when verification used the configured trust anchor.
    #[serde(default)]
    pub trust: String,
    /// Whether the passport carried a real SBOM. `valid` only reports
    /// cryptographic integrity; check this before treating `sbom_hash` as
    /// evidence.
    #[serde(default)]
    pub sbom_generated: bool,
    /// All verification observations, including the SBOM placeholder caveat.
    pub reasons: Vec<String>,
}

/// Deterministic JSON serialization: objects sorted by key, arrays in order.
fn canonical_json(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .into_iter()
                .map(|k| format!("{}:{}", json_string(k), canonical_json(&map[k])))
                .collect();
            format!("{{{}}}", parts.join(","))
        }
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(canonical_json).collect::<Vec<_>>().join(",")
        ),
        Value::String(s) => json_string(s),
        other => other.to_string(),
    }
}

fn json_string(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

fn approved_models(conn: &Connection) -> Vec<String> {
    let mut models = Vec::new();
    if table_exists(conn, "approved_models") {
        let column = if column_exists(conn, "approved_models", "model_id") {
            "model_id"
        } else if column_exists(conn, "approved_models", "name") {
            "name"
        } else {
            "id"
        };
        if let Ok(mut stmt) = conn.prepare(&format!("SELECT CAST({column} AS TEXT) FROM approved_models ORDER BY 1 LIMIT 1000")) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                models.extend(rows.flatten());
            }
        }
    }
    models
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> bool {
    let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({table})")) else {
        return false;
    };
    let names: Vec<String> = match stmt.query_map([], |r| r.get::<_, String>(1)) {
        Ok(rows) => rows.flatten().collect(),
        Err(_) => return false,
    };
    names.iter().any(|name| name == column)
}

/// Control statuses are derived from real runtime checks where one exists.
/// Where the app has no verifiable check yet, the status is honestly reported
/// as `self-attested` rather than `implemented`.
fn control_list(
    chain: &ChainVerification,
    trust: &str,
    egress_enabled: bool,
) -> Vec<ComplianceControl> {
    let audit_status = if chain.valid && chain.signature_valid {
        "verified"
    } else {
        "failed"
    };
    vec![
        ComplianceControl {
            id: "GOV-1".to_string(),
            title: "AI governance and accountable ownership".to_string(),
            frameworks: vec![
                "NIST AI 600-1 GOVERN 1.1".to_string(),
                "ISO 42001 A.4.1".to_string(),
                "EU AI Act Art 9".to_string(),
            ],
            evidence: "product, posture".to_string(),
            status: "self-attested".to_string(),
        },
        ComplianceControl {
            id: "INV-1".to_string(),
            title: "Inventory of models and local data stores".to_string(),
            frameworks: vec![
                "NIST AI 600-1 MAP 2.1".to_string(),
                "ISO 42001 A.5.2".to_string(),
                "HIPAA 164.312(a)(1)".to_string(),
            ],
            evidence: "data_inventory, installed_models, approved_models".to_string(),
            status: "verified".to_string(),
        },
        ComplianceControl {
            id: "AUD-1".to_string(),
            title: "Tamper-evident action receipts with chain and signature verification".to_string(),
            frameworks: vec![
                "NIST AI 600-1 MEASURE 2.6".to_string(),
                "HIPAA 164.312(b)".to_string(),
                "EU AI Act Art 72".to_string(),
                "ISO 42001 A.6.1.4".to_string(),
            ],
            evidence: "audit_chain".to_string(),
            status: audit_status.to_string(),
        },
        ComplianceControl {
            id: "AC-1".to_string(),
            title: "Role-based access and roster review".to_string(),
            frameworks: vec![
                "HIPAA 164.312(a)(1)".to_string(),
                "EU AI Act Art 10".to_string(),
                "ISO 42001 A.8.2".to_string(),
            ],
            evidence: "posture.roster".to_string(),
            status: "self-attested".to_string(),
        },
        ComplianceControl {
            id: "EGRESS-1".to_string(),
            title: "Enforced egress allowlist / no-egress posture".to_string(),
            frameworks: vec![
                "HIPAA 164.312(e)(1)".to_string(),
                "ISO 42001 A.8.2".to_string(),
            ],
            evidence: "egress_policy".to_string(),
            status: if egress_enabled {
                "verified".to_string()
            } else {
                "self-attested".to_string()
            },
        },
        ComplianceControl {
            id: "NOTARY-1".to_string(),
            title: "Model / runtime supply-chain verification before load".to_string(),
            frameworks: vec![
                "NIST AI 600-1 MEASURE 2.6".to_string(),
                "ISO 42001 A.8.3".to_string(),
            ],
            evidence: "signature_trust, installed_models".to_string(),
            status: trust.to_string(),
        },
        ComplianceControl {
            id: "IR-1".to_string(),
            title: "Post-market monitoring and incident response".to_string(),
            frameworks: vec![
                "NIST AI 600-1 MANAGE 2.2".to_string(),
                "HIPAA 164.312(e)(1)".to_string(),
                "EU AI Act Art 72 / Art 73".to_string(),
                "ISO 42001 A.7.5".to_string(),
            ],
            evidence: "audit_chain, disclaimer".to_string(),
            status: "self-attested".to_string(),
        },
    ]
}

/// Real installed-model inventory: the database's sibling `models` directory
/// (the default runtime root) plus the platform app-data model directory.
fn installed_model_names(db_path: &Path) -> Vec<String> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Some(parent) = db_path.parent() {
        roots.push(parent.join("models"));
    }
    if let Some(base) = dirs::data_local_dir().or_else(|| dirs::data_dir()) {
        let candidate = base.join("openllm-studio").join("models");
        if !roots.contains(&candidate) {
            roots.push(candidate);
        }
    }

    let mut names = Vec::new();
    for root in &roots {
        if let Ok(models) = model_store::list_installed_models(root) {
            for model in models {
                if !names.contains(&model.name) {
                    names.push(model.name);
                }
            }
        }
    }
    names.sort();
    names
}

/// Build the signed Compliance Passport for the database at `db_path` and
/// return pretty-printed JSON.
pub fn build_compliance_passport(db_path: &Path) -> Result<String, AppError> {
    let conn = Connection::open(db_path)?;
    audit_logger::ensure_table(&conn)?;

    let chain = audit_logger::verify_chain(&conn)?;
    let public_key = audit_logger::receipt_public_key_hex()?;
    // SBOM hash is a placeholder until a reproducible SBOM pipeline is wired
    // into the build. The status flags are signed alongside it so a consumer
    // cannot quietly relabel the placeholder digest as real evidence.
    let sbom_hash = sha256_hex(SBOM_PLACEHOLDER_MARKER);
    let sbom_status = "placeholder".to_string();
    let sbom_generated = false;

    // Real runtime facts. Each is covered by the signature below.
    let signature_trust = crate::signature_trust::trust_level().to_string();
    let egress_policy = serde_json::to_value(egress::get_egress_policy())?;
    let installed_models = installed_model_names(db_path);
    let egress_enabled = egress_policy
        .get("enabled")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);

    let mut passport = CompliancePassport {
        generated_at: chrono::Utc::now().to_rfc3339(),
        product: json!({
            "name": env!("CARGO_PKG_NAME"),
            "version": env!("CARGO_PKG_VERSION"),
        }),
        data_inventory: compliance_reports::data_inventory(&conn),
        posture: json!({
            "asset": {
                "host": "local device",
                "storage": "SQLite database on this device",
                "data_at_rest": "local file system; OS account protections apply"
            },
            "network": {
                "inference": "local by default",
                "egress": serde_json::json!({
                    "enforcement": "egress policy engine",
                    "enabled": egress_enabled,
                    "deny_all": egress_policy.get("deny_all").and_then(|v| v.as_bool()).unwrap_or(false),
                    "allowlist_size": egress_policy
                        .get("allowlist")
                        .and_then(|v| v.as_array())
                        .map(Vec::len)
                        .unwrap_or(0),
                }),
                "open_ports": []
            },
            "roster": compliance_reports::roster_summary(&conn),
        }),
        controls: control_list(&chain, &signature_trust, egress_enabled),
        audit_chain: chain,
        sbom_hash,
        sbom_status,
        sbom_generated,
        approved_models: approved_models(&conn),
        classification_policy: json!({
            "levels": ["public", "internal", "confidential"],
            "default": "internal",
            "module": "classification",
            "rules": [
                "conversation and agent content is internal by default",
                "PHI/PII patterns escalate content to confidential",
                "confidential content stays on local providers unless a pinned policy explicitly opts in",
                "audit receipts are retained and chained; erasure is logged"
            ]
        }),
        egress_policy,
        installed_models,
        signature_trust,
        disclaimer: DISCLAIMER.to_string(),
        signature: None,
        signing_public_key: public_key,
    };

    let unsigned = serde_json::to_value(&passport)?;
    let digest = sha256_hex(canonical_json(&unsigned).as_bytes());
    let key = audit_logger::load_or_create_signing_key()?;
    passport.signature = Some(audit_logger::sign_hash(&key, &digest)?);

    Ok(serde_json::to_string_pretty(&passport)?)
}

/// Verify a passport's signature and the self-reported chain result.
///
/// Every field except `signature` is covered by the signature, so changing any
/// field invalidates the passport.
pub fn verify_passport(json: &str) -> Result<PassportVerification, AppError> {
    let mut value: Value = serde_json::from_str(json)?;
    let signature = value
        .get("signature")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let public_key = value
        .get("signing_public_key")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let mut reasons = Vec::new();

    // Digest of the signed form (signature excluded). Kept so the same digest
    // can be checked against the pinned trust anchor below.
    let digest_hex = if signature.is_some() && public_key.is_some() {
        value["signature"] = Value::Null; // excluded from the signed form
        Some(sha256_hex(canonical_json(&value).as_bytes()))
    } else {
        None
    };

    let signature_valid = match (&signature, &public_key, &digest_hex) {
        (Some(sig), Some(pubkey), Some(digest)) => {
            match audit_logger::verify_signature_with_public_key(pubkey, digest, sig) {
                Ok(true) => true,
                Ok(false) => {
                    reasons.push("Passport signature does not match its contents".to_string());
                    false
                }
                Err(e) => {
                    reasons.push(format!("Passport signature could not be verified: {e}"));
                    false
                }
            }
        }
        _ => {
            reasons.push("Passport is missing its signature or public key".to_string());
            false
        }
    };

    // P2 — pinned trust check. With no configured anchor we keep the original
    // self-consistency verification and label the result accordingly.
    let configured_trust = crate::signature_trust::pinned_public_key_hex().ok();
    let trust = if configured_trust.is_some() {
        "pinned"
    } else {
        "self-attested"
    }
    .to_string();
    let mut trust_ok = true;
    if let (Some(pinned), Some(sig), Some(digest)) = (
        configured_trust.as_ref(),
        signature.as_ref(),
        digest_hex.as_ref(),
    ) {
        let payload = hex::decode(digest).unwrap_or_default();
        if !crate::signature_trust::verify_with_pinned_key(pinned, sig, &payload) {
            reasons.push("Passport signer is not the pinned trust anchor".to_string());
            trust_ok = false;
        }
    }
    if let Some(claimed) = value.get("signature_trust").and_then(|v| v.as_str()) {
        if claimed != trust {
            reasons.push(format!(
                "Passport claims trust '{claimed}' but the verifier has '{trust}'"
            ));
            trust_ok = false;
        }
    }

    let chain_valid = value
        .get("audit_chain")
        .and_then(|c| c.get("valid"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !chain_valid {
        reasons.push("Passport reports a failed audit chain".to_string());
    }

    let has_disclaimer = value
        .get("disclaimer")
        .and_then(|v| v.as_str())
        .map(|s| s.to_lowercase().contains("not a certification"))
        .unwrap_or(false);
    if !has_disclaimer {
        reasons.push("Passport is missing the required disclaimer".to_string());
    }

    // Evidence honesty: the SBOM digest is a deterministic placeholder until a
    // reproducible SBOM pipeline exists. Report that explicitly instead of
    // letting a consumer read `sbom_hash` as a real software inventory.
    let sbom_generated = value
        .get("sbom_generated")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let sbom_status = value
        .get("sbom_status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let sbom_is_evidence = sbom_generated && sbom_status == "generated";
    if !sbom_is_evidence {
        reasons.push(SBOM_PLACEHOLDER_REASON.to_string());
    }

    let parsed: CompliancePassport = serde_json::from_value(value)?;
    if parsed.controls.is_empty() {
        reasons.push("Passport has no control mappings".to_string());
    }

    // `valid` is the cryptographic integrity verdict. The SBOM caveat is
    // deliberate metadata rather than a tamper signal, so it is reported in
    // `reasons` + `sbom_generated` without turning a correctly signed passport
    // into a "signature invalid" result. Consumers must read both fields.
    let integrity_valid = signature_valid
        && chain_valid
        && has_disclaimer
        && trust_ok
        && !parsed.controls.is_empty()
        && !reasons.iter().any(|reason| reason != SBOM_PLACEHOLDER_REASON);

    Ok(PassportVerification {
        valid: integrity_valid,
        signature_valid,
        chain_valid,
        trust,
        sbom_generated: sbom_is_evidence,
        reasons,
    })
}

// ── Append-only receipt ledger ────────────────────────────────────────────

/// Toggle the append-only triggers on `audit_events`.
///
/// The triggers are intentionally NOT installed at startup: normal maintenance
/// (including legacy migration) updates receipt rows. An administrator or a
/// governance workflow opts in once the ledger is healthy.
pub fn set_audit_readonly(db_path: &Path, enabled: bool) -> Result<(), AppError> {
    let conn = Connection::open(db_path)?;
    audit_logger::ensure_table(&conn)?;
    conn.execute_batch(if enabled {
        APPEND_ONLY_SQL
    } else {
        DROP_APPEND_ONLY_SQL
    })?;
    Ok(())
}

/// Whether the append-only triggers are currently installed.
pub fn audit_readonly_enabled(db_path: &Path) -> Result<bool, AppError> {
    let conn = Connection::open(db_path)?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' \
         AND name IN ('trg_audit_events_no_update', 'trg_audit_events_no_delete')",
        [],
        |row| row.get(0),
    )?;
    Ok(count == 2)
}

// ── Authorization ─────────────────────────────────────────────────────────

/// Evidence reads/exports are permission-gated once governance is configured.
/// Standalone installs keep the existing local-operator UX (the helper logs a
/// warning in that case). The actor is the local profile email — an untrusted
/// claim that RBAC resolves against the roster / owner / SSO session.
fn require_evidence_permission(
    db_path: &Path,
    permission: crate::team_host::rbac::Permission,
) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)
        .map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::rbac::require_actor_permission_from_profile(&conn, permission)
        .map_err(|e| e.to_string())
}

// ── Tauri commands ────────────────────────────────────────────────────────
// The db_path is injected via Tauri State, matching the other DB-backed
// command modules. Register these handlers in lib.rs::generate_handler!.

/// Generate a fresh signed Compliance Passport as pretty JSON.
#[tauri::command(rename_all = "snake_case")]
pub fn generate_compliance_passport(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<String, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    build_compliance_passport(db_path.as_path()).map_err(|e| e.to_string())
}

/// Verify a passport JSON document supplied by the caller.
#[tauri::command(rename_all = "snake_case")]
pub fn verify_passport_json(json: String) -> Result<PassportVerification, String> {
    verify_passport(&json).map_err(|e| e.to_string())
}

/// Verify the tamper-evident receipt ledger in the managed database.
#[tauri::command(rename_all = "snake_case")]
pub fn verify_audit_chain(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<ChainVerification, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::AuditRead)?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    audit_logger::verify_chain(&conn).map_err(|e| e.to_string())
}

/// Enable or disable the append-only triggers on the receipt ledger.
/// Registered as `audit_set_readonly`.
#[tauri::command(rename_all = "snake_case")]
pub fn audit_set_readonly(
    db_path: tauri::State<'_, std::path::PathBuf>,
    enabled: bool,
) -> Result<(), String> {
    require_evidence_permission(
        db_path.as_path(),
        crate::team_host::rbac::Permission::PolicyWrite,
    )?;
    set_audit_readonly(db_path.as_path(), enabled).map_err(|e| e.to_string())
}

/// Export the signed receipt ledger. `format` is "json" or "csv".
#[tauri::command(rename_all = "snake_case")]
pub fn export_signed_receipts(
    db_path: tauri::State<'_, std::path::PathBuf>,
    format: String,
) -> Result<String, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    let format = match format.to_ascii_lowercase().as_str() {
        "json" => AuditExportFormat::Json,
        "csv" => AuditExportFormat::Csv,
        other => return Err(format!("Unsupported receipt export format: {other}")),
    };
    audit_logger::export_chain(&conn, format).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audit_logger::AuditSeverity;
    use tempfile::NamedTempFile;

    fn seeded() -> NamedTempFile {
        let file = NamedTempFile::new().unwrap();
        let conn = Connection::open(file.path()).unwrap();
        conn.execute_batch("CREATE TABLE conversations (id TEXT); INSERT INTO conversations VALUES ('a'), ('b');")
            .unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        audit_logger::log_audit_event(
            &conn,
            "login",
            AuditSeverity::Info,
            Some("u1"),
            None,
            None,
            "ok",
        );
        file
    }

    #[test]
    fn passport_round_trips_and_detects_tampering() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let verification = verify_passport(&json).unwrap();
        assert!(verification.valid, "{:?}", verification.reasons);
        assert!(verification.signature_valid);
        assert!(verification.chain_valid);

        let mut value: Value = serde_json::from_str(&json).unwrap();
        value["data_inventory"]["conversations"] = json!(99);
        let tampered = serde_json::to_string(&value).unwrap();
        let bad = verify_passport(&tampered).unwrap();
        assert!(!bad.valid);
        assert!(!bad.signature_valid);
    }

    #[test]
    fn passport_has_required_sections_and_control_mappings() {
        let db = seeded();
        let value: Value = serde_json::from_str(&build_compliance_passport(db.path()).unwrap()).unwrap();
        assert!(value["generated_at"].is_string());
        assert_eq!(value["data_inventory"]["conversations"], 2);
        assert!(value["posture"]["asset"].is_object());
        assert!(value["posture"]["network"].is_object());
        assert!(value["controls"].as_array().unwrap().len() >= 3);
        assert!(value["sbom_hash"].is_string());
        assert!(value["approved_models"].is_array());
        assert!(value["classification_policy"]["levels"].is_array());
        assert!(value["disclaimer"]
            .as_str()
            .unwrap()
            .contains("not a certification"));
        assert_eq!(value["audit_chain"]["checked"], 1);
    }

    #[test]
    fn passport_flags_placeholder_sbom_and_verifier_surfaces_the_reason() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["sbom_status"], "placeholder");
        assert_eq!(value["sbom_generated"], false);
        assert_eq!(
            value["sbom_hash"],
            sha256_hex(SBOM_PLACEHOLDER_MARKER)
        );

        let verification = verify_passport(&json).unwrap();
        assert_eq!(verification.sbom_generated, false);
        assert!(
            verification
                .reasons
                .iter()
                .any(|reason| reason == SBOM_PLACEHOLDER_REASON),
            "{:?}",
            verification.reasons
        );
        // A correctly signed passport still verifies cryptographically; the
        // SBOM caveat is reported separately rather than faking a failure.
        assert!(verification.valid, "{:?}", verification.reasons);
    }

    #[test]
    fn canonical_json_is_key_order_independent() {
        let a: Value = serde_json::from_str("{\"b\":1,\"a\":[2,{\"d\":4,\"c\":3}]}").unwrap();
        let b: Value = serde_json::from_str("{\"a\":[2,{\"c\":3,\"d\":4}],\"b\":1}").unwrap();
        assert_eq!(canonical_json(&a), canonical_json(&b));
    }

    #[test]
    fn passport_verification_rejects_malformed_json() {
        assert!(verify_passport("not json").is_err());
    }

    #[test]
    fn passport_contains_real_facts_and_honest_statuses() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();

        assert!(value["egress_policy"].is_object());
        assert!(value["egress_policy"]["enabled"].is_boolean());
        assert!(value["installed_models"].is_array());
        assert!(value["signature_trust"].is_string());
        assert!(!value["signature_trust"].as_str().unwrap().is_empty());

        let statuses: Vec<&str> = value["controls"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c.get("status").and_then(|s| s.as_str()))
            .collect();
        assert!(statuses.contains(&"self-attested"));
        assert!(statuses.contains(&"verified"));
        // Disclaimer must still be present and signed.
        assert!(value["disclaimer"]
            .as_str()
            .unwrap()
            .contains("not a certification"));
    }

    #[test]
    fn verification_reports_the_actual_trust_level() {
        // The level depends on the process-wide trust anchor; assert that the
        // verifier reports exactly what generation used (no silent upgrade).
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let verification = verify_passport(&json).unwrap();
        assert_eq!(
            verification.trust,
            crate::signature_trust::trust_level(),
            "{:?}",
            verification.reasons
        );
        if verification.trust == "self-attested" {
            assert!(verification.valid, "{:?}", verification.reasons);
        }
    }

    #[test]
    fn append_only_triggers_block_updates_and_deletes() {
        let db = seeded();
        let conn = Connection::open(db.path()).unwrap();

        assert!(!audit_readonly_enabled(db.path()).unwrap());
        set_audit_readonly(db.path(), true).unwrap();
        assert!(audit_readonly_enabled(db.path()).unwrap());
        // Idempotent re-application.
        set_audit_readonly(db.path(), true).unwrap();

        assert!(conn
            .execute("UPDATE audit_events SET details = 'tampered'", [])
            .is_err());
        assert!(conn
            .execute("DELETE FROM audit_events WHERE id = 1", [])
            .is_err());
        // INSERT (the normal receipt path) must still work.
        audit_logger::log_audit_event(
            &conn,
            "login",
            AuditSeverity::Info,
            Some("u2"),
            None,
            None,
            "ok",
        );

        set_audit_readonly(db.path(), false).unwrap();
        assert!(!audit_readonly_enabled(db.path()).unwrap());
        assert!(conn
            .execute("UPDATE audit_events SET details = 'maintenance'", [])
            .is_ok());
    }
}
