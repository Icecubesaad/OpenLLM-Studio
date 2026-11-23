//! Encrypted-at-rest secret storage for MCP environment values and app keys.
//!
//! Values use AES-256-GCM under a machine-local key kept at
//! `~/.openllm/.vault_key`. The encrypted token has the form
//! `__OPENLLM_ENC__:<hex(nonce||ciphertext)>`.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

const KEY_FILE: &str = ".vault_key";
pub const ENCRYPTED_PREFIX: &str = "__OPENLLM_ENC__:";
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const STORE_FILE: &str = "app-secrets.json";
/// Sidecar holding `name -> unix timestamp` for `updated_at` metadata. Kept
/// separate so the encrypted store's on-disk format stays backwards compatible.
const META_FILE: &str = "app-secrets-meta.json";

/// Renderer-safe description of an application secret. Plaintext never leaves
/// the Rust process through this type — only a short masked preview is exposed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretSummary {
    pub name: String,
    pub set: bool,
    pub masked: Option<String>,
    pub updated_at: Option<i64>,
}

const APPLICATION_SECRET_NAMES: &[&str] = &[
    "openrouter",
    "claude",
    "openai",
    "huggingface",
    "brave",
    "tavily",
    "tinyfish",
    "firecrawl",
];

fn vault_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn with_vault_lock<T>(operation: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = vault_lock()
        .lock()
        .map_err(|_| "Secret vault lock is poisoned".to_string())?;
    operation()
}

fn is_not_found(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::NotFound
}

fn vault_key_path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".openllm").join(KEY_FILE)
}

fn vault_directory_path() -> PathBuf {
    vault_key_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .to_path_buf()
}

fn secrets_store_path() -> PathBuf {
    vault_directory_path().join(STORE_FILE)
}

fn secret_metadata_path() -> PathBuf {
    vault_directory_path().join(META_FILE)
}

fn make_directory_private(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("Failed to protect secret vault directory: {error}"))?;
        let mode = fs::symlink_metadata(path)
            .map_err(|error| format!("Failed to inspect secret vault directory: {error}"))?
            .permissions()
            .mode()
            & 0o777;
        if mode != 0o700 {
            return Err(format!(
                "Secret vault directory must have mode 0700, found {:o}",
                mode
            ));
        }
    }
    Ok(())
}

fn make_file_private(path: &Path, label: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| format!("Failed to protect {label}: {error}"))?;
        let mode = fs::symlink_metadata(path)
            .map_err(|error| format!("Failed to inspect {label}: {error}"))?
            .permissions()
            .mode()
            & 0o777;
        if mode != 0o600 {
            return Err(format!("{label} must have mode 0600, found {:o}", mode));
        }
    }
    Ok(())
}

/// Check the vault directory without following a pre-existing symlink.
fn vault_directory(create: bool) -> Result<bool, String> {
    let path = vault_directory_path();
    match fs::symlink_metadata(&path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                return Err(format!(
                    "Secret vault directory must not be a symlink: {}",
                    path.display()
                ));
            }
            if !metadata.is_dir() {
                return Err(format!(
                    "Secret vault path is not a directory: {}",
                    path.display()
                ));
            }
        }
        Err(error) if is_not_found(&error) && create => {
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(create_error) if create_error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(create_error) => {
                    return Err(format!(
                        "Failed to create secret vault directory: {create_error}"
                    ))
                }
            }
            let metadata = fs::symlink_metadata(&path).map_err(|inspect_error| {
                format!("Failed to inspect secret vault directory: {inspect_error}")
            })?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err("Secret vault path was replaced by a non-directory".to_string());
            }
        }
        Err(error) if is_not_found(&error) => return Ok(false),
        Err(error) => return Err(format!("Failed to inspect secret vault directory: {error}")),
    }
    make_directory_private(&path)?;
    Ok(true)
}

