//! Secure storage for sensitive tokens such as RPC worker auth secrets and
//! cluster TLS credentials.
//!
//! This module prefers the OS keychain via the `keyring` crate, falling back
//! to the filesystem when the keychain is unavailable, unsupported, or when
//! the `OPENLLM_FORCE_FS_KEYSTORE` environment variable is set (useful for
//! headless CI/dev environments).
//!
//! Filesystem fallback uses the user config directory with the most
//! restrictive permissions available:
//!
//! - Linux/macOS: files are created with mode `0o600` and the parent directory
//!   with mode `0o700`.
//! - Windows: relies on the user's `%LOCALAPPDATA%` profile ACLs; the parent
//!   directory is created with normal permissions because Rust's stdlib does
//!   not expose Unix-style mode bits on Windows.

use crate::error::AppError;
use std::env;
use std::fs;
use std::path::PathBuf;

/// Directory inside the user config folder where keys are persisted.
const KEY_DIR: &str = "openllm-studio/keys";

/// Service name used for OS keychain entries.
const KEYRING_SERVICE: &str = "com.openllm.studio";

/// Environment variable that, when set, bypasses the OS keychain and forces
/// filesystem-backed storage.
const FORCE_FS_KEYSTORE_VAR: &str = "OPENLLM_FORCE_FS_KEYSTORE";

/// Return the directory used to store keys.
pub fn secure_config_dir() -> Result<PathBuf, AppError> {
    let base = dirs::config_dir().ok_or_else(|| {
        AppError::RuntimeError("Could not determine user config directory".to_string())
    })?;
    Ok(base.join(KEY_DIR))
}

/// Path for a named key file.
fn key_path(name: &str) -> Result<PathBuf, AppError> {
    if name.is_empty() {
        return Err(AppError::RuntimeError("Key name cannot be empty".to_string()));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(AppError::RuntimeError(format!(
            "Key name contains invalid characters: {}",
            name
        )));
    }
    let dir = secure_config_dir()?;
    Ok(dir.join(name))
}

fn force_fs_keystore() -> bool {
    // Tests run headless in many CI environments where the OS keychain is
    // unavailable, so always use the filesystem-backed store under test.
    if cfg!(test) {
        return true;
    }
    env::var_os(FORCE_FS_KEYSTORE_VAR).is_some()
}

fn keyring_entry(name: &str) -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, name).ok()
}

/// Persist a sensitive value to the filesystem fallback.
fn store_key_fs(name: &str, value: &str) -> Result<(), AppError> {
    let path = key_path(name)?;
    let dir = path.parent().ok_or_else(|| {
        AppError::RuntimeError(format!("Could not determine parent directory for {}", name))
    })?;

    fs::create_dir_all(dir).map_err(|e| {
        AppError::RuntimeError(format!("Failed to create secure key directory: {}", e))
    })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_meta = fs::metadata(dir).map_err(|e| {
            AppError::RuntimeError(format!("Failed to read key directory metadata: {}", e))
        })?;
        let mut dir_perms = dir_meta.permissions();
        dir_perms.set_mode(0o700);
        fs::set_permissions(dir, dir_perms).map_err(|e| {
            AppError::RuntimeError(format!("Failed to set key directory permissions: {}", e))
        })?;
    }

    fs::write(&path, value).map_err(|e| {
        AppError::RuntimeError(format!("Failed to write secure key {}: {}", name, e))
    })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&path)
            .map_err(|e| AppError::RuntimeError(format!("Failed to read key metadata: {}", e)))?
            .permissions();
        perms.set_mode(0o600);
        fs::set_permissions(&path, perms).map_err(|e| {
            AppError::RuntimeError(format!("Failed to set key file permissions: {}", e))
        })?;
    }

    Ok(())
}

/// Retrieve a sensitive value from the filesystem fallback, if it exists.
fn retrieve_key_fs(name: &str) -> Result<Option<String>, AppError> {
    let path = key_path(name)?;
    match fs::read_to_string(&path) {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::RuntimeError(format!(
            "Failed to read secure key {}: {}",
            name, e
        ))),
    }
}

/// Delete a key from the filesystem fallback. Returns `Ok(())` if absent.
fn delete_key_fs(name: &str) -> Result<(), AppError> {
    let path = key_path(name)?;
    match fs::remove_file(&path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(AppError::RuntimeError(format!(
            "Failed to delete secure key {}: {}",
            name, e
        ))),
    }
}

