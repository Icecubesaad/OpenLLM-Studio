//! Supply-chain "Notary": content hashing and Ed25519 signing of local
//! artifacts (downloaded model files and llama.cpp binaries).
//!
//! The signing key is the single canonical device key owned by `audit_logger`
//! (32 raw Ed25519 secret-key bytes in the OS application-data directory).
//! Notary deliberately has no second key loader: [device_key] delegates to
//! `audit_logger::load_or_create_signing_key`, so receipts, passports and
//! notarised artifacts are always signed by the same identity, with the same
//! hardened file permissions and symlink rejection.

use crate::error::AppError;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// Name of the canonical device key file (owned by `audit_logger`).
pub const KEY_FILE_NAME: &str = "receipt-signing.key";

// ---------------------------------------------------------------------------
// Data model
// ---------------------------------------------------------------------------

/// A signed attestation over a single local artifact.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotaryRecord {
    pub path: String,
    pub sha256: String,
    pub size: u64,
    pub source: String,
    pub signed_at: String,
    /// Hex-encoded 64-byte Ed25519 signature.
    pub signature: String,
    /// Hex-encoded 32-byte Ed25519 verifying (public) key.
    pub signer_id: String,
}

/// A signed collection of notary records.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotaryManifest {
    pub version: u32,
    pub artifacts: Vec<NotaryRecord>,
    /// Hex-encoded SHA-256 over the canonical artifact list.
    pub manifest_hash: String,
    /// Hex-encoded Ed25519 signature over `manifest_hash`.
    pub signature: String,
}

/// In-memory trust badge produced when an artifact is observed. Downloads do
/// not fail when no signature exists — the badge simply stays unverified.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotaryBadge {
    pub path: String,
    pub sha256: String,
    pub source: String,
    pub signature_present: bool,
    pub verified: bool,
}

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/// Stream a file through SHA-256 (constant memory, works for multi-GB GGUFs).
pub fn hash_file(path: &Path) -> Result<String, AppError> {
    let mut file = File::open(path).map_err(|e| {
        AppError::RuntimeError(format!("Failed to open '{}' for hashing: {}", path.display(), e))
    })?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buf).map_err(|e| {
            AppError::RuntimeError(format!("Failed reading '{}' while hashing: {}", path.display(), e))
        })?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

// ---------------------------------------------------------------------------
// Device key
// ---------------------------------------------------------------------------

/// Load the one canonical device Ed25519 key, creating it if absent.
///
/// This is a thin delegate to `audit_logger::load_or_create_signing_key`, which
/// owns the key path, hardens permissions (0600 on Unix), rejects symlinks and
/// handles create races. There is intentionally no notary-specific key file.
pub fn device_key() -> Result<SigningKey, AppError> {
    crate::audit_logger::load_or_create_signing_key()
}

// ---------------------------------------------------------------------------
// Record signing / verification
// ---------------------------------------------------------------------------

/// Canonical bytes covered by a record signature. The signed fields are the
/// ones an attacker would tamper with; `signature` and `signer_id` are outputs.
fn record_payload(record: &NotaryRecord) -> Vec<u8> {
    format!(
        "notary-record-v1\npath={}\nsha256={}\nsize={}\nsource={}\nsigned_at={}",
        record.path, record.sha256, record.size, record.source, record.signed_at
    )
    .into_bytes()
}

/// Sign a file with an explicitly supplied key (used by tests and by callers
/// that already hold the device key).
pub fn sign_record_with_key(
    path: &Path,
    source: &str,
    key: &SigningKey,
) -> Result<NotaryRecord, AppError> {
    let sha256 = hash_file(path)?;
    let size = std::fs::metadata(path)
        .map(|m| m.len())
        .map_err(|e| AppError::RuntimeError(format!("Failed to stat '{}': {}", path.display(), e)))?;

    let mut record = NotaryRecord {
        path: path.to_string_lossy().to_string(),
        sha256,
        size,
        source: source.to_string(),
        signed_at: chrono::Utc::now().to_rfc3339(),
        signature: String::new(),
        signer_id: hex::encode(key.verifying_key().to_bytes()),
    };
    let signature = key.sign(&record_payload(&record));
    record.signature = hex::encode(signature.to_bytes());
    Ok(record)
}

