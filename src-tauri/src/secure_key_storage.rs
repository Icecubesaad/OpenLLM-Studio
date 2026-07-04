//! Secure, dependency-free storage for sensitive tokens such as RPC worker
//! auth secrets.
//!
//! This module stores keys in the OS user config directory with the most
//! restrictive filesystem permissions available without pulling in platform-
//! specific keychain crates:
//!
//! - Linux/macOS: files are created with mode `0o600` and the parent directory
//!   with mode `0o700`.
//! - Windows: relies on the user's `%LOCALAPPDATA%` profile ACLs; the parent
//!   directory is created with normal permissions because Rust's stdlib does
//!   not expose Unix-style mode bits on Windows.
//!
//! Production deployments that require a true OS keychain should migrate this
//! to the `keyring` crate once dependency download is possible again.

use crate::error::AppError;
use std::fs;
use std::path::PathBuf;

/// Directory inside the user config folder where keys are persisted.
const KEY_DIR: &str = "openllm-studio/keys";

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

/// Persist a sensitive value to secure storage.
pub fn store_key(name: &str, value: &str) -> Result<(), AppError> {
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

/// Retrieve a sensitive value from secure storage, if it exists.
pub fn retrieve_key(name: &str) -> Result<Option<String>, AppError> {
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

/// Delete a key from secure storage. Returns `Ok(())` if the key was not
/// present.
pub fn delete_key(name: &str) -> Result<(), AppError> {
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

/// List all key names currently in secure storage.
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
pub fn load_rpc_token(node_id: &str) -> Result<Option<String>, AppError> {
    let name = format!("rpc-worker-{}", sanitize_id(node_id));
    retrieve_key(&name)
}

fn sanitize_id(id: &str) -> String {
    id.replace('/', "_")
        .replace('\\', "_")
        .replace('\0', "_")
        .replace(' ', "_")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_retrieve_delete_roundtrip() {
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
        assert!(store_key("", "value").is_err());
        assert!(store_key("foo/bar", "value").is_err());
        assert!(store_key("foo\\bar", "value").is_err());
    }

    #[test]
    fn rpc_token_helpers_roundtrip() {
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
}