/// Persist a sensitive value to secure storage.
///
/// Writes to the OS keychain when available, otherwise falls back to the
/// filesystem.
pub fn store_key(name: &str, value: &str) -> Result<(), AppError> {
    if !force_fs_keystore() {
        if let Some(entry) = keyring_entry(name) {
            if entry.set_password(value).is_ok() {
                // Remove any stale filesystem copy so there is a single source
                // of truth.
                let _ = delete_key_fs(name);
                return Ok(());
            }
        }
    }
    store_key_fs(name, value)
}

/// Retrieve a sensitive value from secure storage, if it exists.
///
/// Reads from the OS keychain when available, otherwise falls back to the
/// filesystem.
pub fn retrieve_key(name: &str) -> Result<Option<String>, AppError> {
    if !force_fs_keystore() {
        if let Some(entry) = keyring_entry(name) {
            match entry.get_password() {
                Ok(value) => return Ok(Some(value)),
                Err(keyring::Error::NoEntry) => {}
                Err(_) => {}
            }
        }
    }
    retrieve_key_fs(name)
}

/// Delete a key from secure storage. Returns `Ok(())` if the key was not
/// present.
pub fn delete_key(name: &str) -> Result<(), AppError> {
    if !force_fs_keystore() {
        if let Some(entry) = keyring_entry(name) {
            // Best-effort keychain deletion; ignore failures and also wipe the
            // filesystem fallback so the key is definitely gone.
            let _ = entry.delete_credential();
        }
    }
    delete_key_fs(name)
}

/// List all key names currently in secure storage.
///
/// Only filesystem-backed keys are listed because the OS keychain does not
/// expose a cross-platform enumeration API.
pub fn list_keys() -> Result<Vec<String>, AppError> {
    let dir = secure_config_dir()?;
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut keys = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| {
        AppError::RuntimeError(format!("Failed to read secure key directory: {}", e))
    })? {
        let entry = entry.map_err(|e| {
            AppError::RuntimeError(format!("Failed to read secure key directory entry: {}", e))
        })?;
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                keys.push(name.to_string());
            }
        }
    }
    Ok(keys)
}

/// Best-effort secure storage for an RPC worker auth token.
pub fn persist_rpc_token(node_id: &str, token: &str) -> Result<(), AppError> {
    let name = format!("rpc-worker-{}", sanitize_id(node_id));
    store_key(&name, token)
}

/// Load a previously persisted RPC worker auth token.
///
/// If a filesystem token exists and the keychain is available but empty, the
/// token is migrated into the keychain and the filesystem copy is removed.
pub fn load_rpc_token(node_id: &str) -> Result<Option<String>, AppError> {
    let name = format!("rpc-worker-{}", sanitize_id(node_id));

    if force_fs_keystore() {
        return retrieve_key_fs(&name);
    }

    if let Some(entry) = keyring_entry(&name) {
        match entry.get_password() {
            Ok(token) => return Ok(Some(token)),
            Err(keyring::Error::NoEntry) => {
                // Migration path: copy an existing filesystem token into the
                // keychain, then remove the filesystem copy.
                if let Some(token) = retrieve_key_fs(&name)? {
                    if entry.set_password(&token).is_ok() {
                        let _ = delete_key_fs(&name);
                    }
                    return Ok(Some(token));
                }
                return Ok(None);
            }
            Err(_) => {}
        }
    }

    retrieve_key_fs(&name)
}

pub fn sanitize_id(id: &str) -> String {
    id.replace('/', "_")
        .replace('\\', "_")
        .replace('\0', "_")
        .replace(' ', "_")
}

/// Persist the cluster CA certificate PEM.
pub fn persist_cluster_ca_cert(cert_pem: &str) -> Result<(), AppError> {
    store_key("cluster-ca-cert", cert_pem)
}

/// Load the cluster CA certificate PEM, if it exists.
pub fn load_cluster_ca_cert() -> Result<Option<String>, AppError> {
    retrieve_key("cluster-ca-cert")
}

/// Persist the cluster CA private key PEM.
pub fn persist_cluster_ca_key(key_pem: &str) -> Result<(), AppError> {
    store_key("cluster-ca-key", key_pem)
}

/// Load the cluster CA private key PEM, if it exists.
pub fn load_cluster_ca_key() -> Result<Option<String>, AppError> {
    retrieve_key("cluster-ca-key")
}

/// Persist a worker TLS certificate PEM.
pub fn persist_worker_cert(node_id: &str, cert_pem: &str) -> Result<(), AppError> {
    let name = format!("cluster-worker-{}-cert", sanitize_id(node_id));
    store_key(&name, cert_pem)
}

