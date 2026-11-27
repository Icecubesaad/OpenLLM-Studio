//! Compliance Passport — a signed, verifiable evidence bundle for the PROVE
//! pillar. It composes the device's real data inventory, audit-chain state and
//! control mappings into one canonical JSON document signed with the same
//! device Ed25519 key used for Action Receipts.
//!
//! This is evidence for an assessor, not a certification.

use crate::audit_logger::{
    self, AuditEvent, AuditExportFormat, AuditSeverity, ChainVerification, GENESIS_HASH,
};
use crate::compliance_reports;
use crate::egress;
use crate::error::AppError;
use crate::model_store;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};

const DISCLAIMER: &str = "This Compliance Passport is a device-generated evidence summary. It is not a certification or legal advice. Controls marked 'self-attested' were not independently verified at generation time.";

/// Embedded, immutable input for the runtime SBOM. Parsing happens at runtime
/// (see `build_sbom`), so the BOM reflects the exact dependency lock of the
/// shipped binary and needs no new crates or build-time codegen.
const CARGO_LOCK: &str = include_str!("../Cargo.lock");

/// Last-resort digest used ONLY if runtime BOM generation fails. It is always
/// accompanied by `sbom_generated: false` and `sbom_status: "placeholder"` so
/// no consumer can present it as a real software bill of materials.
const SBOM_PLACEHOLDER_MARKER: &[u8] = b"SBOM_NOT_GENERATED_PLACEHOLDER";

/// Surfaced by `verify_passport` whenever the SBOM status is not `"generated"`.
const SBOM_PLACEHOLDER_REASON: &str = "SBOM not generated (placeholder digest)";

/// A software bill of materials produced at runtime from the embedded
/// `Cargo.lock`. Intentionally deterministic: no timestamp or random serial is
/// included, so the SHA-256 of `sbom.json` is reproducible across runs of the
/// same build. That reproducibility is what makes the hash usable as evidence.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SbomResult {
    /// Filesystem path the BOM was written to (alongside the evidence/DB).
    pub path: String,
    /// SHA-256 of the exact bytes written to `path`.
    pub sha256: String,
    /// Number of `[[package]]` components parsed from the lock file.
    pub component_count: usize,
    /// The CycloneDX-like BOM document (pretty JSON).
    pub bom_json: String,
    pub status: String,
    pub generated: bool,
}

/// Parse `name`/`version` pairs from a Cargo.lock `[[package]]` block stream.
/// No TOML crate needed — only the two flat lines we care about are read.
fn parse_lock_packages(lock: &str) -> Vec<(String, String)> {
    let mut packages: Vec<(String, String)> = Vec::new();
    let (mut name, mut version) = (String::new(), String::new());
    let flush = |name: &mut String, version: &mut String, out: &mut Vec<(String, String)>| {
        if !name.is_empty() && !version.is_empty() {
            out.push((std::mem::take(name), std::mem::take(version)));
        } else {
            name.clear();
            version.clear();
        }
    };
    for raw in lock.lines() {
        let line = raw.trim();
        if line == "[[package]]" {
            flush(&mut name, &mut version, &mut packages);
            continue;
        }
        if name.is_empty() {
            if let Some(value) = line.strip_prefix("name = ") {
                name = value.trim().trim_matches('"').to_string();
            }
        }
        if version.is_empty() {
            if let Some(value) = line.strip_prefix("version = ") {
                version = value.trim().trim_matches('"').to_string();
            }
        }
    }
    flush(&mut name, &mut version, &mut packages);
    packages.sort();
    packages
}

/// Build a deterministic, CycloneDX-like JSON BOM from the embedded lock file
/// and return `(bom_json, sha256_of_bytes, component_count)`.
fn build_sbom_document() -> Result<(String, String, usize), AppError> {
    let packages = parse_lock_packages(CARGO_LOCK);
    if packages.is_empty() {
        return Err(AppError::RuntimeError(
            "SBOM generation failed: no packages parsed from Cargo.lock".to_string(),
        ));
    }
    let components: Vec<Value> = packages
        .iter()
        .map(|(name, version)| {
            let purl = format!("pkg:cargo/{name}@{version}");
            json!({
                "type": "library",
                "bom-ref": purl,
                "name": name,
                "version": version,
                "purl": purl,
            })
        })
        .collect();
    let count = components.len();
    let bom = json!({
        "bomFormat": "CycloneDX",
        "specVersion": "1.4",
        "version": 1,
        "metadata": {
            "component": {
                "type": "application",
                "name": env!("CARGO_PKG_NAME"),
                "version": env!("CARGO_PKG_VERSION"),
                "bom-ref": format!("pkg:cargo/{}@{}", env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION")),
            },
            // No `timestamp`/`serialNumber`: keeping the document deterministic
            // makes its SHA-256 reproducible and therefore evidence-grade.
            "tools": [{ "vendor": "OpenLLM Studio", "name": "evidence::build_sbom_document" }],
        },
        "components": components,
    });
    let bom_json = serde_json::to_string_pretty(&bom)?;
    let hash = sha256_hex(bom_json.as_bytes());
    Ok((bom_json, hash, count))
}

/// Directory that holds evidence artifacts for a database (its parent folder).
fn evidence_dir(db_path: &Path) -> PathBuf {
    db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Generate a real SBOM, write `sbom.json` alongside the evidence and return
/// its hash plus the document. Used by both the `generate_sbom` command and the
/// production passport path.
pub fn generate_sbom_for_db(db_path: &Path) -> Result<SbomResult, AppError> {
    let (bom_json, sha256, component_count) = build_sbom_document()?;
    let path = evidence_dir(db_path).join("sbom.json");
    std::fs::write(&path, bom_json.as_bytes())?;
    Ok(SbomResult {
        path: path.to_string_lossy().to_string(),
        sha256,
        component_count,
        bom_json,
        status: "generated".to_string(),
        generated: true,
    })
}

/// Result of SBOM resolution for a passport: the real hash on success, or a
/// clearly-labelled placeholder on failure (never silently substituted).
fn passport_sbom(db_path: &Path) -> (String, String, bool) {
    match generate_sbom_for_db(db_path) {
        Ok(sbom) => (sbom.sha256, "generated".to_string(), true),
        Err(e) => {
            eprintln!("[EVIDENCE] SBOM generation failed, using labelled placeholder: {e}");
            (
                sha256_hex(SBOM_PLACEHOLDER_MARKER),
                "placeholder".to_string(),
                false,
            )
        }
    }
}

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
    /// Verdict computed by the generator. A verifier must NOT trust this alone;
    /// `audit_ledger` carries the rows needed to recompute it independently.
    pub audit_chain: ChainVerification,
    /// The complete signed receipt ledger embedded at generation time. Every
    /// row is covered by the passport signature as well as its own receipt
    /// signature, so a verifier can replay the chain without the source DB.
    #[serde(default)]
    pub audit_ledger: Vec<AuditEvent>,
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
    /// Mapping of signed receipt fields to TRACE / RATS / EAT concepts.
    #[serde(default)]
    pub trace_evidence_mapping: Value,
    /// Regulated use-case intake records from `use_case_intake` at generation
    /// time. Empty only when the table could not be read; `use_cases_status`
    /// then says why so an empty array is never passed off as "no use cases".
    #[serde(default)]
    pub use_cases: Vec<crate::use_case_intake::UseCase>,
    /// `captured`, or `unavailable: <reason>` when the intake table could not be
    /// read. Covered by the passport signature.
    #[serde(default)]
    pub use_cases_status: String,
    /// Real audit-ledger configuration: append-only triggers, the global audit
    /// kill switch and the count of rows without a receipt hash. Null values
    /// mean the fact could not be read; `status` explains which.
    #[serde(default)]
    pub audit_config: Value,
    /// Build/runtime provenance: git commit, executable digest and compiler
    /// version. Null fields are explicitly unavailable, never invented.
    #[serde(default)]
    pub build_provenance: Value,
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
    /// `true` only when the chain verdict was recomputed from embedded rows.
    /// A passport without rows is reported as self-reported, never verified.
    #[serde(default)]
    pub chain_independently_verified: bool,
    /// `pinned` when verification used the configured trust anchor,
    /// `self-attested` when no anchor exists, `unverifiable` when a configured
    /// anchor was malformed/unreadable (never silently downgraded).
    #[serde(default)]
    pub trust: String,
    /// Precise anchor state: `provided`, `pinned`, `not_configured`, or
    /// `malformed: <reason>`. Consumers must read this, not infer it from
    /// `trust` alone.
    #[serde(default)]
    pub anchor_status: String,
    /// Whether the passport carried a real SBOM. `valid` only reports
    /// cryptographic integrity; check this before treating `sbom_hash` as
    /// evidence.
    #[serde(default)]
    pub sbom_generated: bool,
    /// All verification observations, including the SBOM placeholder caveat.
    pub reasons: Vec<String>,
}

/// Outcome of verifying the self-contained signature block appended to a PDF
/// passport. `reason` is empty when `valid` is true; `trust` reports the trust
/// anchor actually used by the verifier (`pinned` or `self-attested`), never a
/// claim read out of the document.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfVerification {
    pub valid: bool,
    pub reason: String,
    pub trust: String,
}