/// Hash and sign a file using the device key.
pub fn sign_record(path: &Path, source: &str) -> Result<NotaryRecord, AppError> {
    let key = device_key()?;
    sign_record_with_key(path, source, &key)
}

/// Verify a record against an explicit verifying key.
pub fn verify_record_with_key(record: &NotaryRecord, key: &VerifyingKey) -> bool {
    let sig_bytes = match hex::decode(&record.signature) {
        Ok(b) => b,
        Err(_) => return false,
    };
    let signature = match Signature::from_slice(&sig_bytes) {
        Ok(s) => s,
        Err(_) => return false,
    };
    key.verify(&record_payload(record), &signature).is_ok()
}

/// Self-consistency check: the signature matches the public key carried by the
/// record. This does NOT establish identity — see [`verify_record_with_trust`].
fn verify_record_self_consistent(record: &NotaryRecord) -> bool {
    let key_bytes = match hex::decode(&record.signer_id) {
        Ok(b) => b,
        Err(_) => return false,
    };
    let arr: [u8; 32] = match key_bytes.try_into() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let key = match VerifyingKey::from_bytes(&arr) {
        Ok(k) => k,
        Err(_) => return false,
    };
    verify_record_with_key(record, &key)
}

/// Verification result including the trust level that was actually applied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordVerification {
    pub valid: bool,
    /// `pinned` when a trust anchor was configured, else `self-attested`.
    pub trust: String,
}

/// Verify a record's signature AND, when configured, its identity against the
/// pinned trust anchor. With no anchor the legacy self-consistency behaviour is
/// preserved and the result is explicitly marked `self-attested`.
pub fn verify_record_with_trust(record: &NotaryRecord) -> RecordVerification {
    if !verify_record_self_consistent(record) {
        return RecordVerification {
            valid: false,
            trust: crate::signature_trust::trust_level().to_string(),
        };
    }
    match crate::signature_trust::pinned_anchor_status() {
        crate::signature_trust::AnchorStatus::Configured(_) => RecordVerification {
            valid: crate::signature_trust::verify_against_trust(
                &record.signature,
                &record_payload(record),
            ),
            trust: "pinned".to_string(),
        },
        // A malformed configured anchor is a hard error in
        // `signature_trust`; treating it as "no anchor" here would let a
        // broken trust configuration silently downgrade to self-attested.
        crate::signature_trust::AnchorStatus::Malformed(error) => {
            tracing::warn!(
                %error,
                "[notary] refusing verification: pinned trust anchor is malformed"
            );
            RecordVerification {
                valid: false,
                trust: "invalid-anchor".to_string(),
            }
        }
        crate::signature_trust::AnchorStatus::NotConfigured { .. } => RecordVerification {
            valid: true,
            trust: "self-attested".to_string(),
        },
    }
}

/// Verify a record using the signer identity embedded in the record itself,
/// additionally enforcing the pinned trust anchor when one is configured.
pub fn verify_record(record: &NotaryRecord) -> bool {
    verify_record_with_trust(record).valid
}

// ---------------------------------------------------------------------------
// Manifest signing / verification
// ---------------------------------------------------------------------------

/// Deterministic byte representation of the artifact list. JSON serialization
/// of structs is field-order stable, so this is safe to hash and re-compute.
fn manifest_payload(artifacts: &[NotaryRecord]) -> Vec<u8> {
    serde_json::to_vec(artifacts).unwrap_or_default()
}

/// Compute the manifest hash for a list of artifacts.
pub fn compute_manifest_hash(artifacts: &[NotaryRecord]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"notary-manifest-v1\n");
    hasher.update(&manifest_payload(artifacts));
    hex::encode(hasher.finalize())
}

