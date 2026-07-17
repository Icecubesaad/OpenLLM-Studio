//! M3.1: encrypted-at-rest secret store for MCP server `env` values.
//!
//! Secrets are never written to disk in plaintext. A value is encrypted with
//! AES-256-GCM under a machine-local key kept at `~/.openllm/.vault_key`
//! (32 random bytes, chmod 0600). The encrypted token has the form
//! `__OPENLLM_ENC__:<hex(nonce||ciphertext)>`. `decrypt` is a passthrough for
//! any string without that prefix, so legacy plaintext env values keep working.
//!
//! NOTE: this is encrypted-at-rest, not an OS keychain. The key lives on local
//! disk, so it protects against casual inspection / accidental commit of
//! `mcp.json`, not against a local attacker with file access. That matches the
//! plan's "document as policy-only" stance for secrets.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use std::fs;
use std::path::PathBuf;

const KEY_FILE: &str = ".vault_key";
const PREFIX: &str = "__OPENLLM_ENC__:";
const NONCE_LEN: usize = 12;

fn vault_key_path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".openllm").join(KEY_FILE)
}

/// Load (creating if missing) the machine-local 32-byte vault key.
pub fn load_key() -> Result<Vec<u8>, String> {
    let path = vault_key_path();
    if let Ok(bytes) = fs::read(&path) {
        if bytes.len() == 32 {
            return Ok(bytes);
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create .openllm dir: {}", e))?;
    }
    let mut key = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut key);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&path, &key).map_err(|e| format!("Failed to write vault key: {}", e))?;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        fs::write(&path, &key).map_err(|e| format!("Failed to write vault key: {}", e))?;
    }
    Ok(key.to_vec())
}

/// Encrypt a plaintext secret into a token. With `key_override` for tests.
pub fn encrypt_with(plain: &str, key: &[u8]) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| format!("Invalid vault key: {}", e))?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, Payload::from(plain.as_bytes()))
        .map_err(|e| format!("Encryption failed: {}", e))?;
    let mut blob = nonce_bytes.to_vec();
    blob.extend_from_slice(&ciphertext);
    Ok(format!("{}{}", PREFIX, hex::encode(&blob)))
}

/// Decrypt a token back to plaintext. Non-tokens pass through unchanged.
pub fn decrypt_with(token: &str, key: &[u8]) -> Result<String, String> {
    if !token.starts_with(PREFIX) {
        return Ok(token.to_string());
    }
    let blob = hex::decode(token.trim_start_matches(PREFIX))
        .map_err(|e| format!("Bad encrypted token: {}", e))?;
    if blob.len() < NONCE_LEN {
        return Err("Truncated encrypted token".to_string());
    }
    let (nonce, ciphertext) = blob.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| format!("Invalid vault key: {}", e))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce), Payload::from(ciphertext))
        .map_err(|_| "Decryption failed (wrong key or corrupted token)".to_string())?;
    String::from_utf8(plain).map_err(|e| format!("Decrypted value not UTF-8: {}", e))
}

pub fn encrypt(plain: &str) -> Result<String, String> {
    encrypt_with(plain, &load_key()?)
}

pub fn decrypt(token: &str) -> Result<String, String> {
    decrypt_with(token, &load_key()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_with_key() {
        let key = vec![7u8; 32];
        let token = encrypt_with("sk-12345secret", &key).unwrap();
        assert!(token.starts_with(PREFIX));
        let back = decrypt_with(&token, &key).unwrap();
        assert_eq!(back, "sk-12345secret");
    }

    #[test]
    fn passthrough_plaintext() {
        let key = vec![9u8; 32];
        // Plaintext (no prefix) must decrypt to itself.
        assert_eq!(decrypt_with("already-plain", &key).unwrap(), "already-plain");
    }

    #[test]
    fn wrong_key_fails() {
        let token = encrypt_with("secret", &vec![1u8; 32]).unwrap();
        assert!(decrypt_with(&token, &vec![2u8; 32]).is_err());
    }
}