/// Deterministic JSON serialization: objects sorted by key, arrays in order.
///
/// Public so the standalone verifier can reproduce the signed digest without
/// depending on this process's environment or signing key.
pub fn canonical_json(value: &Value) -> String {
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

/// TRACE / RATS / EAT mapping for the receipt ledger.
///
/// "Verifiable runtime evidence" (TRACE) is expressed here as the chain of
/// signed receipts the device actually emitted at runtime. IETF RATS
/// (Remote ATtestation ProcedureS) defines the roles and artefacts; IETF EAT
/// (Entity Attestation Token) defines the claim vocabulary. Mapping one signed
/// passport onto all three lets an assessor see exactly which runtime
/// observation backs which attestation claim:
///
/// | Receipt field         | TRACE concept         | RATS artefact / role | EAT claim              |
/// |-----------------------|-----------------------|----------------------|------------------------|
/// | `id`, `chain_index`   | evidence sequence     | Evidence             | `seq`, `nonce`         |
/// | `event_type`          | measured event        | Evidence (claim)     | `event`                |
/// | `actor_id`            | attesting subject     | Attester             | `sub`                  |
/// | `created_at`          | observation time      | Evidence             | `iat`                  |
/// | `integrity_hash`      | measurement / digest  | Evidence             | `measurement`          |
/// | `receipt_sig`         | signed evidence       | Attester signature   | `sig`                  |
/// | `prev_hash` link      | evidence chain        | Evidence             | `chain`                |
/// | `audit_chain.valid`   | appraisal result      | Verifier / Results   | `verification_result`  |
///
/// `export_trace_evidence` bundles this mapping with the *real* signed ledger,
/// so each claim above is backed by a receipt the device signed — not by a
/// claim that the capability merely exists.
fn trace_evidence_mapping(chain: &ChainVerification) -> Value {
    json!({
        "standard_profiles": {
            "trace": "Verifiable runtime evidence (signed receipt chain emitted by this device)",
            "rats": "IETF RATS: Attester produces Evidence; Verifier produces Attestation Results",
            "eat": "IETF EAT: Entity Attestation Token claim vocabulary",
        },
        "receipt_field_mapping": {
            "id":          { "trace": "evidence identifier",   "rats": "Evidence",           "eat": "nonce" },
            "chain_index": { "trace": "evidence sequence",      "rats": "Evidence",           "eat": "seq" },
            "event_type":  { "trace": "measured runtime event", "rats": "Evidence (claim)",   "eat": "event" },
            "actor_id":    { "trace": "attesting subject",      "rats": "Attester",           "eat": "sub" },
            "created_at":  { "trace": "observation time",       "rats": "Evidence",           "eat": "iat" },
            "integrity_hash": { "trace": "measurement digest",  "rats": "Evidence",           "eat": "measurement" },
            "receipt_sig": { "trace": "signed evidence",        "rats": "Attester signature", "eat": "sig" },
            "prev_hash":   { "trace": "evidence chain link",    "rats": "Evidence",           "eat": "chain" },
        },
        "appraisal": {
            "trace": "chain verification result",
            "rats": "Verifier / Attestation Results",
            "eat": "verification_result",
            "checked_receipts": chain.checked,
            "chain_valid": chain.valid,
            "signature_valid": chain.signature_valid,
            "root_hash": chain.root_hash,
            "failed_indexes": chain.failed_indexes,
        },
        "evidence_source": "audit_events (append-only signed receipt ledger on this device)",
    })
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

/// Real audit-ledger configuration snapshot. Every value is read at passport
/// generation time; a failed read is `null` (with `status` naming the partial
/// capture) rather than a plausible-looking default.
fn audit_config_snapshot(db_path: &Path, conn: &Connection) -> Value {
    let append_only = match audit_readonly_enabled(db_path) {
        Ok(enabled) => json!(enabled),
        Err(error) => {
            eprintln!("[EVIDENCE] append-only trigger state unavailable: {error}");
            Value::Null
        }
    };
    // Pre-chain rows had no integrity hash at all. Counting them tells an
    // assessor how much of this ledger predates signed receipts.
    let legacy_unhashed_rows = match conn.query_row(
        "SELECT COUNT(*) FROM audit_events WHERE integrity_hash IS NULL OR integrity_hash = ''",
        [],
        |row| row.get::<_, i64>(0),
    ) {
        Ok(count) => json!(count),
        Err(error) => {
            eprintln!("[EVIDENCE] legacy unhashed row count unavailable: {error}");
            Value::Null
        }
    };
    let status = if append_only.is_null() || legacy_unhashed_rows.is_null() {
        "partial: one or more facts could not be read (see null fields)"
    } else {
        "captured"
    };
    json!({
        "append_only": append_only,
        "audit_disabled": audit_logger::audit_disabled(),
        "legacy_unhashed_rows": legacy_unhashed_rows,
        "status": status,
    })
}

/// Build/runtime provenance. `git_sha` and `rustc_version` come from build.rs
/// (`option_env!`); `binary_sha256` is computed from the executable actually
/// running when the passport was generated. Unavailable values stay null.
fn build_provenance_snapshot() -> Value {
    let git_sha = option_env!("OPENLLM_GIT_SHA")
        .map(str::trim)
        .filter(|sha| sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()));
    let rustc_version = option_env!("OPENLLM_RUSTC_VERSION")
        .map(str::trim)
        .filter(|version| !version.is_empty());
    let binary_sha256 = match std::env::current_exe() {
        Ok(path) => match std::fs::read(&path) {
            Ok(bytes) => Some(sha256_hex(&bytes)),
            Err(error) => {
                eprintln!("[EVIDENCE] cannot hash running executable: {error}");
                None
            }
        },
        Err(error) => {
            eprintln!("[EVIDENCE] cannot locate running executable: {error}");
            None
        }
    };
    let status = if git_sha.is_some() && rustc_version.is_some() && binary_sha256.is_some() {
        "captured"
    } else {
        "partial: one or more fields were unavailable at build/generation time (see null fields)"
    };
    json!({
        "git_sha": git_sha,
        "binary_sha256": binary_sha256,
        "rustc_version": rustc_version,
        "binary_sha256_source": "SHA-256 of std::env::current_exe() read at passport generation time",
        "status": status,
    })
}

/// Build the signed Compliance Passport for the database at `db_path` and
/// return pretty-printed JSON.
pub fn build_compliance_passport(db_path: &Path) -> Result<String, AppError> {
    let conn = Connection::open(db_path)?;
    audit_logger::ensure_table(&conn)?;

    let chain = audit_logger::verify_chain(&conn)?;
    // Embed the actual rows so a verifier can replay every hash / link /
    // signature instead of trusting the `chain.valid` claim below.
    let mut audit_ledger = audit_logger::query_audit_events(&conn, None)?;
    audit_ledger.sort_by_key(|event| event.id);
    let public_key = audit_logger::receipt_public_key_hex()?;
    // Generate a REAL, reproducible SBOM from the embedded Cargo.lock and sign
    // its digest into the passport. On the unlikely event of a BOM failure we
    // fall back to a clearly-labelled placeholder (never a silent substitution).
    let (sbom_hash, sbom_status, sbom_generated) = passport_sbom(db_path);
    let trace_map = trace_evidence_mapping(&chain);

    // Real runtime facts. Each is covered by the signature below.
    let signature_trust = crate::signature_trust::trust_level().to_string();
    // Real egress snapshot from the enforced policy engine. An empty
    // `open_ports` array would be a fabricated claim: the app has no listener
    // port inventory API, so report `null` with an explicit reason instead.
    let egress_snapshot = egress::egress_snapshot();
    let egress_policy = serde_json::to_value(&egress_snapshot)?;
    let installed_models = installed_model_names(db_path);
    let egress_enabled = egress_snapshot.enabled;
    // Bind the regulated use case(s) to this evidence pack. A failed read is
    // reported explicitly instead of presenting an empty array as "no cases".
    let (use_cases, use_cases_status) = match crate::use_case_intake::list_intakes(&conn) {
        Ok(records) => (records, "captured".to_string()),
        Err(error) => {
            eprintln!("[EVIDENCE] use-case intake records unavailable: {error}");
            (Vec::new(), format!("unavailable: {error}"))
        }
    };
    let audit_config = audit_config_snapshot(db_path, &conn);
    let build_provenance = build_provenance_snapshot();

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
                // No listener-port inventory is exposed by this runtime. A
                // hard-coded [] would be fabricated evidence, so keep it null
                // and say why; the enforceable egress facts come from the
                // real policy snapshot below.
                "open_ports": Value::Null,
                "open_ports_status": "unavailable",
                "open_ports_reason": "The app has no listener-port inventory API; an empty array would be fabricated. Egress policy snapshot is recorded in egress_policy and posture.network.egress.",
                "egress_snapshot": {
                    "enabled": egress_snapshot.enabled,
                    "deny_all": egress_snapshot.deny_all,
                    "allowlist": egress_snapshot.allowlist,
                }
            },
            "roster": compliance_reports::roster_summary(&conn),
        }),
        controls: control_list(&chain, &signature_trust, egress_enabled),
        audit_chain: chain,
        audit_ledger,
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
        trace_evidence_mapping: trace_map,
        use_cases,
        use_cases_status,
        audit_config,
        build_provenance,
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

/// Replay the chain checks from an embedded ledger instead of trusting the
/// generator's `audit_chain.valid` claim.
///
/// The checks mirror `audit_logger::verify_chain`: chained hash, prev-hash
/// link, Ed25519 receipt signature, legacy-row fallback and the contiguous
/// 1..N chain-index sequence. The verifying key is passed in so an off-device
/// verifier can use the passport's key or, when configured, the pinned anchor.
pub fn verify_ledger_rows(
    rows: &[AuditEvent],
    public_key_hex: &str,
) -> Result<ChainVerification, AppError> {
    let mut events = rows.to_vec();
    events.sort_by_key(|event| event.id);

    let mut failed_indexes = Vec::new();
    let mut signature_valid = true;
    let mut previous_hash: Option<String> = None;
    let mut hash_preimage: Vec<String> = Vec::with_capacity(events.len());

    for event in &events {
        let stored = event.integrity_hash.clone().unwrap_or_default();
        hash_preimage.push(stored.clone());
        let index = event.chain_index.unwrap_or(event.id);
        let mut ok = true;

        if event.chain_index.is_some() {
            ok &= stored == event.compute_integrity_hash();
            let expected_prev = previous_hash
                .as_deref()
                .filter(|hash| !hash.is_empty())
                .unwrap_or(GENESIS_HASH);
            ok &= event.prev_hash.as_deref() == Some(expected_prev);

            match (&event.receipt_sig, event.integrity_hash.as_deref()) {
                (Some(sig), Some(hash)) => {
                    match audit_logger::verify_signature_with_public_key(public_key_hex, hash, sig) {
                        Ok(true) => {}
                        _ => {
                            ok = false;
                            signature_valid = false;
                        }
                    }
                }
                _ => {
                    ok = false;
                    signature_valid = false;
                }
            }
        } else if !stored.is_empty() && stored != GENESIS_HASH {
            let mut legacy_ok = stored == event.compute_legacy_hash()
                || stored == event.compute_integrity_hash();
            if !legacy_ok {
                let mut probe = event.clone();
                for candidate in 0..=(events.len() as i64 + 1) {
                    probe.chain_index = Some(candidate);
                    if stored == probe.compute_integrity_hash() {
                        legacy_ok = true;
                        break;
                    }
                }
            }
            ok &= legacy_ok;
        }

        if !ok {
            failed_indexes.push(index);
        }
        previous_hash = Some(stored);
    }

    let mut indexes: Vec<i64> = events.iter().filter_map(|event| event.chain_index).collect();
    indexes.sort_unstable();
    for (position, index) in indexes.iter().copied().enumerate() {
        if index != position as i64 + 1 && !failed_indexes.contains(&index) {
            failed_indexes.push(index);
        }
    }

    Ok(ChainVerification {
        checked: events.len(),
        valid: failed_indexes.is_empty(),
        failed_indexes,
        root_hash: sha256_hex(hash_preimage.join("\u{1f}").as_bytes()),
        signature_valid,
    })
}

/// Verify a passport's signature, pinned trust and *recomputed* chain.
///
/// Every field except `signature` is covered by the signature, so changing any
/// field invalidates the passport. `audit_chain` from the generator is only
/// compared against the recomputed result — it is never taken at face value.
pub fn verify_passport(json: &str) -> Result<PassportVerification, AppError> {
    // Use the status-aware lookup: a present-but-malformed anchor is a trust
    // configuration failure and must fail closed with an explicit reason,
    // never degrade into a self-attested verdict.
    let anchor = match crate::signature_trust::pinned_anchor_status() {
        crate::signature_trust::AnchorStatus::Configured(hex) => Some(hex),
        crate::signature_trust::AnchorStatus::NotConfigured { .. } => None,
        crate::signature_trust::AnchorStatus::Malformed(error) => {
            return Err(AppError::RuntimeError(format!(
                "Cannot verify passport: pinned trust anchor is unusable: {error}"
            )))
        }
    };
    verify_passport_with_anchor(json, anchor.as_deref())
}

/// Portable form of [`verify_passport`] used by the standalone verifier.
/// `pinned_anchor` overrides the process environment with an explicitly
/// supplied trust anchor; `None` falls back to the configured one.
pub fn verify_passport_with_anchor(
    json: &str,
    pinned_anchor: Option<&str>,
) -> Result<PassportVerification, AppError> {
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

    // P2 — pinned trust check. An explicitly supplied anchor is authoritative;
    // otherwise the process anchor is classified with `pinned_anchor_status`
    // so a malformed anchor fails closed instead of masquerading as
    // "self-attested" (which would be a false statement about trust).
    let (configured_trust, trust, anchor_status) = match pinned_anchor {
        Some(anchor) => (Some(anchor.to_string()), "pinned", "provided".to_string()),
        None => match crate::signature_trust::pinned_anchor_status() {
            crate::signature_trust::AnchorStatus::Configured(hex) => {
                (Some(hex), "pinned", "pinned".to_string())
            }
            crate::signature_trust::AnchorStatus::NotConfigured { .. } => {
                (None, "self-attested", "not_configured".to_string())
            }
            crate::signature_trust::AnchorStatus::Malformed(error) => {
                reasons.push(format!("Pinned trust anchor is unusable: {error}"));
                (None, "unverifiable", format!("malformed: {error}"))
            }
        },
    };
    let mut trust_ok = trust != "unverifiable";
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

    // A pinned anchor that does not match the embedded signer downgrades the
    // whole document, including the chain: receipts signed by another key
    // cannot be attributed to the pinned trust anchor.
    if let (Some(pinned), Some(embedded)) = (configured_trust.as_ref(), public_key.as_ref()) {
        if pinned != embedded {
            reasons.push(
                "Pinned trust anchor does not match the passport's receipt signer".to_string(),
            );
            trust_ok = false;
        }
    }

    // Independent chain check: replay the embedded rows; never accept the
    // generator's `audit_chain.valid` as the verdict.
    let claimed_chain: Option<ChainVerification> = value
        .get("audit_chain")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .ok()
        .flatten();
    let ledger_rows: Vec<AuditEvent> = value
        .get("audit_ledger")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .cloned()
                .map(serde_json::from_value::<AuditEvent>)
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()
        .unwrap_or_default()
        .unwrap_or_default();
    let verification_key = configured_trust
        .clone()
        .or_else(|| public_key.clone())
        .unwrap_or_default();
    let (chain_valid, chain_independently_verified) = if ledger_rows.is_empty() {
        reasons.push(
            "Passport carries no embedded receipt rows; chain is self-reported only".to_string(),
        );
        (false, false)
    } else {
        match verify_ledger_rows(&ledger_rows, &verification_key) {
            Ok(recomputed) => {
                let agrees = claimed_chain
                    .as_ref()
                    .map(|claimed| {
                        claimed.valid == recomputed.valid
                            && claimed.checked == recomputed.checked
                            && claimed.root_hash == recomputed.root_hash
                    })
                    .unwrap_or(false);
                if !agrees {
                    reasons.push(
                        "Embedded chain result disagrees with the recomputed ledger".to_string(),
                    );
                }
                (
                    agrees && recomputed.valid && recomputed.signature_valid,
                    true,
                )
            }
            Err(error) => {
                reasons.push(format!("Embedded receipt ledger could not be verified: {error}"));
                (false, false)
            }
        }
    };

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

    let has_trace_mapping = value
        .get("trace_evidence_mapping")
        .and_then(|v| v.get("receipt_field_mapping"))
        .map(|v| v.is_object())
        .unwrap_or(false);
    if !has_trace_mapping {
        reasons.push("Passport is missing the TRACE/RATS/EAT evidence mapping".to_string());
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
        && has_trace_mapping
        && !parsed.controls.is_empty()
        && !reasons.iter().any(|reason| reason != SBOM_PLACEHOLDER_REASON);

    Ok(PassportVerification {
        valid: integrity_valid,
        signature_valid,
        chain_valid,
        chain_independently_verified,
        trust: trust.to_string(),
        anchor_status,
        sbom_generated: sbom_is_evidence,
        reasons,
    })
}

// ── Append-only receipt ledger ────────────────────────────────────────────

/// Toggle the append-only triggers on `audit_events`.
///
/// The triggers are installed BY DEFAULT at startup (see `lib.rs`): an evidence
/// ledger that can be silently edited is not evidence. Only an explicit
/// developer escape hatch — `OPENLLM_DEV_ALLOW_AUDIT_EDIT=1` (or `true`) — skips
/// that install for legacy maintenance / dedup work on a local install. An
/// administrator can still toggle them explicitly with this helper or the
/// `audit_set_readonly` command (PolicyWrite-gated).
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

/// Read-only passport facts for the CISO posture view. Exposed to the frontend
/// as `passport_metadata` (the Rust helper of that name takes a `&Path` and is
/// defined below alongside the admin dispatcher). It never generates or
/// mutates a passport, and reports only what this device actually has.
#[tauri::command(rename = "passport_metadata")]
pub fn passport_metadata_command(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<Value, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::AuditRead)?;
    passport_metadata(db_path.as_path()).map_err(|e| e.to_string())
}