pub fn sign_manifest_with_key(
    artifacts: Vec<NotaryRecord>,
    key: &SigningKey,
) -> Result<NotaryManifest, AppError> {
    let manifest_hash = compute_manifest_hash(&artifacts);
    let signature = key.sign(manifest_hash.as_bytes());
    Ok(NotaryManifest {
        version: 1,
        artifacts,
        manifest_hash,
        signature: hex::encode(signature.to_bytes()),
    })
}

pub fn sign_manifest(artifacts: Vec<NotaryRecord>) -> Result<NotaryManifest, AppError> {
    let key = device_key()?;
    sign_manifest_with_key(artifacts, &key)
}

/// Verify both the manifest hash and its Ed25519 signature.
///
/// When a trust anchor is pinned, the manifest signature must verify against
/// that anchor — a self-consistent manifest signed by another key is rejected.
/// With no anchor configured, the verifying key is taken from the first signed
/// artifact (legacy self-attested behaviour, independent of local key-file
/// state). A malformed anchor is a hard error, never "no anchor".
pub fn verify_manifest(manifest: &NotaryManifest) -> bool {
    if manifest.version != 1 || manifest.artifacts.is_empty() {
        return false;
    }
    if compute_manifest_hash(&manifest.artifacts) != manifest.manifest_hash {
        return false;
    }
    match crate::signature_trust::pinned_anchor_status() {
        crate::signature_trust::AnchorStatus::Configured(_) => {
            return crate::signature_trust::verify_against_trust(
                &manifest.signature,
                manifest.manifest_hash.as_bytes(),
            );
        }
        crate::signature_trust::AnchorStatus::Malformed(error) => {
            tracing::warn!(%error, "[notary] refusing manifest verification: pinned trust anchor is malformed");
            return false;
        }
        crate::signature_trust::AnchorStatus::NotConfigured { .. } => {}
    }
    let sig_bytes = match hex::decode(&manifest.signature) {
        Ok(b) => b,
        Err(_) => return false,
    };
    let signature = match Signature::from_slice(&sig_bytes) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let key_bytes = match hex::decode(&manifest.artifacts[0].signer_id) {
        Ok(b) => b,
        Err(_) => return false,
    };
    let arr: [u8; 32] = match key_bytes.try_into() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let key = match VerifyingKey::from_bytes(&arr) {
        Ok(k) => k,
        Err(_) => return false,
    };
    key.verify(manifest.manifest_hash.as_bytes(), &signature).is_ok()
}

// ---------------------------------------------------------------------------
// In-memory trust badges
// ---------------------------------------------------------------------------

static BADGES: OnceLock<Mutex<Vec<NotaryBadge>>> = OnceLock::new();

fn badge_store() -> &'static Mutex<Vec<NotaryBadge>> {
    BADGES.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn record_badge(badge: NotaryBadge) {
    if let Ok(mut badges) = badge_store().lock() {
        badges.retain(|existing| existing.path != badge.path);
        badges.push(badge);
    }
}

/// Best-effort hash + unverified badge. Never fails the calling download.
pub fn observe_file(path: &Path, source: &str) -> Result<String, AppError> {
    let sha256 = hash_file(path)?;
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    // Log only the file name — full absolute paths can leak the OS username.
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "<unknown>".to_string());
    println!(
        "[NOTARY] observed artifact file={} bytes={} sha256={} source={} (no signature present: unverified)",
        file_name, size, sha256, source
    );
    mark_unverified(&path.to_string_lossy(), &sha256, source);
    Ok(sha256)
}

pub fn mark_unverified(path: &str, sha256: &str, source: &str) {
    record_badge(NotaryBadge {
        path: path.to_string(),
        sha256: sha256.to_string(),
        source: source.to_string(),
        signature_present: false,
        verified: false,
    });
}

pub fn mark_verified(path: &str, sha256: &str, source: &str) {
    record_badge(NotaryBadge {
        path: path.to_string(),
        sha256: sha256.to_string(),
        source: source.to_string(),
        signature_present: true,
        verified: true,
    });
}

pub fn current_badges() -> Vec<NotaryBadge> {
    badge_store()
        .lock()
        .map(|badges| badges.clone())
        .unwrap_or_default()
}