/// Check a vault file without following symlinks and enforce mode 0600.
fn private_file_exists(path: &Path, label: &str) -> Result<bool, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if is_not_found(&error) => return Ok(false),
        Err(error) => return Err(format!("Failed to inspect {label}: {error}")),
    };
    if metadata.file_type().is_symlink() {
        return Err(format!("{label} must not be a symlink: {}", path.display()));
    }
    if !metadata.is_file() {
        return Err(format!("{label} is not a regular file: {}", path.display()));
    }
    make_file_private(path, label)?;
    Ok(true)
}

fn open_new_private_file(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    options.open(path)
}

/// Create a same-directory temporary file with a non-repeating name.
fn create_unique_temp_file(parent: &Path, basename: &str) -> Result<(PathBuf, File), String> {
    for _ in 0..64 {
        let suffix = format!(
            "{}.{}.{}",
            std::process::id(),
            rand::random::<u64>(),
            rand::random::<u64>()
        );
        let path = parent.join(format!(".{basename}.tmp-{suffix}"));
        match open_new_private_file(&path) {
            Ok(file) => return Ok((path, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Failed to create secret vault temporary file: {error}"
                ))
            }
        }
    }
    Err("Unable to create a unique secret vault temporary file".to_string())
}

fn load_existing_key_unlocked() -> Result<Vec<u8>, String> {
    if !vault_directory(false)? {
        return Err("Encrypted secret value exists but the vault key is missing".to_string());
    }
    let path = vault_key_path();
    if !private_file_exists(&path, "vault key")? {
        return Err("Encrypted secret value exists but the vault key is missing".to_string());
    }
    let bytes = fs::read(&path).map_err(|error| format!("Failed to read vault key: {error}"))?;
    if bytes.len() != 32 {
        return Err(format!(
            "Vault key is corrupt: expected 32 bytes, found {}",
            bytes.len()
        ));
    }
    Ok(bytes)
}

fn load_key_unlocked() -> Result<Vec<u8>, String> {
    vault_directory(true)?;
    let path = vault_key_path();
    if private_file_exists(&path, "vault key")? {
        let bytes =
            fs::read(&path).map_err(|error| format!("Failed to read vault key: {error}"))?;
        if bytes.len() != 32 {
            return Err(format!(
                "Vault key is corrupt: expected 32 bytes, found {}",
                bytes.len()
            ));
        }
        return Ok(bytes);
    }

    let mut key = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut key);
    match open_new_private_file(&path) {
        Ok(mut file) => {
            file.write_all(&key)
                .map_err(|error| format!("Failed to write vault key: {error}"))?;
            file.sync_all()
                .map_err(|error| format!("Failed to flush vault key: {error}"))?;
            make_file_private(&path, "vault key")?;
            Ok(key.to_vec())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            // Another process won the create_new race. Never replace its key.
            load_existing_key_unlocked()
        }
        Err(error) => Err(format!("Failed to create vault key: {error}")),
    }
}

fn load_store_unlocked() -> Result<BTreeMap<String, String>, String> {
    if !vault_directory(false)? {
        return Ok(BTreeMap::new());
    }
    let path = secrets_store_path();
    if !private_file_exists(&path, "encrypted application secret store")? {
        return Ok(BTreeMap::new());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|error| format!("Failed to read encrypted secret store: {error}"))?;
    let store: BTreeMap<String, String> = serde_json::from_str(&raw)
        .map_err(|error| format!("Invalid encrypted secret store: {error}"))?;
    validate_store_unlocked(&store)?;
    Ok(store)
}

fn validate_store_unlocked(store: &BTreeMap<String, String>) -> Result<(), String> {
    if store.is_empty() {
        return Ok(());
    }
    for name in store.keys() {
        validate_app_secret_name(name)?;
    }
    let key = load_existing_key_unlocked()?;
    for (name, value) in store {
        decrypt_with(value, &key)
            .map_err(|error| format!("Invalid application secret '{name}': {error}"))?;
    }
    Ok(())
}