/// Report whether the append-only receipt triggers are installed. Exposed to
/// the frontend as `audit_readonly_enabled` (the Rust helper of that name takes
/// a `&Path`). This is a read-only AuditRead command: it never flips the state,
/// which remains the PolicyWrite-gated `audit_set_readonly` command.
#[tauri::command(rename = "audit_readonly_enabled")]
pub fn audit_readonly_enabled_command(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<bool, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::AuditRead)?;
    audit_readonly_enabled(db_path.as_path()).map_err(|e| e.to_string())
}

// ── Minimal hand-written PDF 1.4 writer (no PDF crate) ─────────────────────

fn pdf_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            '\n' | '\r' => out.push(' '),
            c if (c as u32) < 32 || (c as u32) > 126 => out.push('?'),
            c => out.push(c),
        }
    }
    out
}

/// Flatten the signed passport into printable lines for the PDF page.
fn passport_pdf_lines(value: &Value) -> Vec<String> {
    let mut lines = vec![
        "OPENLLM STUDIO - COMPLIANCE PASSPORT".to_string(),
        "Device-generated evidence. Not a certification or legal advice.".to_string(),
        format!("Generated: {}", value["generated_at"].as_str().unwrap_or("unknown")),
        String::new(),
    ];
    let fields = [
        ("product", "Product"),
        ("data_inventory", "Data inventory"),
        ("posture", "Posture"),
        ("controls", "Controls"),
        ("audit_chain", "Audit chain"),
        ("approved_models", "Approved models"),
        ("classification_policy", "Classification policy"),
        ("egress_policy", "Egress policy"),
        ("installed_models", "Installed models"),
        ("signature_trust", "Signature trust"),
        ("use_cases_status", "Use-case capture status"),
        ("use_cases", "Use cases"),
        ("audit_config", "Audit config"),
        ("build_provenance", "Build provenance"),
        ("sbom_hash", "SBOM SHA-256"),
        ("sbom_status", "SBOM status"),
        ("trace_evidence_mapping", "TRACE/RATS/EAT mapping"),
        ("signing_public_key", "Signing public key"),
        ("signature", "Signature"),
    ];
    for (key, label) in fields {
        let mut rendered = match &value[key] {
            Value::String(s) => s.clone(),
            Value::Null => "-".to_string(),
            other => serde_json::to_string(other).unwrap_or_else(|_| "?".to_string()),
        }
        .replace('\n', " ");
        if rendered.chars().count() > 160 {
            rendered = rendered.chars().take(157).collect::<String>() + "...";
        }
        lines.push(format!("{label}: {rendered}"));
    }
    lines.push(String::new());
    lines.push("Standalone signed: verify this PDF with verify_passport_pdf (no JSON needed).".to_string());
    lines
}

/// Write a minimal but valid PDF 1.4 document containing the passport fields.
/// Five objects (catalog, pages, page, Helvetica font, content stream), a
/// correct xref table and trailer. Byte offsets are tracked as bytes are
/// appended so the xref entries are exact.
fn write_passport_pdf(path: &Path, lines: &[String]) -> Result<(), AppError> {
    let mut buf: Vec<u8> = Vec::new();
    let mut offsets: Vec<usize> = Vec::with_capacity(6);

    buf.extend_from_slice(b"%PDF-1.4\n");

    offsets.push(buf.len());
    buf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    offsets.push(buf.len());
    buf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

    offsets.push(buf.len());
    buf.extend_from_slice(
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] \
          /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    );

    offsets.push(buf.len());
    buf.extend_from_slice(
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica \
          /Encoding /WinAnsiEncoding >>\nendobj\n",
    );

    let mut content = String::new();
    let mut y: f64 = 752.0;
    for line in lines {
        if y < 40.0 {
            break;
        }
        content.push_str(&format!(
            "BT /F1 9 Tf 40 {:.2} Td ({}) Tj ET\n",
            y,
            pdf_escape(line)
        ));
        y -= 13.0;
    }
    offsets.push(buf.len());
    buf.extend_from_slice(
        format!("5 0 obj\n<< /Length {} >>\nstream\n", content.as_bytes().len()).as_bytes(),
    );
    buf.extend_from_slice(content.as_bytes());
    buf.extend_from_slice(b"endstream\nendobj\n");

    let xref_offset = buf.len();
    buf.extend_from_slice(format!("xref\n0 {}\n", offsets.len() + 1).as_bytes());
    buf.extend_from_slice(b"0000000000 65535 f \n");
    for offset in &offsets {
        buf.extend_from_slice(format!("{:010} 00000 n \n", offset).as_bytes());
    }
    buf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            offsets.len() + 1,
            xref_offset
        )
        .as_bytes(),
    );

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, buf)?;
    Ok(())
}

// ── Standalone signed PDF passport ─────────────────────────────────────────

/// Marker lines of the signed manifest block appended after the PDF `%%EOF`.
/// PDF readers ignore trailing comment lines, so the document remains a valid
/// PDF while the block travels with the file when it is copied or emailed.
const PDF_SIG_BEGIN: &[u8] = b"%%OPENLLM_SIGNED_BEGIN\n";
const PDF_SIG_END: &[u8] = b"%%OPENLLM_SIGNED_END\n";
const PDF_SIG_ALG: &str = "Ed25519+SHA256";

/// The final `startxref/%%EOF` lines of a PDF. lopdf (and other readers) look
/// for the last `%%EOF` near the end of the file, so the signed block is
/// followed by a byte-for-byte copy of this tail to keep the file parseable.
fn pdf_eof_tail(body: &[u8]) -> Option<Vec<u8>> {
    let eof = body.windows(5).rposition(|w| w == b"%%EOF")?;
    let start = body[..eof].windows(9).rposition(|w| w == b"startxref")?;
    Some(body[start..].to_vec())
}

/// Split a signed PDF into `(signed_bytes, base64_manifest)`.
///
/// `signed_bytes` is every byte of the file **except** the base64 manifest
/// itself, so its hash covers the printable document, the marker lines and the
/// duplicated EOF tail. Changing any byte outside the manifest breaks that
/// hash; changing a byte inside the manifest breaks its signature/canonical
/// base64 checks. There is no unsigned gap.
fn split_pdf_signature(bytes: &[u8]) -> Option<(Vec<u8>, &[u8])> {
    let begin = bytes
        .windows(PDF_SIG_BEGIN.len())
        .position(|w| w == PDF_SIG_BEGIN)?;
    if begin == 0 || bytes[begin - 1] != b'\n' {
        return None;
    }
    let block_start = begin + PDF_SIG_BEGIN.len();
    let end_rel = bytes[block_start..]
        .windows(PDF_SIG_END.len())
        .position(|w| w == PDF_SIG_END)?;
    let end = block_start + end_rel;
    if end == 0 || bytes[end - 1] != b'\n' {
        return None;
    }
    let tail_start = end + PDF_SIG_END.len();
    let mut signed = Vec::with_capacity(begin + bytes.len() - tail_start);
    signed.extend_from_slice(&bytes[..begin]);
    signed.extend_from_slice(&bytes[tail_start..]);
    Some((signed, &bytes[block_start..end - 1]))
}

fn pdf_invalid_with_trust(reason: impl Into<String>, trust: &str) -> PdfVerification {
    PdfVerification {
        valid: false,
        reason: reason.into(),
        trust: trust.to_string(),
    }
}

/// Append a self-contained, independently verifiable signature manifest to an
/// already-written passport PDF.
///
/// The manifest carries (a) the canonical unsigned passport payload and its
/// SHA-256 (the same digest the JSON passport signs), (b) the SHA-256 of the
/// exact PDF body bytes, and (c) a fresh Ed25519 signature over the canonical
/// manifest. Both hashes are therefore covered by (c): changing a visible byte
/// in the PDF or a byte in the manifest invalidates verification. The existing
/// JSON passport signature is embedded unchanged and is checked as well.
pub fn sign_passport_pdf(path: &Path, value: &Value) -> Result<(), AppError> {
    let body = std::fs::read(path)?;
    if split_pdf_signature(&body).is_some() {
        return Err(AppError::RuntimeError(
            "PDF passport already carries an OPENLLM signature block".to_string(),
        ));
    }
    let tail = pdf_eof_tail(&body).ok_or_else(|| {
        AppError::ParseError("PDF passport is missing its startxref/EOF trailer".to_string())
    })?;
    if !value.is_object() {
        return Err(AppError::ParseError(
            "Passport must be a JSON object to sign a PDF".to_string(),
        ));
    }
    let mut unsigned = value.clone();
    unsigned["signature"] = Value::Null;
    let payload = canonical_json(&unsigned);
    let payload_hash = sha256_hex(payload.as_bytes());
    let signature = value
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::ParseError("Passport is missing its signature".to_string()))?
        .to_string();
    let public_key = value
        .get("signing_public_key")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::ParseError("Passport is missing its public key".to_string()))?
        .to_string();

    // Hash the exact bytes the verifier will reconstruct (original PDF + EOF
    // tail), i.e. everything except the base64 manifest written below.
    let signed_bytes = [body.as_slice(), tail.as_slice()].concat();
    let manifest = json!({
        "schema_version": 1,
        "alg": PDF_SIG_ALG,
        "payload_sha256": payload_hash,
        "payload_base64": B64.encode(payload.as_bytes()),
        "payload_signature": signature,
        "pdf_sha256": sha256_hex(&signed_bytes),
        "signing_public_key": public_key,
        "signature_trust": crate::signature_trust::trust_level(),
    });
    let manifest_hash = sha256_hex(canonical_json(&manifest).as_bytes());
    let key = audit_logger::load_or_create_signing_key()?;
    let mut signed = manifest;
    signed["manifest_sha256"] = json!(manifest_hash);
    signed["signature"] = json!(audit_logger::sign_hash(&key, &manifest_hash)?);
    let encoded = B64.encode(serde_json::to_string(&signed)?.as_bytes());

    let mut out = body;
    out.extend_from_slice(PDF_SIG_BEGIN);
    out.extend_from_slice(encoded.as_bytes());
    out.push(b'\n');
    out.extend_from_slice(PDF_SIG_END);
    // Keep the file a valid PDF: readers find the last %%EOF near the end.
    out.extend_from_slice(&tail);
    std::fs::write(path, out)?;
    Ok(())
}