pub fn badge_for_path(path: &str) -> Option<NotaryBadge> {
    badge_store()
        .lock()
        .ok()?
        .iter()
        .find(|badge| badge.path == path)
        .cloned()
}

// ---------------------------------------------------------------------------
// Pre-load verification (P3: Notary gate before spawning llama-server)
// ---------------------------------------------------------------------------

/// Decision produced before an artifact (model or runtime binary) is loaded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "lowercase")]
pub enum NotaryDecision {
    /// A valid signed record exists (or an expected hash was supplied and matched).
    Allow { sha256: String, trust: String },
    /// No signed record exists. Development flows proceed with a logged warning.
    Warn { reason: String },
    /// A signed record exists but fails verification (or the hash mismatches).
    Deny { reason: String },
}

impl NotaryDecision {
    pub fn kind(&self) -> &'static str {
        match self {
            NotaryDecision::Allow { .. } => "allow",
            NotaryDecision::Warn { .. } => "warn",
            NotaryDecision::Deny { .. } => "deny",
        }
    }

    pub fn is_denied(&self) -> bool {
        matches!(self, NotaryDecision::Deny { .. })
    }
}

/// Translate a pre-load decision into an enforced load gate.
///
/// `Allow` and `Warn` proceed (a `Warn` is the expected development flow when
/// no signed sidecar exists). A `Deny` refuses the load with an error that names
/// the verification failure. Callers should quarantine/delete the artifact
/// before propagating this error.
pub fn enforce_decision(decision: &NotaryDecision) -> Result<(), AppError> {
    match decision {
        NotaryDecision::Deny { reason } => Err(AppError::RuntimeError(format!(
            "Notary verification refused to load artifact: {reason}"
        ))),
        NotaryDecision::Allow { .. } | NotaryDecision::Warn { .. } => Ok(()),
    }
}

/// Sidecar path for a signed record belonging to `path`.
pub fn record_sidecar_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "artifact".to_string());
    path.with_file_name(format!("{name}.notary.json"))
}

fn read_sidecar(path: &Path) -> Option<NotaryRecord> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Persist a signed record next to its artifact so `verify_before_load` can
/// enforce it on the next load.
pub fn write_sidecar(record: &NotaryRecord) -> Result<PathBuf, AppError> {
    let artifact = Path::new(&record.path);
    let sidecar = record_sidecar_path(artifact);
    let json = serde_json::to_vec_pretty(record)?;
    std::fs::write(&sidecar, json).map_err(|e| {
        AppError::RuntimeError(format!(
            "Failed to write notary sidecar '{}': {e}",
            sidecar.display()
        ))
    })?;
    Ok(sidecar)
}