/// Load a worker TLS certificate PEM, if it exists.
pub fn load_worker_cert(node_id: &str) -> Result<Option<String>, AppError> {
    let name = format!("cluster-worker-{}-cert", sanitize_id(node_id));
    retrieve_key(&name)
}

/// Persist a worker TLS private key PEM.
pub fn persist_worker_key(node_id: &str, key_pem: &str) -> Result<(), AppError> {
    let name = format!("cluster-worker-{}-key", sanitize_id(node_id));
    store_key(&name, key_pem)
}

/// Load a worker TLS private key PEM, if it exists.
pub fn load_worker_key(node_id: &str) -> Result<Option<String>, AppError> {
    let name = format!("cluster-worker-{}-key", sanitize_id(node_id));
    retrieve_key(&name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Once;

    static FORCE_FS: Once = Once::new();

    fn ensure_force_fs() {
        FORCE_FS.call_once(|| {
            env::set_var(FORCE_FS_KEYSTORE_VAR, "1");
        });
    }

    #[test]
    fn store_retrieve_delete_roundtrip() {
        ensure_force_fs();
        let name = "test-roundtrip-key";
        let value = "super-secret-token-12345";

        // Clean up any prior state.
        let _ = delete_key(name);

        assert_eq!(retrieve_key(name).unwrap(), None);

        store_key(name, value).unwrap();
        assert_eq!(retrieve_key(name).unwrap(), Some(value.to_string()));

        // List should include the new key.
        let keys = list_keys().unwrap();
        assert!(keys.contains(&name.to_string()));

        delete_key(name).unwrap();
        assert_eq!(retrieve_key(name).unwrap(), None);
    }

    #[test]
    fn invalid_key_names_are_rejected() {
        ensure_force_fs();
        assert!(store_key("", "value").is_err());
        assert!(store_key("foo/bar", "value").is_err());
        assert!(store_key("foo\\bar", "value").is_err());
    }

    #[test]
    fn rpc_token_helpers_roundtrip() {
        ensure_force_fs();
        let node_id = "worker-node-01";
        let token = "rpc-token-for-worker-01";

        let _ = delete_key(&format!("rpc-worker-{}", node_id));

        assert_eq!(load_rpc_token(node_id).unwrap(), None);
        persist_rpc_token(node_id, token).unwrap();
        assert_eq!(load_rpc_token(node_id).unwrap(), Some(token.to_string()));

        delete_key(&format!("rpc-worker-{}", node_id)).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn key_file_has_restrictive_permissions() {
        ensure_force_fs();
        use std::os::unix::fs::PermissionsExt;

        let name = "test-perms-key";
        let _ = delete_key(name);
        store_key(name, "value").unwrap();

        let path = key_path(name).unwrap();
        let perms = fs::metadata(&path).unwrap().permissions();
        assert_eq!(perms.mode() & 0o777, 0o600);

        let dir = secure_config_dir().unwrap();
        let dir_perms = fs::metadata(&dir).unwrap().permissions();
        assert_eq!(dir_perms.mode() & 0o777, 0o700);

        delete_key(name).unwrap();
    }

    #[test]
    fn fs_fallback_used_when_keyring_var_is_set() {
        ensure_force_fs();
        let name = "test-force-fs-key";
        let value = "fs-only-secret";

        let _ = delete_key(name);
        store_key(name, value).unwrap();

        // With the env var set, the value must live on the filesystem so
        // list_keys can see it.
        assert!(list_keys().unwrap().contains(&name.to_string()));
        assert_eq!(retrieve_key(name).unwrap(), Some(value.to_string()));

        delete_key(name).unwrap();
        assert_eq!(retrieve_key(name).unwrap(), None);
    }

    #[test]
    fn filesystem_token_can_be_read_via_load_rpc_token() {
        ensure_force_fs();
        let node_id = "migrated-worker-node";
        let token = "legacy-filesystem-token";
        let name = format!("rpc-worker-{}", node_id);

        let _ = delete_key(&name);
        // Seed the filesystem directly to simulate a pre-migration token.
        store_key_fs(&name, token).unwrap();

        assert_eq!(load_rpc_token(node_id).unwrap(), Some(token.to_string()));

        // Because the tests force filesystem storage, the file remains; in a
        // real keychain environment the migration above would delete it.
        delete_key(&name).unwrap();
    }
}