/// Verify a PDF passport without the accompanying JSON file.
///
/// Checks, in order: presence of the block, the PDF body hash, the embedded
/// canonical payload hash, the manifest's own hash, the manifest signature and
/// the unchanged JSON passport signature, and finally the configured trust
/// anchor (pinned when one exists, otherwise honestly `self-attested`).
pub fn verify_passport_pdf(path: &Path) -> Result<PdfVerification, AppError> {
    verify_passport_pdf_with_anchor(path, None)
}

/// Portable PDF verifier: an explicitly supplied `pinned_anchor` overrides the
/// process environment exactly as `verify_passport_with_anchor` does for the
/// JSON passport. Self-contained PDFs can therefore be checked out of band.
pub fn verify_passport_pdf_with_anchor(
    path: &Path,
    pinned_anchor: Option<&str>,
) -> Result<PdfVerification, AppError> {
    // Resolve trust before reading the document so every failure path reports
    // the trust this verifier actually used, never the device's environment.
    let (anchor, trust): (Option<String>, String) = match pinned_anchor {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Ok(pdf_invalid_with_trust(
                    "Supplied trust anchor must be a 64-character hex Ed25519 public key",
                    "unverifiable",
                ));
            }
            (Some(trimmed.to_ascii_lowercase()), "pinned".to_string())
        }
        None => match crate::signature_trust::pinned_anchor_status() {
            crate::signature_trust::AnchorStatus::Configured(hex) => {
                (Some(hex), "pinned".to_string())
            }
            crate::signature_trust::AnchorStatus::NotConfigured { .. } => {
                (None, "self-attested".to_string())
            }
            crate::signature_trust::AnchorStatus::Malformed(error) => {
                // Fail closed: a broken anchor is a configuration error, not a
                // reason to silently accept a self-attested PDF.
                return Ok(pdf_invalid_with_trust(
                    &format!("Pinned trust anchor is unusable: {error}"),
                    "unverifiable",
                ));
            }
        },
    };

    let bytes = std::fs::read(path)?;
    let Some((body, block)) = split_pdf_signature(&bytes) else {
        return Ok(pdf_invalid_with_trust(
            "PDF passport has no OPENLLM signature block",
            &trust,
        ));
    };
    if !body.starts_with(b"%PDF-1.") || !body.windows(5).any(|w| w == b"%%EOF") {
        return Ok(pdf_invalid_with_trust(
            "Signed bytes are not a PDF 1.x document",
            &trust,
        ));
    }

    let block_text = std::str::from_utf8(block).unwrap_or("");
    let manifest_bytes = match B64.decode(block_text.trim()) {
        Ok(bytes) => bytes,
        Err(_) => {
            return Ok(pdf_invalid_with_trust(
                "Signature manifest is not valid base64",
                &trust,
            ))
        }
    };
    // Reject any non-canonical spelling of the base64 block (e.g. a changed
    // padding bit that would decode to the same bytes).
    if B64.encode(&manifest_bytes) != block_text.trim() {
        return Ok(pdf_invalid_with_trust(
            "Signature manifest encoding was modified",
            &trust,
        ));
    }
    let manifest: Value = match serde_json::from_slice(&manifest_bytes) {
        Ok(value) => value,
        Err(_) => {
            return Ok(pdf_invalid_with_trust(
                "Signature manifest is not valid JSON",
                &trust,
            ))
        }
    };
    if manifest.get("alg").and_then(Value::as_str) != Some(PDF_SIG_ALG) {
        return Ok(pdf_invalid_with_trust(
            "Unsupported PDF passport signature algorithm",
            &trust,
        ));
    }

    let actual_pdf_hash = sha256_hex(&body);
    if manifest.get("pdf_sha256").and_then(Value::as_str) != Some(actual_pdf_hash.as_str()) {
        return Ok(pdf_invalid_with_trust(
            "PDF document bytes were modified after signing",
            &trust,
        ));
    }
    let payload_bytes = match manifest
        .get("payload_base64")
        .and_then(Value::as_str)
        .and_then(|s| B64.decode(s).ok())
    {
        Some(bytes) => bytes,
        None => {
            return Ok(pdf_invalid_with_trust(
                "Embedded passport payload is missing or corrupt",
                &trust,
            ))
        }
    };
    let payload_hash = sha256_hex(&payload_bytes);
    if manifest.get("payload_sha256").and_then(Value::as_str) != Some(payload_hash.as_str()) {
        return Ok(pdf_invalid_with_trust(
            "Embedded passport payload hash does not match",
            &trust,
        ));
    }
    let payload: Value = match serde_json::from_slice::<Value>(&payload_bytes) {
        Ok(value) if value.is_object() => value,
        _ => {
            return Ok(pdf_invalid_with_trust(
                "Embedded passport payload is not a JSON object",
                &trust,
            ))
        }
    };

    let mut unsigned = manifest.clone();
    if let Some(map) = unsigned.as_object_mut() {
        map.remove("signature");
        map.remove("manifest_sha256");
    }
    let manifest_hash = sha256_hex(canonical_json(&unsigned).as_bytes());
    if manifest.get("manifest_sha256").and_then(Value::as_str) != Some(manifest_hash.as_str()) {
        return Ok(pdf_invalid_with_trust(
            "Signature manifest hash does not match",
            &trust,
        ));
    }

    let public_key = manifest
        .get("signing_public_key")
        .and_then(Value::as_str)
        .unwrap_or("");
    let signature = manifest.get("signature").and_then(Value::as_str).unwrap_or("");
    let payload_signature = manifest
        .get("payload_signature")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !audit_logger::verify_signature_with_public_key(public_key, &manifest_hash, signature)? {
        return Ok(pdf_invalid_with_trust(
            "PDF passport signature is invalid",
            &trust,
        ));
    }
    if !audit_logger::verify_signature_with_public_key(public_key, &payload_hash, payload_signature)? {
        return Ok(pdf_invalid_with_trust(
            "Embedded JSON passport signature is invalid",
            &trust,
        ));
    }

    if let Some(pinned) = anchor.as_deref() {
        if public_key != pinned {
            return Ok(pdf_invalid_with_trust(
                "Pinned trust anchor does not match the passport's receipt signer",
                &trust,
            ));
        }
        let manifest_digest = hex::decode(&manifest_hash).unwrap_or_default();
        let payload_digest = hex::decode(&payload_hash).unwrap_or_default();
        if !crate::signature_trust::verify_with_pinned_key(pinned, signature, &manifest_digest)
            || !crate::signature_trust::verify_with_pinned_key(
                pinned,
                payload_signature,
                &payload_digest,
            )
        {
            return Ok(pdf_invalid_with_trust(
                "PDF passport signer is not the pinned trust anchor",
                &trust,
            ));
        }
    }
    if manifest.get("signature_trust").and_then(Value::as_str) != Some(trust.as_str()) {
        return Ok(pdf_invalid_with_trust(
            "PDF passport trust claim does not match this verifier",
            &trust,
        ));
    }
    // Keep the parsed payload in scope: it is the evidence an assessor reads.
    let _ = payload;

    Ok(PdfVerification {
        valid: true,
        reason: String::new(),
        trust,
    })
}

/// Build a passport, render it to PDF and append the standalone signature
/// block. Shared by the Tauri command, the byte export and integration tests.
pub fn build_signed_passport_pdf(db_path: &Path, out_path: &Path) -> Result<(), AppError> {
    let json = build_compliance_passport(db_path)?;
    let value: Value = serde_json::from_str(&json)?;
    write_passport_pdf(out_path, &passport_pdf_lines(&value))?;
    sign_passport_pdf(out_path, &value)
}

// ── Atomic receipts: transaction-scoped outbox helper ──────────────────────

/// Emit a signed receipt **inside the caller's open DB transaction**.
///
/// This is the outbox primitive for atomic state changes (fleet tasks,
/// transitions, etc.). The receipt row is inserted and signed by
/// `audit_logger::log_receipt` on the very same `Transaction`, so it commits or
/// rolls back atomically with the state change:
///
/// ```text
/// let mut conn = Connection::open(db_path)?;
/// let tx = conn.transaction()?;
/// // ... mutate fleet_tasks / other state in `tx` ...
/// evidence::emit_receipt_in_tx(&tx, "fleet.completed", AuditSeverity::Info,
///                              Some(actor), Some(correlation_id), "ok")?; // <-- integration line
/// tx.commit()?; // if the helper returns Err, the tx is dropped and rolls back
/// ```
///
/// Callers MUST propagate `Err` (do not swallow it) so the transaction rolls
/// back when receipt emission fails. No direct edits to `fleet_tasks.rs` are
/// needed — add the line above at each state-change site.
///
/// The insert is performed directly on `tx` (rather than via
/// `audit_logger::log_receipt`, which opens its own `BEGIN IMMEDIATE`) using
/// the same public hash/sign primitives. That is what keeps the receipt in the
/// caller's transaction instead of a nested one.
pub fn emit_receipt_in_tx(
    tx: &rusqlite::Transaction<'_>,
    event_type: &str,
    severity: AuditSeverity,
    actor_id: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) -> Result<AuditEvent, AppError> {
    emit_receipt_on(tx, event_type, severity, actor_id, correlation_id, details)
}