fn save_store_unlocked(store: &BTreeMap<String, String>) -> Result<(), String> {
    vault_directory(true)?;
    let path = secrets_store_path();
    private_file_exists(&path, "encrypted application secret store")?;
    validate_store_unlocked(store)?;
    let encoded = serde_json::to_vec_pretty(store)
        .map_err(|error| format!("Failed to encode encrypted secret store: {error}"))?;
    let parent = vault_directory_path();
    let (temporary_path, mut temporary) = create_unique_temp_file(
        &parent,
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(STORE_FILE),
    )?;
    let result = (|| {
        temporary
            .write_all(&encoded)
            .map_err(|error| format!("Failed to write encrypted secret store: {error}"))?;
        temporary
            .sync_all()
            .map_err(|error| format!("Failed to flush encrypted secret store: {error}"))?;
        make_file_private(&temporary_path, "encrypted secret store temporary file")?;
        // Re-check immediately before the atomic replacement.
        private_file_exists(&path, "encrypted application secret store")?;
        fs::rename(&temporary_path, &path)
            .map_err(|error| format!("Failed to activate encrypted secret store: {error}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary_path);
    }
    result
}

/// Load secret timestamps. Missing or unreadable metadata simply yields no
/// timestamps; the encrypted values remain authoritative for whether a key is set.
fn load_secret_metadata_unlocked() -> BTreeMap<String, i64> {
    let Ok(raw) = fs::read_to_string(secret_metadata_path()) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_secret_metadata_unlocked(metadata: &BTreeMap<String, i64>) -> Result<(), String> {
    vault_directory(true)?;
    let path = secret_metadata_path();
    let encoded = serde_json::to_vec_pretty(metadata)
        .map_err(|error| format!("Failed to encode secret metadata: {error}"))?;
    let parent = vault_directory_path();
    let (temporary_path, mut temporary) = create_unique_temp_file(&parent, META_FILE)?;
    let result = (|| {
        temporary
            .write_all(&encoded)
            .map_err(|error| format!("Failed to write secret metadata: {error}"))?;
        temporary
            .sync_all()
            .map_err(|error| format!("Failed to flush secret metadata: {error}"))?;
        make_file_private(&temporary_path, "secret metadata temporary file")?;
        fs::rename(&temporary_path, &path)
            .map_err(|error| format!("Failed to activate secret metadata: {error}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary_path);
    }
    result
}

/// Produce a short preview (e.g. `sk-…1234`) that cannot reveal a whole key.
fn mask_secret(plain: &str) -> String {
    let chars: Vec<char> = plain.chars().collect();
    // Short secrets would be mostly revealed by a prefix + suffix preview.
    if chars.len() <= 8 {
        return "…".to_string();
    }
    let prefix: String = if plain.starts_with("sk-") {
        "sk-".to_string()
    } else {
        chars.iter().take(2).collect()
    };
    let suffix: String = chars.iter().skip(chars.len().saturating_sub(4)).collect();
    format!("{prefix}…{suffix}")
}

fn build_summaries(
    plaintext: &BTreeMap<String, String>,
    metadata: &BTreeMap<String, i64>,
) -> Vec<SecretSummary> {
    APPLICATION_SECRET_NAMES
        .iter()
        .map(|name| {
            let masked = plaintext.get(*name).map(|value| mask_secret(value));
            let set = masked.is_some();
            SecretSummary {
                name: (*name).to_string(),
                set,
                masked,
                updated_at: if set {
                    metadata.get(*name).copied()
                } else {
                    None
                },
            }
        })
        .collect()
}

/// Load (creating if missing) the machine-local 32-byte vault key.
pub fn load_key() -> Result<Vec<u8>, String> {
    with_vault_lock(load_key_unlocked)
}

/// Encrypt a plaintext secret into a token. With `key_override` for tests.
pub fn encrypt_with(plain: &str, key: &[u8]) -> Result<String, String> {
    let cipher =
        Aes256Gcm::new_from_slice(key).map_err(|error| format!("Invalid vault key: {error}"))?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, Payload::from(plain.as_bytes()))
        .map_err(|error| format!("Encryption failed: {error}"))?;
    let mut blob = nonce_bytes.to_vec();
    blob.extend_from_slice(&ciphertext);
    Ok(format!("{}{}", ENCRYPTED_PREFIX, hex::encode(blob)))
}

pub fn is_encrypted(value: &str) -> bool {
    value.starts_with(ENCRYPTED_PREFIX)
}

pub fn validate_app_secret_name(name: &str) -> Result<(), String> {
    if APPLICATION_SECRET_NAMES.contains(&name) {
        Ok(())
    } else {
        Err(format!("Unsupported application secret name: {name}"))
    }
}

/// Validate a portable environment variable name before it reaches a child.
pub fn validate_mcp_env_key(key: &str) -> Result<(), String> {
    let mut bytes = key.bytes();
    let Some(first) = bytes.next() else {
        return Err("MCP environment variable names cannot be empty".to_string());
    };
    if !(first == b'_' || first.is_ascii_alphabetic())
        || !bytes.all(|byte| byte == b'_' || byte.is_ascii_alphanumeric())
    {
        return Err(format!(
            "Invalid MCP environment variable name '{}': use only letters, digits, and underscores",
            key
        ));
    }
    if key.len() > 256 {
        return Err(format!(
            "MCP environment variable name '{}' exceeds 256 bytes",
            key
        ));
    }

    let upper = key.to_ascii_uppercase();
    if upper.starts_with("LD_")
        || upper.starts_with("DYLD_")
        || matches!(
            upper.as_str(),
            "NODE_OPTIONS"
                | "PYTHONPATH"
                | "PYTHONHOME"
                | "RUBYOPT"
                | "PERL5OPT"
                | "BASH_ENV"
                | "ENV"
        )
    {
        return Err(format!(
            "MCP environment variable '{}' is not allowed because it can alter process loading",
            key
        ));
    }
    Ok(())
}

fn validate_plaintext_value(value: &str) -> Result<(), String> {
    if value.contains('\0') {
        return Err("MCP environment values cannot contain NUL bytes".to_string());
    }
    Ok(())
}

/// Decrypt a token strictly. Legacy plaintext must use an explicit resolver.
pub fn decrypt_with(token: &str, key: &[u8]) -> Result<String, String> {
    let encoded = token.strip_prefix(ENCRYPTED_PREFIX).ok_or_else(|| {
        "Value is not an encrypted secret; migrate legacy plaintext MCP env values before decrypting"
            .to_string()
    })?;
    let blob = hex::decode(encoded).map_err(|error| format!("Bad encrypted token: {error}"))?;
    if blob.len() < NONCE_LEN + TAG_LEN {
        return Err("Truncated encrypted token".to_string());
    }
    let (nonce, ciphertext) = blob.split_at(NONCE_LEN);
    let cipher =
        Aes256Gcm::new_from_slice(key).map_err(|error| format!("Invalid vault key: {error}"))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce), Payload::from(ciphertext))
        .map_err(|_| "Decryption failed (wrong key or corrupted token)".to_string())?;
    String::from_utf8(plain).map_err(|error| format!("Decrypted value not UTF-8: {error}"))
}

pub fn encrypt(plain: &str) -> Result<String, String> {
    validate_plaintext_value(plain)?;
    with_vault_lock(|| encrypt_with(plain, &load_key_unlocked()?))
}

pub fn decrypt(token: &str) -> Result<String, String> {
    with_vault_lock(|| decrypt_with(token, &load_existing_key_unlocked()?))
}

fn validate_mcp_env_unlocked(env: &HashMap<String, String>) -> Result<(), String> {
    let encrypted_key = env
        .values()
        .any(|value| is_encrypted(value))
        .then(load_existing_key_unlocked)
        .transpose()?;

    for (key, value) in env {
        validate_mcp_env_key(key)?;
        if let Some(vault_key) = encrypted_key.as_deref() {
            if is_encrypted(value) {
                decrypt_with(value, vault_key).map_err(|error| {
                    format!(
                        "Invalid encrypted MCP environment value for '{}': {error}",
                        key
                    )
                })?;
                continue;
            }
        } else if is_encrypted(value) {
            return Err(format!(
                "Encrypted MCP environment value for '{}' cannot be validated without the vault key",
                key
            ));
        }
        validate_plaintext_value(value)?;
    }
    Ok(())
}

pub fn validate_mcp_env(env: &HashMap<String, String>) -> Result<(), String> {
    with_vault_lock(|| validate_mcp_env_unlocked(env))
}

/// Resolve one configured MCP env value at launch time. Legacy plaintext is
/// supported for local functionality, while every vault token is strict.
pub fn resolve_mcp_env_value(value: &str) -> Result<String, String> {
    with_vault_lock(|| {
        if is_encrypted(value) {
            decrypt_with(value, &load_existing_key_unlocked()?)
        } else {
            validate_plaintext_value(value)?;
            Ok(value.to_string())
        }
    })
}

pub fn resolve_mcp_env_value_with_key(value: &str, key: &[u8]) -> Result<String, String> {
    if is_encrypted(value) {
        decrypt_with(value, key)
    } else {
        validate_plaintext_value(value)?;
        Ok(value.to_string())
    }
}

fn protect_mcp_env_values(
    env: &HashMap<String, String>,
    key: &[u8],
) -> Result<HashMap<String, String>, String> {
    let mut protected = HashMap::with_capacity(env.len());
    for (name, value) in env {
        let stored = if is_encrypted(value) {
            decrypt_with(value, key).map_err(|error| {
                format!(
                    "Refusing to save invalid encrypted MCP environment value for '{}': {error}",
                    name
                )
            })?;
            value.clone()
        } else {
            encrypt_with(value, key)?
        };
        protected.insert(name.clone(), stored);
    }
    Ok(protected)
}

fn protect_mcp_env_unlocked(
    env: &HashMap<String, String>,
) -> Result<HashMap<String, String>, String> {
    for (key, value) in env {
        validate_mcp_env_key(key)?;
        if !is_encrypted(value) {
            validate_plaintext_value(value)?;
        }
    }

    let has_encrypted_value = env.values().any(|value| is_encrypted(value));
    let has_plaintext_value = env.values().any(|value| !is_encrypted(value));
    let key = if has_encrypted_value {
        // Existing ciphertext proves that a key is expected. Do not create a
        // replacement key if it is missing; that would make all old values
        // permanently undecryptable.
        Some(load_existing_key_unlocked()?)
    } else if has_plaintext_value {
        Some(load_key_unlocked()?)
    } else {
        None
    };

    let Some(vault_key) = key.as_deref() else {
        return Ok(HashMap::new());
    };
    protect_mcp_env_values(env, vault_key)
}

/// Encrypt every legacy plaintext MCP env value before persistence.
pub fn protect_mcp_env(env: &HashMap<String, String>) -> Result<HashMap<String, String>, String> {
    with_vault_lock(|| protect_mcp_env_unlocked(env))
}

/// Whether team governance (owner, active members, or SSO enforcement) is
/// configured for the app database at `db_path`. If the governance database
/// cannot be inspected we fail closed and treat the install as governed.
fn governance_configured_for(db_path: &Path) -> bool {
    match crate::team_host::rbac::open_governance_db(db_path) {
        Ok(conn) => crate::team_host::rbac::governance_configured(&conn),
        Err(_) => true,
    }
}

/// Whether legacy plaintext secret reads are permitted for this app database.
pub fn plaintext_secret_access_allowed(db_path: &Path) -> bool {
    !governance_configured_for(db_path)
}

/// Backend helper backing the `get_app_secrets` Tauri command. Kept separate
/// from the command wrapper so it can be exercised without a Tauri runtime.
///
/// Under governance, plaintext secrets must never cross the IPC boundary:
/// callers use `get_app_secret_summaries` plus `resolve_app_secret` instead.
/// Ungoverned installs keep the legacy behaviour unchanged.
pub fn get_app_secrets_for_db(db_path: &Path) -> Result<BTreeMap<String, String>, String> {
    if governance_configured_for(db_path) {
        return Err(
            "plaintext secret access disabled under governance; use get_app_secret_summaries"
                .to_string(),
        );
    }
    get_app_secrets_legacy()
}

/// Legacy, ungoverned plaintext read. Decrypted values only live in process
/// memory; no `#[tauri::command]` attribute so it cannot be invoked directly.
fn get_app_secrets_legacy() -> Result<BTreeMap<String, String>, String> {
    with_vault_lock(|| {
        let encrypted = load_store_unlocked()?;
        if encrypted.is_empty() {
            return Ok(BTreeMap::new());
        }
        let key = load_existing_key_unlocked()?;
        encrypted
            .into_iter()
            .map(|(name, value)| decrypt_with(&value, &key).map(|plain| (name, plain)))
            .collect()
    })
}

/// Return app secrets decrypted only in process memory (legacy BYOK renderer
/// support). Disabled under governance; the injected `db_path` State is not a
/// JS argument, so the frontend invocation is unchanged.
#[tauri::command]
pub fn get_app_secrets(
    db_path: tauri::State<'_, PathBuf>,
) -> Result<BTreeMap<String, String>, String> {
    get_app_secrets_for_db(db_path.as_path())
}

/// Renderer-safe metadata only: name, whether set, a masked preview and an
/// optional update timestamp. No plaintext key is ever serialized.
#[tauri::command]
pub fn get_app_secret_summaries() -> Result<Vec<SecretSummary>, String> {
    with_vault_lock(|| {
        let encrypted = load_store_unlocked()?;
        let metadata = load_secret_metadata_unlocked();
        if encrypted.is_empty() {
            return Ok(build_summaries(&BTreeMap::new(), &metadata));
        }
        let key = load_existing_key_unlocked()?;
        let mut plaintext = BTreeMap::new();
        for (name, value) in encrypted {
            plaintext.insert(name, decrypt_with(&value, &key)?);
        }
        Ok(build_summaries(&plaintext, &metadata))
    })
}

/// Backend-only plaintext resolver for Rust call sites (e.g. provider clients).
/// Deliberately NOT a `#[tauri::command]`.
pub fn resolve_app_secret(name: &str) -> Result<String, AppError> {
    validate_app_secret_name(name).map_err(AppError::RuntimeError)?;
    with_vault_lock(|| {
        let store = load_store_unlocked()?;
        let token = store.get(name).ok_or_else(|| {
            format!("Application secret '{name}' is not configured")
        })?;
        let key = load_existing_key_unlocked()?;
        decrypt_with(token, &key)
    })
    .map_err(AppError::RuntimeError)
}

/// Gate secret-vault mutations with `policy:write` once governance is
/// configured. The actor is the licence-derived authoritative claim, never a
/// renderer argument; on standalone installs `require_actor_permission` logs a
/// WARN and preserves the local-operator behaviour. This check lives only in
/// the command wrappers — the backend plaintext reader (`resolve_app_secret`)
/// and the encryption helpers stay usable by trusted Rust call sites.
pub fn require_secret_vault_admin(db_path: &Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)
        .map_err(|e| e.to_string())?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_app_secret(
    db_path: tauri::State<'_, PathBuf>,
    name: String,
    value: String,
) -> Result<(), String> {
    require_secret_vault_admin(db_path.as_path())?;
    validate_app_secret_name(&name)?;
    validate_plaintext_value(&value)?;
    with_vault_lock(|| {
        let mut store = load_store_unlocked()?;
        let mut metadata = load_secret_metadata_unlocked();
        if value.is_empty() {
            store.remove(&name);
            metadata.remove(&name);
        } else {
            let key = load_key_unlocked()?;
            store.insert(name.clone(), encrypt_with(&value, &key)?);
            metadata.insert(name.clone(), chrono::Utc::now().timestamp());
        }
        save_store_unlocked(&store)?;
        save_secret_metadata_unlocked(&metadata)
    })
}

#[tauri::command]
pub fn delete_app_secret(
    db_path: tauri::State<'_, PathBuf>,
    name: String,
) -> Result<(), String> {
    require_secret_vault_admin(db_path.as_path())?;
    validate_app_secret_name(&name)?;
    with_vault_lock(|| {
        let mut store = load_store_unlocked()?;
        let mut metadata = load_secret_metadata_unlocked();
        store.remove(&name);
        metadata.remove(&name);
        save_store_unlocked(&store)?;
        save_secret_metadata_unlocked(&metadata)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_with_key() {
        let key = vec![7u8; 32];
        let token = encrypt_with("sk-12345secret", &key).unwrap();
        assert!(token.starts_with(ENCRYPTED_PREFIX));
        let back = decrypt_with(&token, &key).unwrap();
        assert_eq!(back, "sk-12345secret");
    }

    #[test]
    fn strict_decrypt_rejects_plaintext() {
        let key = vec![9u8; 32];
        assert!(decrypt_with("already-plain", &key).is_err());
    }

    #[test]
    fn legacy_plaintext_resolves_only_through_migration_path() {
        assert_eq!(
            resolve_mcp_env_value_with_key("already-plain", &[9u8; 32]).unwrap(),
            "already-plain"
        );
    }

    #[test]
    fn malformed_ciphertext_fails_closed() {
        let key = vec![9u8; 32];
        assert!(decrypt_with(&format!("{}not-hex", ENCRYPTED_PREFIX), &key).is_err());
    }

    #[test]
    fn app_secret_names_are_strictly_allowlisted() {
        for name in [
            "openrouter",
            "claude",
            "openai",
            "huggingface",
            "brave",
            "tavily",
            "tinyfish",
            "firecrawl",
        ] {
            assert!(validate_app_secret_name(name).is_ok(), "{name}");
        }
        assert!(validate_app_secret_name("BRAVE").is_err());
        assert!(validate_app_secret_name("unknown").is_err());
    }

    #[test]
    fn all_encrypted_values_use_existing_key_only() {
        let key = vec![4u8; 32];
        let token = encrypt_with("secret", &key).unwrap();
        let env = HashMap::from([(String::from("TOKEN"), token.clone())]);
        let protected = protect_mcp_env_values(&env, &key).unwrap();
        assert_eq!(protected["TOKEN"], token);
    }

    #[test]
    fn wrong_key_fails() {
        let token = encrypt_with("secret", &vec![1u8; 32]).unwrap();
        assert!(decrypt_with(&token, &vec![2u8; 32]).is_err());
    }

    #[test]
    fn summary_never_contains_a_full_key() {
        let full_key = "sk-abcdefghijklmnopqrstuvwxyz1234";
        let plaintext = BTreeMap::from([("openai".to_string(), full_key.to_string())]);
        let metadata = BTreeMap::from([("openai".to_string(), 1_700_000_000i64)]);

        let summaries = build_summaries(&plaintext, &metadata);
        let serialized = serde_json::to_string(&summaries).unwrap();
        assert!(!serialized.contains(full_key));
        assert!(!serialized.contains("abcdefghijklmnopqrstuvwxyz"));

        let openai = summaries.iter().find(|s| s.name == "openai").unwrap();
        assert!(openai.set);
        assert_eq!(openai.masked.as_deref(), Some("sk-…1234"));
        assert_eq!(openai.updated_at, Some(1_700_000_000));

        let unset = summaries.iter().find(|s| s.name == "brave").unwrap();
        assert!(!unset.set);
        assert!(unset.masked.is_none());
        assert!(unset.updated_at.is_none());
    }

    #[test]
    fn short_keys_are_fully_masked() {
        assert_eq!(mask_secret("abc"), "…");
        assert_eq!(mask_secret("sk-12"), "…");
        assert_eq!(mask_secret("abcd1234"), "…");
        assert_eq!(mask_secret("abcd123456"), "ab…3456");
    }
}