/// Verify an artifact before it is loaded by the runtime.
///
/// * A signed record that fails verification (or whose hash does not match the
///   bytes on disk) produces `Deny` — the caller must refuse the load.
/// * An optional `expected_sha256` from a download manifest is enforced too.
/// * No signed record produces `Warn` so local development and existing
///   downloads keep working — but only on self-attested installs. When a pinned
///   trust anchor is configured, a missing sidecar **or a missing artifact**
///   produces `Deny`.
pub fn verify_before_load(
    path: &Path,
    expected_sha256: Option<&str>,
) -> Result<NotaryDecision, AppError> {
    if !path.is_file() {
        // A self-attested dev install keeps the historical Warn flow, but when
        // an operator pinned a trust anchor there is no way to verify an
        // artifact that is not on disk: fail closed. A malformed anchor is a
        // hard trust-configuration error and is treated the same way.
        match crate::signature_trust::pinned_anchor_status() {
            crate::signature_trust::AnchorStatus::Configured(_) => {
                return Ok(NotaryDecision::Deny {
                    reason: format!(
                        "Artifact '{}' is missing while a pinned trust anchor is configured; refusing unverified artifact",
                        path.display()
                    ),
                });
            }
            crate::signature_trust::AnchorStatus::Malformed(error) => {
                return Ok(NotaryDecision::Deny {
                    reason: format!(
                        "Pinned trust anchor is malformed ({error}); refusing missing artifact '{}'",
                        path.display()
                    ),
                });
            }
            crate::signature_trust::AnchorStatus::NotConfigured { .. } => {}
        }
        return Ok(NotaryDecision::Warn {
            reason: format!(
                "Artifact '{}' is not present on disk; notary verification skipped",
                path.display()
            ),
        });
    }

    let actual = hash_file(path)?;
    if let Some(expected) = expected_sha256 {
        if !expected.eq_ignore_ascii_case(&actual) {
            return Ok(NotaryDecision::Deny {
                reason: format!(
                    "SHA-256 mismatch for '{}': expected {expected}, found {actual}",
                    path.display()
                ),
            });
        }
    }

    let sidecar = record_sidecar_path(path);
    let Some(record) = read_sidecar(&sidecar) else {
        // Self-attested development installs keep the Warn flow. When an
        // operator pinned a trust anchor, an unsigned artifact can never be
        // verified against it, so the missing sidecar must fail closed. The
        // same applies when the configured anchor is malformed: that is a
        // hard trust-configuration error, never "no anchor".
        match crate::signature_trust::pinned_anchor_status() {
            crate::signature_trust::AnchorStatus::Configured(_) => {
                return Ok(NotaryDecision::Deny {
                    reason: format!(
                        "No signed notary record at '{}' while a pinned trust anchor is configured; refusing unverified artifact",
                        sidecar.display()
                    ),
                });
            }
            crate::signature_trust::AnchorStatus::Malformed(error) => {
                return Ok(NotaryDecision::Deny {
                    reason: format!(
                        "Pinned trust anchor is malformed ({error}); refusing unverified artifact '{}'",
                        sidecar.display()
                    ),
                });
            }
            crate::signature_trust::AnchorStatus::NotConfigured { .. } => {}
        }
        return Ok(NotaryDecision::Warn {
            reason: format!(
                "No signed notary record at '{}'; artifact is unverified (self-attested)",
                sidecar.display()
            ),
        });
    };

    if !record.sha256.eq_ignore_ascii_case(&actual) {
        return Ok(NotaryDecision::Deny {
            reason: format!(
                "Signed notary record for '{}' does not match the artifact bytes on disk",
                path.display()
            ),
        });
    }

    let verification = verify_record_with_trust(&record);
    if !verification.valid {
        return Ok(NotaryDecision::Deny {
            reason: format!(
                "Signed notary record for '{}' failed verification (trust: {})",
                path.display(),
                verification.trust
            ),
        });
    }

    Ok(NotaryDecision::Allow {
        sha256: actual,
        trust: verification.trust,
    })
}

// ---------------------------------------------------------------------------
// Tauri commands (register centrally in lib.rs / commands.rs)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub fn notary_hash_file(path: String) -> Result<String, String> {
    hash_file(Path::new(&path)).map_err(|e| e.to_string())
}

/// Signing is a governance write: once an owner/team exists it requires
/// `policy:write`. The managed db path is injected by Tauri, so the TS call
/// signature is unchanged.
#[tauri::command(rename_all = "snake_case")]
pub fn notary_sign_file(
    db_path: tauri::State<'_, std::path::PathBuf>,
    path: String,
    source: String,
) -> Result<NotaryRecord, String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path.as_path())
        .map_err(|e| e.to_string())?;
    crate::team_host::rbac::require_actor_permission_from_profile(
        &conn,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|e| e.to_string())?;
    sign_record(Path::new(&path), &source).map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub fn notary_verify_file(record: NotaryRecord) -> bool {
    verify_record(&record)
}

#[tauri::command(rename_all = "snake_case")]
pub fn notary_manifest_hash(manifest: NotaryManifest) -> String {
    compute_manifest_hash(&manifest.artifacts)
}

/// Pre-load supply-chain decision for a local artifact.
#[tauri::command(rename_all = "snake_case")]
pub fn notary_verify_before_load(
    path: String,
    expected_sha256: Option<String>,
) -> Result<NotaryDecision, String> {
    verify_before_load(Path::new(&path), expected_sha256.as_deref()).map_err(|e| e.to_string())
}