/// Hook-compatible outbox logger matching `fleet_tasks::FleetReceiptLogger`:
/// `fn(&Connection, &str, Option<&str>, Option<&str>, &str) -> Result<(), String>`.
/// Pass `&tx` (a `&Transaction` derefs to `&Connection`) from inside the state
/// transaction so the receipt commits atomically with the state change.
pub fn emit_receipt_outbox(
    conn: &Connection,
    event_type: &str,
    actor_id: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) -> Result<(), String> {
    emit_receipt_on(
        conn,
        event_type,
        AuditSeverity::Info,
        actor_id,
        correlation_id,
        details,
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn emit_receipt_on(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    actor_id: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) -> Result<AuditEvent, AppError> {
    audit_logger::ensure_table(conn)?;

    // Same sequence/prev-hash derivation as the standalone logger, but on the
    // caller's transaction so the write lock is held until commit.
    let (chain_index, prev_hash): (i64, String) = conn.query_row(
        "SELECT COALESCE(MAX(chain_index), 0) + 1,
                COALESCE((SELECT integrity_hash FROM audit_events ORDER BY id DESC LIMIT 1), ?1)
         FROM audit_events",
        [audit_logger::GENESIS_HASH],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let mut event = AuditEvent {
        id: 0,
        event_type: event_type.to_string(),
        severity,
        user_id: actor_id.map(String::from),
        session_id: None,
        conversation_id: None,
        details: details.to_string(),
        ip_address: None,
        timestamp: chrono::Utc::now().to_rfc3339(),
        integrity_hash: None,
        prev_hash: Some(prev_hash),
        receipt_sig: None,
        chain_index: Some(chain_index),
        correlation_id: correlation_id.map(String::from),
        actor_id: actor_id.map(String::from),
        tool_name: None,
        decision: None,
    };
    event.integrity_hash = Some(event.compute_integrity_hash());
    let key = audit_logger::load_or_create_signing_key()?;
    event.receipt_sig = Some(audit_logger::sign_hash(
        &key,
        event.integrity_hash.as_ref().unwrap(),
    )?);

    conn.execute(
        "INSERT INTO audit_events
         (event_type, severity, user_id, session_id, conversation_id, details, ip_address, timestamp,
          integrity_hash, prev_hash, receipt_sig, chain_index, correlation_id, actor_id, tool_name, decision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        rusqlite::params![
            event.event_type,
            event.severity.to_string(),
            event.user_id,
            event.session_id,
            event.conversation_id,
            event.details,
            event.ip_address,
            event.timestamp,
            event.integrity_hash,
            event.prev_hash,
            event.receipt_sig,
            event.chain_index,
            event.correlation_id,
            event.actor_id,
            event.tool_name,
            event.decision,
        ],
    )?;
    event.id = conn.last_insert_rowid();
    Ok(event)
}

// ── Additional Tauri commands ──────────────────────────────────────────────

/// Generate a real SBOM from the embedded Cargo.lock, write `sbom.json`
/// alongside the evidence, and return its hash and document.
#[tauri::command(rename_all = "snake_case")]
pub fn generate_sbom(db_path: tauri::State<'_, PathBuf>) -> Result<SbomResult, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    generate_sbom_for_db(db_path.as_path()).map_err(|e| e.to_string())
}

/// Generate a printable PDF passport at `out_path` and return the written path.
#[tauri::command(rename_all = "snake_case")]
pub fn generate_compliance_passport_pdf(
    db_path: tauri::State<'_, PathBuf>,
    out_path: String,
) -> Result<String, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    let path = PathBuf::from(&out_path);
    build_signed_passport_pdf(db_path.as_path(), &path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// Verify the standalone signature block of a PDF passport on disk.
///
/// Exposed to the frontend as `verify_passport_pdf` (the Rust-level function of
/// that name takes a `&Path`). Register the generated handler centrally in
/// lib.rs::generate_handler! together with the other evidence commands.
#[tauri::command(rename = "verify_passport_pdf")]
pub fn verify_passport_pdf_command(path: String) -> Result<PdfVerification, String> {
    verify_passport_pdf(Path::new(path.trim())).map_err(|e| e.to_string())
}

/// Build the TRACE/RATS/EAT bundle with the real signed ledger.
pub fn build_trace_bundle(db_path: &Path) -> Result<String, AppError> {
    let conn = Connection::open(db_path)?;
    audit_logger::ensure_table(&conn)?;
    let chain = audit_logger::verify_chain(&conn)?;
    let mapping = trace_evidence_mapping(&chain);
    let signed_ledger = audit_logger::export_chain(&conn, AuditExportFormat::Json)?;
    let ledger: Value =
        serde_json::from_str(&signed_ledger).unwrap_or_else(|_| json!({ "raw": signed_ledger }));
    let bundle = json!({
        "exported_at": chrono::Utc::now().to_rfc3339(),
        "mapping": mapping,
        "signed_receipts": ledger,
        "disclaimer": DISCLAIMER,
    });
    Ok(serde_json::to_string_pretty(&bundle)?)
}

/// Export the TRACE/RATS/EAT mapping together with the real signed ledger so
/// every attestation claim is backed by a device-signed receipt.
#[tauri::command(rename_all = "snake_case")]
pub fn export_trace_evidence(db_path: tauri::State<'_, PathBuf>) -> Result<String, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    build_trace_bundle(db_path.as_path()).map_err(|e| e.to_string())
}

/// Render the passport to PDF bytes for the frontend download wrapper.
pub fn passport_pdf_bytes(db_path: &Path) -> Result<Vec<u8>, AppError> {
    let path = std::env::temp_dir().join(format!("openllm-passport-{}.pdf", uuid::Uuid::new_v4()));
    build_signed_passport_pdf(db_path, &path)?;
    let bytes = std::fs::read(&path)?;
    let _ = std::fs::remove_file(&path);
    Ok(bytes)
}

// ── Frontend-compatible aliases (enterpriseIpc command names) ─────────────

/// Alias used by the Compliance Passport panel: SBOM as a JSON string.
#[tauri::command(rename_all = "snake_case")]
pub fn export_sbom(db_path: tauri::State<'_, PathBuf>) -> Result<String, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    Ok(generate_sbom_for_db(db_path.as_path())
        .map_err(|e| e.to_string())?
        .bom_json)
}

/// Alias used by the panel: passport PDF as raw bytes (number[] on the wire).
#[tauri::command(rename_all = "snake_case")]
pub fn export_passport_pdf(db_path: tauri::State<'_, PathBuf>) -> Result<Vec<u8>, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    passport_pdf_bytes(db_path.as_path()).map_err(|e| e.to_string())
}

/// Alias used by the panel: TRACE bundle as a JSON string.
#[tauri::command(rename_all = "snake_case")]
pub fn export_trace(db_path: tauri::State<'_, PathBuf>) -> Result<String, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::ComplianceExport)?;
    build_trace_bundle(db_path.as_path()).map_err(|e| e.to_string())
}

// ── Scheduled export + audit retention (product layer E8) ───────────────────

/// Canonical DDL for the product-layer tables (migration 045). Applied
/// defensively by each command so a database opened outside the normal startup
/// path still has the schedule / retention tables.
const PRODUCT_LAYER_SQL: &str = include_str!("../migrations/045_product_layer.sql");

const MIN_RETENTION_MONTHS: i64 = 6;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EvidenceExportSchedule {
    pub id: String,
    pub format: String,
    pub interval_hours: i64,
    /// A delivery target recorded as an intent. This app never sends evidence
    /// over the network on its own.
    pub recipient: String,
    pub enabled: bool,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EvidenceRetentionPolicy {
    pub months: i64,
    pub legal_hold: bool,
    pub updated_at: String,
    pub updated_by: String,
}

fn ensure_product_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(PRODUCT_LAYER_SQL)
        .map_err(|e| format!("DB error: {e}"))?;
    // Migration 045 predates the scheduler's run ledger. Add the column
    // defensively so databases created outside the normal startup path (tests,
    // restored backups) are upgraded in place without a separate migration.
    if !column_exists(conn, "evidence_export_schedules", "last_run_at") {
        conn.execute(
            "ALTER TABLE evidence_export_schedules ADD COLUMN last_run_at TEXT",
            [],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    }
    // Delivery retry state. A failed SIEM POST must be retried before the
    // next full interval instead of waiting hours for the next scheduled run.
    if !column_exists(conn, "evidence_export_schedules", "delivery_status") {
        conn.execute(
            "ALTER TABLE evidence_export_schedules ADD COLUMN delivery_status TEXT",
            [],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    }
    if !column_exists(conn, "evidence_export_schedules", "next_retry_at") {
        conn.execute(
            "ALTER TABLE evidence_export_schedules ADD COLUMN next_retry_at TEXT",
            [],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    }
    Ok(())
}

/// Audit evidence may never be kept for less than six months.
pub fn validate_retention_months(months: i64) -> Result<i64, String> {
    if months < MIN_RETENTION_MONTHS {
        Err(format!(
            "Audit retention must be at least {MIN_RETENTION_MONTHS} months (requested {months})"
        ))
    } else {
        Ok(months)
    }
}

/// Known export formats. `pdf` and `trace` are passport / TRACE bundle intents;
/// the signed ledger exporters use `json` and `csv`.
pub fn normalize_export_format(raw: &str) -> Result<String, String> {
    let format = raw.trim().to_ascii_lowercase();
    if matches!(format.as_str(), "json" | "csv" | "pdf" | "trace") {
        Ok(format)
    } else {
        Err(format!(
            "Unsupported export format '{raw}'; expected json, csv, pdf or trace"
        ))
    }
}

fn emit_schedule_receipt(
    conn: &Connection,
    event_type: &str,
    actor: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) {
    if let Err(error) = audit_logger::log_receipt(
        conn,
        event_type,
        AuditSeverity::Info,
        actor,
        None,
        None,
        correlation_id,
        Some("evidence_scheduler"),
        Some("allow"),
        details,
    ) {
        tracing::warn!(event_type, %error, "failed to write evidence schedule receipt");
    }
}

/// Record a scheduled export intent. Nothing is delivered at creation time:
/// the schedule is stored so the background job can later pick it up, and a
/// signed receipt documents the administrator's intent. Network delivery only
/// happens at run time, to a configured SIEM webhook, under egress policy.
pub fn create_export_schedule(
    conn: &Connection,
    format: &str,
    interval_hours: i64,
    recipient: &str,
    actor: &str,
) -> Result<EvidenceExportSchedule, String> {
    ensure_product_tables(conn)?;
    let format = normalize_export_format(format)?;
    if !(1..=8760).contains(&interval_hours) {
        return Err("Export interval must be between 1 and 8760 hours".to_string());
    }
    if recipient.trim().is_empty() {
        return Err("Export recipient must not be empty".to_string());
    }
    let id = format!("ees_{}", uuid::Uuid::new_v4().simple());
    let created_at = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO evidence_export_schedules
            (id, format, interval_hours, recipient, enabled, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
        params![id, format, interval_hours, recipient.trim(), actor, created_at],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let schedule = EvidenceExportSchedule {
        id: id.clone(),
        format,
        interval_hours,
        recipient: recipient.trim().to_string(),
        enabled: true,
        created_by: actor.to_string(),
        created_at,
    };
    emit_schedule_receipt(
        conn,
        "evidence.export_scheduled",
        Some(actor),
        Some(&id),
        "delivery=recorded_only (no network delivery performed)",
    );
    Ok(schedule)
}

pub fn list_export_schedules(conn: &Connection) -> Result<Vec<EvidenceExportSchedule>, String> {
    ensure_product_tables(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, format, interval_hours, recipient, enabled, created_by, created_at \
             FROM evidence_export_schedules ORDER BY created_at DESC, id DESC",
        )
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(EvidenceExportSchedule {
                id: row.get(0)?,
                format: row.get(1)?,
                interval_hours: row.get(2)?,
                recipient: row.get(3)?,
                enabled: row.get::<_, i64>(4)? != 0,
                created_by: row.get(5)?,
                created_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

/// Effective policy: six months and no legal hold until an administrator
/// explicitly sets one.
pub fn effective_retention_policy(conn: &Connection) -> Result<EvidenceRetentionPolicy, String> {
    ensure_product_tables(conn)?;
    let row: Option<(i64, i64, String, String)> = conn
        .query_row(
            "SELECT months, legal_hold, updated_at, updated_by FROM evidence_retention_policy WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(match row {
        Some((months, hold, updated_at, updated_by)) => EvidenceRetentionPolicy {
            months,
            legal_hold: hold != 0,
            updated_at,
            updated_by,
        },
        None => EvidenceRetentionPolicy {
            months: MIN_RETENTION_MONTHS,
            legal_hold: false,
            updated_at: String::new(),
            updated_by: String::new(),
        },
    })
}

pub fn set_retention_policy(
    conn: &Connection,
    months: i64,
    legal_hold: bool,
    actor: &str,
) -> Result<EvidenceRetentionPolicy, String> {
    ensure_product_tables(conn)?;
    let months = validate_retention_months(months)?;
    // A retention policy is a floor, not a preference: a shorter request must
    // never silently destroy evidence an earlier policy promised to keep.
    // IMMEDIATE serialises concurrent writers so two admins cannot race past
    // this check (issued on `&Connection` to keep the public signature stable).
    let read_floor = || -> Result<i64, String> {
        let existing: Option<i64> = conn
            .query_row(
                "SELECT months FROM evidence_retention_policy WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("DB error: {e}"))?;
        Ok(existing.unwrap_or(MIN_RETENTION_MONTHS))
    };
    let floor = read_floor()?;
    if months < floor {
        return Err(format!(
            "Retention cannot be shortened from {floor} to {months} months; \
             the existing policy is a binding floor"
        ));
    }
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("DB error: {e}"))?;
    let outcome: Result<(), String> = (|| {
        // Re-check under the write lock, not just in the pre-flight read.
        let current_floor = read_floor()?;
        if months < current_floor {
            return Err(format!(
                "Retention cannot be shortened from {current_floor} to {months} months; \
                 the existing policy is a binding floor"
            ));
        }
        // legal_hold is still recorded exactly as supplied: clearing it is an
        // explicit administrative act and is signed in the receipt below.
        let updated_at = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO evidence_retention_policy (id, months, legal_hold, updated_at, updated_by)
             VALUES (1, ?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET
                 months = excluded.months,
                 legal_hold = excluded.legal_hold,
                 updated_at = excluded.updated_at,
                 updated_by = excluded.updated_by",
            params![months, legal_hold as i64, updated_at, actor],
        )
        .map_err(|e| format!("DB error: {e}"))?;
        Ok(())
    })();
    match outcome {
        Ok(()) => conn
            .execute_batch("COMMIT")
            .map_err(|e| format!("DB error: {e}"))?,
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(error);
        }
    }
    emit_schedule_receipt(
        conn,
        "evidence.retention_policy_set",
        Some(actor),
        None,
        &format!("months={months} legal_hold={legal_hold} floor={floor}"),
    );
    effective_retention_policy(conn)
}

/// Record a scheduled evidence export (intent only; never delivers anything).
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_schedule_export(
    db_path: tauri::State<'_, PathBuf>,
    format: String,
    interval_hours: i64,
    recipient: String,
) -> Result<EvidenceExportSchedule, String> {
    require_evidence_permission(
        db_path.as_path(),
        crate::team_host::rbac::Permission::ComplianceExport,
    )?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    create_export_schedule(&conn, &format, interval_hours, &recipient, &actor)
}

/// Set the audit retention floor. Durations shorter than six months are
/// refused; an existing longer policy is never silently shortened.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_retention_policy(
    db_path: tauri::State<'_, PathBuf>,
    months: i64,
    legal_hold: bool,
) -> Result<EvidenceRetentionPolicy, String> {
    require_evidence_permission(
        db_path.as_path(),
        crate::team_host::rbac::Permission::PolicyWrite,
    )?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    set_retention_policy(&conn, months, legal_hold, &actor)
}

/// Read the effective retention policy actually stored for this installation.
///
/// This is a real read of the policy row (or the documented floor when no row
/// has ever been set). It exists so admin views never have to display a
/// hard-coded default as if it were a live measurement.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_retention_get(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<EvidenceRetentionPolicy, String> {
    require_evidence_permission(
        db_path.as_path(),
        crate::team_host::rbac::Permission::AuditRead,
    )?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    effective_retention_policy(&conn)
}

/// List recorded export intents.
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_scheduled_list(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<EvidenceExportSchedule>, String> {
    require_evidence_permission(
        db_path.as_path(),
        crate::team_host::rbac::Permission::AuditRead,
    )?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    list_export_schedules(&conn)
}

// ── Real scheduled evidence delivery ───────────────────────────────────────
//
// A schedule is no longer just an intent: a background task claims due rows in
// a transaction, generates the signed package, writes it under the app data
// directory and appends a signed receipt recording the local path. When the
// recorded recipient is a webhook AND a SIEM webhook has been configured by an
// administrator, the same package is also delivered to that configured URL
// (never to an arbitrary recipient string) and a signed `evidence.delivered`
// receipt records the outcome. Local recipients keep local-only delivery.

const SCHEDULER_POLL_SECS: u64 = 60;
const SCHEDULED_EVIDENCE_DIR: &str = "scheduled-evidence";
const SCHEDULE_GENERATED_EVENT: &str = "evidence.scheduled_export_generated";

/// Read-only commands exposed through the headless admin bridge. Anything not
/// in this list is rejected before it can reach the database.
const ADMIN_READ_ALLOWLIST: &[&str] = &[
    "verify_audit_chain",
    "intake_list",
    "provider_list",
    "get_usage_stats",
    "list_team_members",
    "passport_metadata",
    "audit_readonly_enabled",
    "evidence_due_list",
    "evidence_retention_get",
];

/// A schedule that is enabled, sane (>= 1 hour) and past its due time.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DueEvidenceSchedule {
    pub id: String,
    pub format: String,
    pub interval_hours: i64,
    pub recipient: String,
    pub enabled: bool,
    pub created_by: String,
    pub created_at: String,
    pub last_run_at: Option<String>,
    /// Outcome of the last attempted delivery (`local_file`, `sent`,
    /// `failed`, `skipped`) or `None` for a schedule that never ran.
    pub delivery_status: Option<String>,
    /// Earlier retry time after a failed SIEM POST, independent of the full
    /// interval derived from `last_run_at`.
    pub next_retry_at: Option<String>,
}

/// Result of one claimed schedule run. Returned by the manual command and by
/// the integration tests so they can assert the file, ledger and receipt.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ScheduledEvidenceRun {
    pub schedule_id: String,
    pub format: String,
    /// Absolute path of the package written on this device.
    pub path: String,
    pub sha256: String,
    pub bytes: u64,
    pub last_run_at: String,
    pub receipt_id: i64,
    /// `local_file` for local recipients, `webhook` when the package was
    /// accepted by the configured SIEM webhook. A failed webhook attempt stays
    /// `local_file` — the failure is recorded in an `evidence.delivered` receipt.
    pub delivery: String,
    /// Persisted delivery status for this run.
    pub delivery_status: String,
    /// When a failed SIEM delivery will be retried, if applicable.
    pub next_retry_at: Option<String>,
}

/// Due schedules, evaluated by SQLite so the claim transaction uses the exact
/// same predicate. `julianday` handles the RFC 3339 strings we store.
pub fn list_due_schedules(conn: &Connection) -> Result<Vec<DueEvidenceSchedule>, String> {
    ensure_product_tables(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, format, interval_hours, recipient, enabled, created_by, created_at, last_run_at, \
                    delivery_status, next_retry_at \
             FROM evidence_export_schedules \
             WHERE enabled = 1 AND interval_hours >= 1 \
               AND (last_run_at IS NULL \
                    OR (julianday(last_run_at) + (interval_hours / 24.0)) <= julianday('now') \
                    OR (next_retry_at IS NOT NULL AND julianday(next_retry_at) <= julianday('now'))) \
             ORDER BY created_at ASC, id ASC",
        )
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(DueEvidenceSchedule {
                id: row.get(0)?,
                format: row.get(1)?,
                interval_hours: row.get(2)?,
                recipient: row.get(3)?,
                enabled: row.get::<_, i64>(4)? != 0,
                created_by: row.get(5)?,
                created_at: row.get(6)?,
                last_run_at: row.get(7)?,
                delivery_status: row.get(8)?,
                next_retry_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

/// Scheduler connections wait for the write lock instead of failing the tick
/// when two schedulers (or a manual run) overlap.
fn open_scheduler_db(db_path: &Path) -> Result<Connection, AppError> {
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}

/// Schedule ids from the DB are used as a directory name, so refuse anything
/// that is not a simple identifier even if a row was hand-edited.
fn safe_schedule_component(id: &str) -> Result<String, AppError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::RuntimeError(format!(
            "Unsafe evidence schedule id: {id}"
        )));
    }
    Ok(id.to_string())
}

/// A recorded recipient counts as a webhook only when it is an absolute
/// http(s) URL. It is never used as the delivery target: the target is always
/// the administrator-configured SIEM webhook, re-checked against egress policy.
fn is_webhook_recipient(recipient: &str) -> bool {
    let value = recipient.trim().to_ascii_lowercase();
    value.starts_with("http://") || value.starts_with("https://")
}

/// Build the JSON submitted to the configured SIEM webhook. Metadata comes
/// from this run; the embedded passport is the real generated artifact (parsed
/// from disk) when the schedule format is `json`. No field is invented — an
/// artifact we cannot parse is reported as `null`.
fn scheduled_delivery_payload(
    schedule: &DueEvidenceSchedule,
    id: &str,
    claimed_at: &str,
    sha256: &str,
    bytes: u64,
    file: &[u8],
) -> String {
    let artifact: Option<Value> = if schedule.format == "json" {
        serde_json::from_slice(file).ok()
    } else {
        None
    };
    serde_json::to_string(&json!({
        "product": {
            "name": env!("CARGO_PKG_NAME"),
            "version": env!("CARGO_PKG_VERSION"),
        },
        "event": "evidence.scheduled_delivery",
        "schedule_id": id,
        "generated_at": claimed_at,
        "format": schedule.format,
        "sha256": sha256,
        "bytes": bytes,
        "signature_trust": crate::signature_trust::trust_level(),
        "passport": artifact,
    }))
    .unwrap_or_else(|_| "{}".to_string())
}

fn write_scheduled_artifact(
    db_path: &Path,
    schedule: &DueEvidenceSchedule,
    path: &Path,
) -> Result<(), AppError> {
    match schedule.format.as_str() {
        "json" => {
            let json = build_compliance_passport(db_path)?;
            std::fs::write(path, json.as_bytes())?;
        }
        "csv" => {
            let conn = Connection::open(db_path)?;
            let csv = audit_logger::export_chain(&conn, AuditExportFormat::Csv)?;
            std::fs::write(path, csv.as_bytes())?;
        }
        "pdf" => build_signed_passport_pdf(db_path, path)?,
        "trace" => {
            let bundle = build_trace_bundle(db_path)?;
            std::fs::write(path, bundle.as_bytes())?;
        }
        other => {
            return Err(AppError::RuntimeError(format!(
                "Unsupported scheduled export format: {other}"
            )))
        }
    }
    Ok(())
}

/// If generation fails, hand the interval back so the next tick can retry.
fn restore_claim(db_path: &Path, id: &str, previous: Option<String>, claimed_at: &str) {
    match open_scheduler_db(db_path) {
        Ok(mut conn) => match conn.transaction_with_behavior(TransactionBehavior::Immediate) {
            Ok(tx) => {
                let restored = tx.execute(
                    "UPDATE evidence_export_schedules SET last_run_at = ?1 \
                     WHERE id = ?2 AND last_run_at = ?3",
                    params![previous, id, claimed_at],
                );
                if let Err(error) = restored.and_then(|_| tx.commit()) {
                    eprintln!("[EVIDENCE] failed to release schedule claim {id}: {error}");
                }
            }
            Err(error) => eprintln!("[EVIDENCE] failed to open claim rollback for {id}: {error}"),
        },
        Err(error) => eprintln!("[EVIDENCE] failed to open DB for claim rollback {id}: {error}"),
    }
}

/// Claim one schedule and generate its package. `Ok(None)` means another
/// worker claimed it first (or it became disabled) — never a duplicate run.
fn run_one_schedule(
    db_path: &Path,
    schedule: &DueEvidenceSchedule,
) -> Result<Option<ScheduledEvidenceRun>, AppError> {
    let id = safe_schedule_component(&schedule.id)?;
    let mut conn = open_scheduler_db(db_path)?;
    ensure_product_tables(&conn).map_err(AppError::RuntimeError)?;
    let claimed_at = Utc::now().to_rfc3339();

    let previous = {
        // IMMEDIATE takes the write lock before the due re-check, so concurrent
        // schedulers cannot both observe "due" and both claim the same row.
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let still_due: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM evidence_export_schedules \
                 WHERE id = ?1 AND enabled = 1 AND interval_hours >= 1 \
                   AND (last_run_at IS NULL \
                        OR (julianday(last_run_at) + (interval_hours / 24.0)) <= julianday('now') \
                        OR (next_retry_at IS NOT NULL AND julianday(next_retry_at) <= julianday('now'))))",
                params![&id],
                |row| row.get::<_, i64>(0),
            )
            .map(|n| n != 0)?;
        if !still_due {
            return Ok(None);
        }
        let previous: Option<String> = tx
            .query_row(
                "SELECT last_run_at FROM evidence_export_schedules WHERE id = ?1",
                params![&id],
                |row| row.get(0),
            )
            .optional()?;
        let changed = tx.execute(
            "UPDATE evidence_export_schedules SET last_run_at = ?1 WHERE id = ?2",
            params![&claimed_at, &id],
        )?;
        if changed != 1 {
            return Ok(None);
        }
        tx.commit()?;
        previous
    };

    let stamp = Utc::now().format("%Y%m%dT%H%M%S%.6fZ").to_string();
    let dir = evidence_dir(db_path)
        .join(SCHEDULED_EVIDENCE_DIR)
        .join(&id);
    if let Err(error) = std::fs::create_dir_all(&dir) {
        restore_claim(db_path, &id, previous, &claimed_at);
        return Err(error.into());
    }
    let path = dir.join(format!("{stamp}.{}", schedule.format));
    if let Err(error) = write_scheduled_artifact(db_path, schedule, &path) {
        restore_claim(db_path, &id, previous, &claimed_at);
        return Err(error);
    }
    let file = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) => {
            restore_claim(db_path, &id, previous, &claimed_at);
            return Err(error.into());
        }
    };
    let bytes = file.len() as u64;
    let sha256 = sha256_hex(&file);

    // Every run leaves a local artifact. The generation receipt carries its
    // path and digest, signed with the same device key as every other receipt.
    let details = format!(
        "delivery=local_file path={} sha256={sha256} format={} bytes={bytes} recipient_recorded={}",
        path.to_string_lossy(),
        schedule.format,
        schedule.recipient
    );
    // If signing/inserting this receipt fails after the package was written,
    // the claim must be handed back: otherwise last_run_at would advance on a
    // run with no signed evidence and the interval would swallow the failure.
    let receipt = match emit_receipt_on(
        &conn,
        SCHEDULE_GENERATED_EVENT,
        AuditSeverity::Info,
        Some(schedule.created_by.as_str()),
        Some(&id),
        &details,
    ) {
        Ok(receipt) => receipt,
        Err(error) => {
            restore_claim(db_path, &id, previous, &claimed_at);
            return Err(error);
        }
    };

    // Webhook delivery is opt-in: only an absolute http(s) recipient triggers
    // it, and the target is always the admin-configured SIEM webhook, checked
    // against egress policy by the delivery helper. A webhook-shaped recipient
    // with no configured destination is recorded as skipped, never silently
    // treated as delivered. Failure is recorded and the run stays local: a
    // network error must not turn a generated local artifact into a false
    // delivery claim or a retry storm.
    let mut delivery = "local_file".to_string();
    let mut delivery_status = "local_file".to_string();
    let mut next_retry_at: Option<String> = None;
    if is_webhook_recipient(&schedule.recipient) {
        let payload = scheduled_delivery_payload(
            schedule,
            &id,
            &claimed_at,
            &sha256,
            bytes,
            &file,
        );
        // A failed POST is retried at a fraction of the full interval (at
        // least 5 minutes, at most 1 hour), not after the next full run.
        let retry_at = || {
            let minutes = (schedule.interval_hours.saturating_mul(60) / 4).clamp(5, 60);
            (Utc::now() + chrono::Duration::minutes(minutes)).to_rfc3339()
        };
        let outcome = match crate::it_admin::deliver_evidence_blocking(db_path, &payload) {
            Ok(result) if result.sent => {
                delivery = "webhook".to_string();
                delivery_status = "sent".to_string();
                format!(
                    "outcome=sent status={} sha256={sha256} format={} bytes={bytes}",
                    result.status.unwrap_or_default(),
                    schedule.format
                )
            }
            Ok(result) => {
                delivery_status = "failed".to_string();
                next_retry_at = Some(retry_at());
                format!(
                    "outcome=failed status={} reason={} sha256={sha256} next_retry_at={}",
                    result.status.unwrap_or_default(),
                    result.reason.unwrap_or_else(|| "unknown".to_string()),
                    next_retry_at.as_deref().unwrap_or("none")
                )
            }
            Err(error) => {
                delivery_status = "skipped".to_string();
                next_retry_at = Some(retry_at());
                format!("outcome=skipped reason={error} sha256={sha256}")
            }
        };
        // Delivery receipts are best-effort: the artifact and its generation
        // receipt are already durable. A ledger write failure must not undo a
        // successful network delivery or masquerade as a failed one.
        let _ = emit_receipt_on(
            &conn,
            "evidence.delivered",
            AuditSeverity::Info,
            Some(schedule.created_by.as_str()),
            Some(&id),
            &format!("delivery={delivery} recipient_recorded={} {outcome}", schedule.recipient),
        );
        if let Err(error) = conn.execute(
            "UPDATE evidence_export_schedules \
             SET delivery_status = ?1, next_retry_at = ?2 WHERE id = ?3",
            params![delivery_status, next_retry_at, id],
        ) {
            // The signed receipt still records the outcome; surface the
            // persistence failure instead of claiming retry state was saved.
            tracing::warn!(%error, %id, "failed to persist evidence delivery retry state");
        }
    }

    Ok(Some(ScheduledEvidenceRun {
        schedule_id: id,
        format: schedule.format.clone(),
        path: path.to_string_lossy().to_string(),
        sha256,
        bytes,
        last_run_at: claimed_at,
        receipt_id: receipt.id,
        delivery,
        delivery_status,
        next_retry_at,
    }))
}

/// One scheduler tick. Idempotent and safe to call from multiple processes.
pub fn run_due_schedules_once(db_path: &Path) -> Result<Vec<ScheduledEvidenceRun>, AppError> {
    let conn = open_scheduler_db(db_path)?;
    let due = list_due_schedules(&conn).map_err(AppError::RuntimeError)?;
    drop(conn);
    let mut runs = Vec::new();
    for schedule in due {
        match run_one_schedule(db_path, &schedule) {
            Ok(Some(run)) => runs.push(run),
            Ok(None) => {} // claimed elsewhere — not an error, not a duplicate
            Err(error) => eprintln!(
                "[EVIDENCE] scheduled export {} failed: {error}",
                schedule.id
            ),
        }
    }
    Ok(runs)
}

async fn evidence_scheduler_loop(db_path: PathBuf) {
    use tokio::time::{interval, Duration, MissedTickBehavior};
    let mut ticker = interval(Duration::from_secs(SCHEDULER_POLL_SECS));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        ticker.tick().await; // first tick fires immediately at startup
        let db = db_path.clone();
        match tokio::task::spawn_blocking(move || run_due_schedules_once(&db)).await {
            Ok(Ok(runs)) => {
                for run in runs {
                    tracing::info!(
                        schedule_id = %run.schedule_id,
                        path = %run.path,
                        receipt_id = run.receipt_id,
                        "scheduled evidence package written locally"
                    );
                }
            }
            Ok(Err(error)) => {
                tracing::warn!(%error, "scheduled evidence tick failed");
            }
            Err(error) => {
                tracing::warn!(%error, "scheduled evidence blocking task failed");
            }
        }
    }
}

static SCHEDULER_STARTED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

/// Start the background evidence scheduler for this database. Safe to call
/// more than once: a second call for the same db is a no-op.
///
/// Called from `lib.rs` setup after the database path and product tables exist:
/// `evidence::start_evidence_scheduler(db_path.clone());`
pub fn start_evidence_scheduler(db_path: PathBuf) {
    let key = db_path
        .canonicalize()
        .unwrap_or_else(|_| db_path.clone())
        .to_string_lossy()
        .to_string();
    let started = SCHEDULER_STARTED.get_or_init(|| Mutex::new(HashSet::new()));
    let inserted = match started.lock() {
        Ok(mut guard) => guard.insert(key),
        Err(_) => {
            eprintln!("[EVIDENCE] scheduler registry poisoned; not starting");
            return;
        }
    };
    if !inserted {
        eprintln!("[EVIDENCE] scheduler already running for {}", db_path.display());
        return;
    }

    // Tauri setup runs on a thread that may or may not be inside the Tokio
    // runtime. Prefer a real Tokio task when there is one; otherwise give the
    // scheduler its own single-threaded runtime on a named thread.
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(evidence_scheduler_loop(db_path));
        return;
    }
    if let Err(error) = std::thread::Builder::new()
        .name("evidence-scheduler".to_string())
        .spawn(move || match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(runtime) => runtime.block_on(evidence_scheduler_loop(db_path)),
            Err(error) => eprintln!("[EVIDENCE] scheduler runtime failed: {error}"),
        })
    {
        eprintln!("[EVIDENCE] failed to spawn scheduler thread: {error}");
    }
}

