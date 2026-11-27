//! Pinned signing trust anchor for independently verifiable evidence.
//!
//! Without a configured anchor, a signed passport/notary record can only prove
//! self-consistency (the document carries its own public key). That is reported
//! honestly as `self-attested`. When an operator pins the device public key —
//! via `OPENLLM_TRUSTED_SIGNING_PUBKEY` or `<app_data>/trusted-signing.pub` —
//! signatures from any other key are rejected, including attacker-generated
//! keypairs embedded in forged documents.
//!
//! Fail-closed: a malformed env value is an error and never falls back to the
//! file, and verification with no usable anchor always returns `false`.

use crate::error::AppError;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use std::path::PathBuf;

/// Environment variable holding the hex-encoded, pinned Ed25519 public key.
pub const TRUST_PUBKEY_ENV: &str = "OPENLLM_TRUSTED_SIGNING_PUBKEY";
/// Filename of the pinned key inside the application data directory.
pub const TRUST_FILE_NAME: &str = "trusted-signing.pub";
/// Test/CI override for the directory containing [`TRUST_FILE_NAME`].
pub const TRUST_DIR_ENV: &str = "OPENLLM_TRUST_ANCHOR_DIR";

const APP_DATA_DIR_NAME: &str = "openllm-studio";

/// Path of the optional on-disk trust anchor.
pub fn trust_anchor_path() -> Result<PathBuf, AppError> {
    if let Ok(dir) = std::env::var(TRUST_DIR_ENV) {
        if !dir.trim().is_empty() {
            return Ok(PathBuf::from(dir).join(TRUST_FILE_NAME));
        }
    }
    let base = dirs::data_local_dir().or_else(|| dirs::data_dir()).ok_or_else(|| {
        AppError::RuntimeError("Could not determine application data directory".to_string())
    })?;
    Ok(base.join(APP_DATA_DIR_NAME).join(TRUST_FILE_NAME))
}

fn parse_public_key_hex(raw: &str) -> Result<String, AppError> {
    let hex_key = raw.trim();
    if hex_key.len() != 64 || !hex_key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::RuntimeError(
            "Pinned signing public key must be 64 hex characters".to_string(),
        ));
    }
    let bytes = hex::decode(hex_key)
        .map_err(|e| AppError::RuntimeError(format!("Invalid pinned public key: {e}")))?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| AppError::RuntimeError("Pinned public key has wrong length".to_string()))?;
    VerifyingKey::from_bytes(&arr).map_err(|e| {
        AppError::RuntimeError(format!("Pinned public key is not a valid Ed25519 point: {e}"))
    })?;
    Ok(hex_key.to_ascii_lowercase())
}

/// Why a lookup for the pinned trust anchor ended in one of its three states.
///
/// The distinction matters: "no anchor configured" is a legitimate
/// self-attested install, whereas "an anchor is configured but unusable" must
/// fail closed rather than silently degrade to self-attestation.
#[derive(Debug)]
pub enum AnchorStatus {
    /// A valid anchor was configured (hex is trimmed/lowercased).
    Configured(String),
    /// Neither the environment nor the on-disk file specifies an anchor.
    NotConfigured { path: PathBuf },
    /// An anchor is present but malformed, symlinked, unreadable, or the
    /// application data directory could not be determined. Never fall back.
    Malformed(AppError),
}

/// Classify the configured trust anchor without collapsing errors into
/// "not configured". Callers that make trust decisions must use this rather
/// than treating `pinned_public_key_hex()`'s `Err` as "no anchor".
pub fn pinned_anchor_status() -> AnchorStatus {
    if let Ok(raw) = std::env::var(TRUST_PUBKEY_ENV) {
        if !raw.trim().is_empty() {
            return match parse_public_key_hex(&raw) {
                Ok(hex) => AnchorStatus::Configured(hex),
                Err(error) => AnchorStatus::Malformed(error),
            };
        }
    }

    let path = match trust_anchor_path() {
        Ok(path) => path,
        Err(error) => return AnchorStatus::Malformed(error),
    };
    match std::fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return AnchorStatus::Malformed(AppError::RuntimeError(format!(
                "Trust anchor '{}' is a symlink and was refused",
                path.display()
            )))
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return AnchorStatus::NotConfigured { path };
        }
        Err(error) => {
            return AnchorStatus::Malformed(AppError::RuntimeError(format!(
                "Cannot inspect trust anchor '{}': {error}",
                path.display()
            )))
        }
    }

    match std::fs::read_to_string(&path) {
        Ok(contents) => match parse_public_key_hex(&contents) {
            Ok(hex) => AnchorStatus::Configured(hex),
            Err(error) => AnchorStatus::Malformed(error),
        },
        Err(error) => AnchorStatus::Malformed(AppError::RuntimeError(format!(
            "Cannot read trust anchor '{}': {error}",
            path.display()
        ))),
    }
}

/// The pinned trust anchor, if one is configured.
///
/// Environment takes precedence. A present-but-invalid environment value is a
/// hard error (no file fallback), which is the fail-closed behaviour an
/// auditor expects from a trust configuration. Use [`pinned_anchor_status`]
/// when the caller must tell "no anchor" apart from "broken anchor".
pub fn pinned_public_key_hex() -> Result<String, AppError> {
    match pinned_anchor_status() {
        AnchorStatus::Configured(hex) => Ok(hex),
        AnchorStatus::NotConfigured { path } => Err(AppError::RuntimeError(format!(
            "No pinned trust anchor configured (expected '{}')",
            path.display()
        ))),
        AnchorStatus::Malformed(error) => Err(error),
    }
}