/// Inspect schedules that are currently due (Tauri command: `evidence_due_list`).
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_due_list(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<DueEvidenceSchedule>, String> {
    require_evidence_permission(db_path.as_path(), crate::team_host::rbac::Permission::AuditRead)?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| e.to_string())?;
    list_due_schedules(&conn)
}

/// Manually trigger one scheduler tick (Tauri command: `evidence_run_due`).
#[tauri::command(rename_all = "snake_case")]
pub fn evidence_run_due(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<ScheduledEvidenceRun>, String> {
    require_evidence_permission(
        db_path.as_path(),
        crate::team_host::rbac::Permission::ComplianceExport,
    )?;
    run_due_schedules_once(db_path.as_path()).map_err(|e| e.to_string())
}

/// Passport metadata without generating (and therefore without mutating) a
/// passport: static product facts, trust level, SBOM file digest and the
/// locally written scheduled packages.
fn passport_metadata(db_path: &Path) -> Result<Value, AppError> {
    let (sbom_status, sbom_sha256) = match std::fs::read(evidence_dir(db_path).join("sbom.json")) {
        Ok(bytes) => ("generated", sha256_hex(&bytes)),
        Err(_) => ("not_generated", String::new()),
    };
    let mut packages: Vec<(String, String, u64)> = Vec::new();
    let root = evidence_dir(db_path).join(SCHEDULED_EVIDENCE_DIR);
    if let Ok(entries) = std::fs::read_dir(&root) {
        for entry in entries.flatten() {
            if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            if let Ok(files) = std::fs::read_dir(entry.path()) {
                for file in files.flatten() {
                    if !file.file_type().map(|t| t.is_file()).unwrap_or(false) {
                        continue;
                    }
                    let path = file.path();
                    if let Ok(bytes) = std::fs::read(&path) {
                        packages.push((
                            path.to_string_lossy().to_string(),
                            sha256_hex(&bytes),
                            bytes.len() as u64,
                        ));
                    }
                }
            }
        }
    }
    packages.sort();
    Ok(json!({
        "product": {
            "name": env!("CARGO_PKG_NAME"),
            "version": env!("CARGO_PKG_VERSION"),
        },
        "signature_trust": crate::signature_trust::trust_level(),
        "sbom_status": sbom_status,
        "sbom_sha256": sbom_sha256,
        "scheduled_packages": packages
            .into_iter()
            .map(|(path, sha256, bytes)| json!({ "path": path, "sha256": sha256, "bytes": bytes }))
            .collect::<Vec<_>>(),
        "disclaimer": DISCLAIMER,
    }))
}

/// Dispatcher for the headless admin bridge. Only read-only commands listed in
/// `ADMIN_READ_ALLOWLIST` can reach this point; write commands are rejected by
/// name before any database access happens.
pub fn admin_read_only_command(db_path: &Path, cmd: &str) -> Result<Value, AppError> {
    if !ADMIN_READ_ALLOWLIST.contains(&cmd) {
        return Err(AppError::RuntimeError(format!(
            "Admin command '{cmd}' is not in the read-only allowlist"
        )));
    }
    match cmd {
        "verify_audit_chain" => {
            let conn = Connection::open(db_path)?;
            Ok(serde_json::to_value(audit_logger::verify_chain(&conn)?)?)
        }
        "intake_list" => {
            let conn = Connection::open(db_path)?;
            crate::use_case_intake::ensure_tables(&conn).map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(
                crate::use_case_intake::list_intakes(&conn).map_err(AppError::RuntimeError)?,
            )?)
        }
        "provider_list" => {
            let providers = crate::providers::global_registry()
                .lock()
                .map(|registry| registry.list())
                .map_err(|_| AppError::RuntimeError("Provider registry lock poisoned".into()))?;
            Ok(serde_json::to_value(providers)?)
        }
        "get_usage_stats" => {
            let stats = crate::usage_tracker::UsageTracker::get_stats(
                db_path,
                &crate::usage_tracker::UsageQuery {
                    user_id: None,
                    model_name: None,
                    from_date: None,
                    to_date: None,
                    limit: None,
                },
            )
            .map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(stats)?)
        }
        "list_team_members" => {
            let conn = Connection::open(db_path)?;
            crate::team_seats::ensure_tables(&conn).map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(
                crate::team_seats::list_members(&conn).map_err(AppError::RuntimeError)?,
            )?)
        }
        "passport_metadata" => passport_metadata(db_path),
        "audit_readonly_enabled" => {
            Ok(serde_json::to_value(audit_readonly_enabled(db_path)?)?)
        }
        "evidence_due_list" => {
            let conn = Connection::open(db_path)?;
            Ok(serde_json::to_value(
                list_due_schedules(&conn).map_err(AppError::RuntimeError)?,
            )?)
        }
        "evidence_retention_get" => {
            let conn = Connection::open(db_path)?;
            Ok(serde_json::to_value(
                effective_retention_policy(&conn).map_err(AppError::RuntimeError)?,
            )?)
        }
        _ => Err(AppError::RuntimeError(format!(
            "Admin command '{cmd}' is not in the read-only allowlist"
        ))),
    }
}

/// State-changing commands the headless admin bridge may dispatch. Kept
/// separate from [`ADMIN_READ_ALLOWLIST`] so a read-only deployment cannot
/// reach a write by renaming it in a request.
const ADMIN_WRITE_ALLOWLIST: &[&str] = &[
    "intake_triage",
    "intake_decide",
    "jit_approve",
    "evidence_schedule_export",
];

fn admin_arg(args: &Value, key: &str) -> Result<String, AppError> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            AppError::RuntimeError(format!("Admin write command requires '{key}'"))
        })
}

/// Dispatcher for authenticated admin writes.
///
/// The caller must already have passed the Bearer-token gate. Trust is NOT
/// taken from the request: the actor is resolved from the signed licence /
/// local roster by each module's claim resolver, and each module's authorizer
/// re-checks its RBAC permission before any row is touched. With no resolver or
/// authorizer registered the modules fail closed.
pub fn admin_write_command(
    db_path: &Path,
    cmd: &str,
    args: &Value,
) -> Result<Value, AppError> {
    if !ADMIN_WRITE_ALLOWLIST.contains(&cmd) {
        return Err(AppError::RuntimeError(format!(
            "Admin command '{cmd}' is not in the write allowlist"
        )));
    }
    if !args.is_object() {
        return Err(AppError::RuntimeError(
            "Admin write command requires an object of arguments".to_string(),
        ));
    }
    let mut conn = Connection::open(db_path)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;

    match cmd {
        "intake_triage" => {
            crate::use_case_intake::ensure_tables(&conn).map_err(AppError::RuntimeError)?;
            let actor = crate::use_case_intake::effective_actor(&conn, "")
                .map_err(AppError::RuntimeError)?;
            crate::use_case_intake::authorize(&conn, &actor, "intake:write")
                .map_err(AppError::RuntimeError)?;
            let id = admin_arg(args, "id")?;
            let tier = admin_arg(args, "tier")?;
            let record = crate::use_case_intake::triage_intake(&conn, &id, &tier, &actor)
                .map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(record)?)
        }
        "intake_decide" => {
            crate::use_case_intake::ensure_tables(&conn).map_err(AppError::RuntimeError)?;
            let actor = crate::use_case_intake::effective_actor(&conn, "")
                .map_err(AppError::RuntimeError)?;
            crate::use_case_intake::authorize(&conn, &actor, "intake:write")
                .map_err(AppError::RuntimeError)?;
            let id = admin_arg(args, "id")?;
            let decision = admin_arg(args, "decision")?;
            let review_json = args
                .get("review_json")
                .and_then(Value::as_str)
                .unwrap_or("{}")
                .to_string();
            let record = crate::use_case_intake::decide_intake(
                &conn, &id, &decision, &review_json, &actor,
            )
            .map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(record)?)
        }
        "jit_approve" => {
            crate::access_reviews::ensure_tables(&conn).map_err(AppError::RuntimeError)?;
            let actor = crate::access_reviews::effective_actor(&conn, "")
                .map_err(AppError::RuntimeError)?;
            crate::access_reviews::authorize(&conn, &actor, "access:write")
                .map_err(AppError::RuntimeError)?;
            let id = admin_arg(args, "id")?;
            // The renderer's `approver` is deliberately ignored: the signed
            // licence identity is the only actor allowed to be recorded.
            let record = crate::access_reviews::approve_jit_request(&conn, &id, &actor, &actor)
                .map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(record)?)
        }
        "evidence_schedule_export" => {
            require_evidence_permission(
                db_path,
                crate::team_host::rbac::Permission::ComplianceExport,
            )
            .map_err(AppError::RuntimeError)?;
            let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
            if actor.trim().is_empty() {
                return Err(AppError::RuntimeError(
                    "No authoritative actor available for evidence schedule export".to_string(),
                ));
            }
            let format = admin_arg(args, "format")?;
            let interval_hours = args
                .get("interval_hours")
                .and_then(Value::as_i64)
                .ok_or_else(|| {
                    AppError::RuntimeError("Admin write requires 'interval_hours'".to_string())
                })?;
            let recipient = admin_arg(args, "recipient")?;
            let schedule =
                create_export_schedule(&conn, &format, interval_hours, &recipient, &actor)
                    .map_err(AppError::RuntimeError)?;
            Ok(serde_json::to_value(schedule)?)
        }
        _ => Err(AppError::RuntimeError(format!(
            "Admin command '{cmd}' is not in the write allowlist"
        ))),
    }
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
    fn passport_carries_a_real_reproducible_sbom() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["sbom_status"], "generated");
        assert_eq!(value["sbom_generated"], true);

        // The hash is the SHA-256 of the exact sbom.json bytes written beside
        // the evidence, and is reproducible across independent generations.
        let sbom1 = generate_sbom_for_db(db.path()).unwrap();
        let sbom2 = generate_sbom_for_db(db.path()).unwrap();
        assert_eq!(sbom1.sha256, sbom2.sha256);
        assert_eq!(sbom1.sha256, value["sbom_hash"].as_str().unwrap());
        assert_eq!(sbom1.component_count, sbom2.component_count);
        assert!(sbom1.component_count > 10);
        assert!(sbom1.bom_json.contains("CycloneDX"));
        assert!(Path::new(&sbom1.path).exists());
        assert_eq!(
            sha256_hex(sbom1.bom_json.as_bytes()),
            sbom1.sha256
        );
        // A placeholder is never silently used on the production path.
        assert_ne!(value["sbom_hash"], sha256_hex(SBOM_PLACEHOLDER_MARKER));

        let verification = verify_passport(&json).unwrap();
        assert_eq!(verification.sbom_generated, true);
        assert!(
            !verification.reasons.iter().any(|r| r == SBOM_PLACEHOLDER_REASON),
            "{:?}",
            verification.reasons
        );
        assert!(verification.valid, "{:?}", verification.reasons);
    }

    #[test]
    fn verifier_surfaces_a_placeholder_when_one_is_supplied() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let mut value: Value = serde_json::from_str(&json).unwrap();
        // Simulate a legacy passport that still carries the old placeholder.
        value["sbom_generated"] = json!(false);
        value["sbom_status"] = json!("placeholder");
        value["sbom_hash"] = json!(sha256_hex(SBOM_PLACEHOLDER_MARKER));
        // Re-sign so the only failing signal is the SBOM status. The verifier
        // excludes `signature` from the digest, so do the same here.
        value["signature"] = Value::Null;
        let digest = sha256_hex(canonical_json(&value).as_bytes());
        let key = audit_logger::load_or_create_signing_key().unwrap();
        value["signature"] = json!(audit_logger::sign_hash(&key, &digest).unwrap());
        let verification = verify_passport(&serde_json::to_string(&value).unwrap()).unwrap();
        assert_eq!(verification.sbom_generated, false);
        assert!(
            verification.reasons.iter().any(|r| r == SBOM_PLACEHOLDER_REASON),
            "{:?}",
            verification.reasons
        );
    }

    #[test]
    fn passport_carries_trace_evidence_mapping() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();
        let mapping = &value["trace_evidence_mapping"];
        assert!(mapping["receipt_field_mapping"]["integrity_hash"]["eat"]
            .as_str()
            .unwrap()
            .contains("measurement"));
        assert!(mapping["appraisal"]["rats"]
            .as_str()
            .unwrap()
            .contains("Verifier"));
        assert_eq!(mapping["appraisal"]["checked_receipts"], 1);
    }

    #[test]
    fn written_pdf_is_valid_and_contains_passport_fields() {
        let db = seeded();
        let json = build_compliance_passport(db.path()).unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("passport.pdf");
        write_passport_pdf(&path, &passport_pdf_lines(&value)).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(bytes.starts_with(b"%PDF-1.4"));
        assert!(bytes.windows(5).any(|w| w == b"%%EOF"));
        // lopdf is already a dependency; parsing proves structural validity.
        let doc = lopdf::Document::load(&path).expect("lopdf parses our PDF");
        assert_eq!(doc.get_pages().len(), 1);
    }

    #[test]
    fn signed_pdf_verifies_standalone_and_detects_byte_tampering() {
        let db = seeded();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("passport.pdf");
        build_signed_passport_pdf(db.path(), &path).unwrap();

        let good = verify_passport_pdf(&path).unwrap();
        assert!(good.valid, "{good:?}");
        assert!(good.reason.is_empty());
        assert!(!good.trust.is_empty());

        // The signed PDF is still structurally valid for ordinary readers.
        lopdf::Document::load(&path).expect("signed PDF still parses");

        let mut bytes = std::fs::read(&path).unwrap();
        let body_len = split_pdf_signature(&bytes).unwrap().0.len();
        bytes[body_len / 2] ^= 0x01; // flip one byte of the printable document
        let tampered = dir.path().join("tampered.pdf");
        std::fs::write(&tampered, bytes).unwrap();
        let bad = verify_passport_pdf(&tampered).unwrap();
        assert!(!bad.valid);
        assert!(bad.reason.contains("modified"), "{bad:?}");
    }

    #[test]
    fn outbox_receipt_commits_in_tx_and_rolls_back_with_state() {
        let db = seeded();
        let mut conn = Connection::open(db.path()).unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        let before = audit_logger::verify_chain(&conn).unwrap().checked;

        // Commit path: receipt and state change land together.
        {
            let tx = conn.transaction().unwrap();
            tx.execute("INSERT INTO conversations (id) VALUES ('receipt-tx')", [])
                .unwrap();
            emit_receipt_in_tx(
                &tx,
                "fleet.completed",
                AuditSeverity::Info,
                Some("alice"),
                Some("corr-1"),
                "atomic receipt",
            )
            .unwrap();
            tx.commit().unwrap();
        }
        let after = audit_logger::verify_chain(&conn).unwrap().checked;
        assert_eq!(after, before + 1);

        // Rollback path: dropping the tx removes both the state and the receipt.
        {
            let tx = conn.transaction().unwrap();
            tx.execute("INSERT INTO conversations (id) VALUES ('rolled-back')", [])
                .unwrap();
            emit_receipt_in_tx(
                &tx,
                "fleet.failed",
                AuditSeverity::Warning,
                Some("bob"),
                None,
                "rolled back",
            )
            .unwrap();
            // No commit -> transaction rolls back on drop.
        }
        assert_eq!(audit_logger::verify_chain(&conn).unwrap().checked, after);
        let rolled: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM conversations WHERE id = 'rolled-back'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rolled, 0);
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
    fn passport_does_not_fabricate_open_ports() {
        let db = seeded();
        let value: Value =
            serde_json::from_str(&build_compliance_passport(db.path()).unwrap()).unwrap();
        let network = &value["posture"]["network"];
        assert!(
            network["open_ports"].is_null(),
            "no listener inventory exists; [] would be fabricated: {network}"
        );
        assert_eq!(network["open_ports_status"], "unavailable");
        assert!(network["open_ports_reason"].as_str().unwrap().contains("fabricated"));
        assert!(network["egress_snapshot"]["allowlist"].is_array());
    }

    #[test]
    fn retry_due_predicate_honors_next_retry_at() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_product_tables(&conn).unwrap();
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO evidence_export_schedules
             (id, format, interval_hours, recipient, enabled, created_by, created_at, last_run_at, next_retry_at)
             VALUES ('ees_retry', 'json', 24, 'https://siem.example', 1, 'admin', ?1, ?1, ?2)",
            params![now, (Utc::now() + chrono::Duration::hours(1)).to_rfc3339()],
        )
        .unwrap();
        assert_eq!(list_due_schedules(&conn).unwrap().len(), 0);
        conn.execute(
            "UPDATE evidence_export_schedules SET next_retry_at = ?1 WHERE id = 'ees_retry'",
            params![(Utc::now() - chrono::Duration::minutes(1)).to_rfc3339()],
        )
        .unwrap();
        let due = list_due_schedules(&conn).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].delivery_status, None);
        assert!(due[0].next_retry_at.is_some());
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

    #[test]
    fn retention_policy_defaults_to_six_months_and_refuses_shorter() {
        let conn = Connection::open_in_memory().unwrap();
        let default = effective_retention_policy(&conn).unwrap();
        assert_eq!(default.months, 6);
        assert!(!default.legal_hold);
        assert!(validate_retention_months(5).is_err());
        assert!(validate_retention_months(0).is_err());
        assert!(validate_retention_months(-1).is_err());
        assert_eq!(validate_retention_months(6).unwrap(), 6);

        let updated = set_retention_policy(&conn, 24, true, "admin@example.com").unwrap();
        assert_eq!(updated.months, 24);
        assert!(updated.legal_hold);
        assert_eq!(effective_retention_policy(&conn).unwrap().months, 24);
        // A shorter request must not overwrite the existing policy.
        assert!(set_retention_policy(&conn, 3, false, "admin@example.com").is_err());
        assert_eq!(effective_retention_policy(&conn).unwrap().months, 24);
    }

    #[test]
    fn retention_never_shortens_a_longer_existing_policy() {
        let conn = Connection::open_in_memory().unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        let first = set_retention_policy(&conn, 36, true, "admin@example.com").unwrap();
        assert_eq!(first.months, 36);
        assert!(first.legal_hold);

        // 12 months satisfies the absolute >= 6 floor but is still shorter
        // than the 36 months already promised — it must be refused.
        let error = set_retention_policy(&conn, 12, false, "admin@example.com").unwrap_err();
        assert!(error.contains("cannot be shortened"), "{error}");
        let unchanged = effective_retention_policy(&conn).unwrap();
        assert_eq!(unchanged.months, 36);
        assert!(unchanged.legal_hold);

        // Extending (or holding steady) is allowed; legal_hold stays explicit.
        let extended = set_retention_policy(&conn, 48, false, "admin@example.com").unwrap();
        assert_eq!(extended.months, 48);
        assert!(!extended.legal_hold);
    }

    #[test]
    fn scheduled_export_records_intent_without_delivery() {
        let conn = Connection::open_in_memory().unwrap();
        audit_logger::ensure_table(&conn).unwrap();
        assert!(normalize_export_format("JSON").unwrap() == "json");
        assert!(normalize_export_format("xml").is_err());
        assert!(create_export_schedule(&conn, "json", 0, "auditor@example.com", "a").is_err());
        assert!(create_export_schedule(&conn, "json", 24, "", "a").is_err());

        let schedule =
            create_export_schedule(&conn, "json", 24, "auditor@example.com", "admin").unwrap();
        assert_eq!(schedule.interval_hours, 24);
        assert!(schedule.enabled);
        assert_eq!(list_export_schedules(&conn).unwrap().len(), 1);
        let events = audit_logger::query_audit_events(&conn, None).unwrap();
        assert!(events
            .iter()
            .any(|event| event.event_type == "evidence.export_scheduled"
                && event.details.contains("recorded_only")));
    }
}