/// Honest trust level for generated and verified evidence.
///
/// `pinned` only when a usable anchor was configured, `self-attested` when
/// none was configured, and `unverifiable` when an anchor is present but
/// malformed/unreadable. A broken anchor must never be reported as the
/// self-attested case — that would hide a trust configuration failure.
pub fn trust_level() -> &'static str {
    match pinned_anchor_status() {
        AnchorStatus::Configured(_) => "pinned",
        AnchorStatus::NotConfigured { .. } => "self-attested",
        AnchorStatus::Malformed(_) => "unverifiable",
    }
}

/// Decode either a hex (Notary records) or base64 (audit receipts / passports)
/// Ed25519 signature. A 64-byte signature is required by the verifier below.
fn decode_signature(signature: &str) -> Option<Vec<u8>> {
    let sig = signature.trim();
    if sig.len() == 128 && sig.bytes().all(|b| b.is_ascii_hexdigit()) {
        return hex::decode(sig).ok();
    }
    base64::decode(sig).ok()
}

/// Verify `signature` over `payload` against an explicitly supplied pinned key.
///
/// Exposed publicly so portable verifiers (and tests) can check evidence
/// without depending on this device's environment.
pub fn verify_with_pinned_key(pinned_hex: &str, signature: &str, payload: &[u8]) -> bool {
    let key_bytes = match hex::decode(pinned_hex.trim()) {
        Ok(bytes) => bytes,
        Err(_) => return false,
    };
    let arr: [u8; 32] = match key_bytes.try_into() {
        Ok(arr) => arr,
        Err(_) => return false,
    };
    let Ok(key) = VerifyingKey::from_bytes(&arr) else {
        return false;
    };
    let sig_bytes = match decode_signature(signature) {
        Some(bytes) => bytes,
        None => return false,
    };
    if sig_bytes.len() != 64 {
        return false;
    }
    let Ok(sig) = Signature::from_slice(&sig_bytes) else {
        return false;
    };
    key.verify(payload, &sig).is_ok()
}

/// Verify a signature against the configured trust anchor.
///
/// Returns `false` when no valid anchor is configured — self-consistency checks
/// remain the caller's responsibility in that case.
pub fn verify_against_trust(signature: &str, payload: &[u8]) -> bool {
    match pinned_public_key_hex() {
        Ok(pinned) => verify_with_pinned_key(&pinned, signature, payload),
        Err(_) => false,
    }
}

/// Env mutations are process-global; serialize every test that reads or writes
/// the trust-anchor environment across the whole crate.
#[cfg(test)]
pub(crate) static TRUST_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn fixed_key(byte: u8) -> SigningKey {
        SigningKey::from_bytes(&[byte; 32])
    }

    #[test]
    fn attacker_keypair_cannot_verify_when_trust_anchor_is_configured() {
        let _guard = TRUST_ENV_LOCK.lock().unwrap();
        let owner = fixed_key(0x11);
        let attacker = fixed_key(0xAB);
        let payload = b"signed evidence payload";

        let owner_sig = hex::encode(owner.sign(payload).to_bytes());
        let attacker_sig = hex::encode(attacker.sign(payload).to_bytes());
        let owner_pub = hex::encode(owner.verifying_key().to_bytes());

        std::env::set_var(TRUST_PUBKEY_ENV, &owner_pub);
        assert_eq!(trust_level(), "pinned");
        assert_eq!(pinned_public_key_hex().unwrap(), owner_pub);
        assert!(verify_against_trust(&owner_sig, payload));
        assert!(!verify_against_trust(&attacker_sig, payload));

        // Base64 signatures (receipts / passports) use the same anchor.
        let owner_sig_b64 = base64::encode(owner.sign(payload).to_bytes());
        assert!(verify_against_trust(&owner_sig_b64, payload));

        std::env::remove_var(TRUST_PUBKEY_ENV);
    }

    #[test]
    fn malformed_env_anchor_fails_closed() {
        let _guard = TRUST_ENV_LOCK.lock().unwrap();
        std::env::set_var(TRUST_PUBKEY_ENV, "not-a-key");
        assert!(pinned_public_key_hex().is_err());
        assert!(!verify_against_trust("00", b"payload"));
        assert!(
            matches!(
                pinned_anchor_status(),
                AnchorStatus::Malformed(_)
            ),
            "a present-but-invalid env value must classify as Malformed, not NotConfigured"
        );
        std::env::remove_var(TRUST_PUBKEY_ENV);
    }

    #[test]
    fn missing_anchor_classifies_as_not_configured() {
        let _guard = TRUST_ENV_LOCK.lock().unwrap();
        let dir = tempfile::tempdir().unwrap();
        std::env::remove_var(TRUST_PUBKEY_ENV);
        std::env::set_var(TRUST_DIR_ENV, dir.path());
        assert!(matches!(
            pinned_anchor_status(),
            AnchorStatus::NotConfigured { .. }
        ));
        std::env::remove_var(TRUST_DIR_ENV);
    }

    #[test]
    fn file_anchor_is_loaded_from_app_data() {
        let _guard = TRUST_ENV_LOCK.lock().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let key = fixed_key(0x22);
        let pub_hex = hex::encode(key.verifying_key().to_bytes());
        std::fs::write(dir.path().join(TRUST_FILE_NAME), format!("{pub_hex}\n")).unwrap();

        std::env::remove_var(TRUST_PUBKEY_ENV);
        std::env::set_var(TRUST_DIR_ENV, dir.path());
        assert_eq!(pinned_public_key_hex().unwrap(), pub_hex);

        std::env::remove_var(TRUST_DIR_ENV);
    }
}
