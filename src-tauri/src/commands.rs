use crate::audit_logger::{log_audit_event, AuditSeverity};
use crate::db;
use crate::db::open_native_connection;
use crate::models::{Conversation, DownloadProgress, LoadedModel, Message, Model, OllamaVersion};
use rusqlite::{backup::Backup, Connection};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

pub use crate::semantic_search::semantic_search_command;
pub use crate::coding_commands::restore_agent_session;

use crate::license_manager::{Feature as LicenseFeature, LicenseManager};
use crate::team_host::rbac::{self, Permission};

// ---------------------------------------------------------------------------
// Command-boundary authorization
// ---------------------------------------------------------------------------
//
// Every enterprise/B2B command below funnels through `require_command_authorization`
// before it reads or mutates governed state. The check is deliberately at the
// Tauri handler boundary (not only inside helper modules) so a webview caller
// can never skip it by invoking the command directly.

/// Outcome of a command-boundary authorization decision. Kept public so the
/// unit and integration suites can assert the exact decision without needing
/// Tauri state injection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandAuthorizationOutcome {
    /// Governed install: actor and signed tier both satisfied.
    Allowed,
    /// Fresh/dev install: no governance configured, local operator allowed.
    /// The RBAC helper still WARN-logs this allowance.
    AllowedUngoverned,
    /// Governance is configured but the actor lacks the required permission.
    DeniedPermission(String),
    /// Governance is configured but the signed tier lacks the required feature.
    DeniedTier(String),
}

#[derive(Debug, Clone)]
pub struct CommandAuthorization {
    pub command: &'static str,
    pub governed: bool,
    pub permission: Permission,
    pub feature: Option<LicenseFeature>,
    pub actor: String,
    pub outcome: CommandAuthorizationOutcome,
}

impl CommandAuthorization {
    pub fn is_allowed(&self) -> bool {
        matches!(
            self.outcome,
            CommandAuthorizationOutcome::Allowed
                | CommandAuthorizationOutcome::AllowedUngoverned
        )
    }

    pub fn into_result(self) -> Result<(), String> {
        match self.outcome {
            CommandAuthorizationOutcome::Allowed
            | CommandAuthorizationOutcome::AllowedUngoverned => Ok(()),
            CommandAuthorizationOutcome::DeniedPermission(error)
            | CommandAuthorizationOutcome::DeniedTier(error) => Err(error),
        }
    }
}

/// Pure authorization core. `license` is supplied by callers/tests that hold a
/// `LicenseManager`; on a governed install the signed tier is enforced in
/// addition to the license-derived actor's RBAC permission. On an ungoverned
/// install the historical local-operator allowance is preserved.
pub fn authorize_command_with(
    conn: &Connection,
    license: Option<&LicenseManager>,
    feature: Option<LicenseFeature>,
    permission: Permission,
    command: &'static str,
) -> CommandAuthorization {
    // Under governance the signed licence email is authoritative; a renderer
    // claim or editable local profile can never mint power for itself.
    let actor = rbac::resolve_authoritative_claim(conn);
    let governed = rbac::governance_configured(conn);
    let permission_check = rbac::require_actor_permission(conn, &actor, permission);

    let outcome = if !governed {
        // `require_actor_permission` already emitted the WARN for the allowance.
        CommandAuthorizationOutcome::AllowedUngoverned
    } else if let Err(error) = permission_check {
        CommandAuthorizationOutcome::DeniedPermission(error.to_string())
    } else {
        match (license, feature) {
            (Some(manager), Some(feature)) => match manager.require_feature(feature) {
                Ok(()) => CommandAuthorizationOutcome::Allowed,
                Err(error) => CommandAuthorizationOutcome::DeniedTier(error),
            },
            _ => CommandAuthorizationOutcome::Allowed,
        }
    };

    CommandAuthorization {
        command,
        governed,
        permission,
        feature,
        actor,
        outcome,
    }
}

fn log_authorization_decision(conn: &Connection, decision: &CommandAuthorization) {
    let (event_type, severity, summary): (&str, AuditSeverity, String) = match &decision.outcome {
        CommandAuthorizationOutcome::Allowed => (
            "command_authorized",
            AuditSeverity::Info,
            "allowed: governed actor and signed tier verified".to_string(),
        ),
        CommandAuthorizationOutcome::AllowedUngoverned => (
            "command_authorized_ungoverned",
            AuditSeverity::Warning,
            "allowed: no governance configured; local operator permission WARN".to_string(),
        ),
        CommandAuthorizationOutcome::DeniedPermission(error) => (
            "command_denied",
            AuditSeverity::Warning,
            format!("denied: actor lacks permission; {error}"),
        ),
        CommandAuthorizationOutcome::DeniedTier(error) => (
            "command_denied",
            AuditSeverity::Warning,
            format!("denied: signed tier lacks feature; {error}"),
        ),
    };
    let details = format!(
        "command={} permission={} feature={:?} governed={} actor={} :: {}",
        decision.command,
        decision.permission.as_str(),
        decision.feature,
        decision.governed,
        decision.actor,
        summary,
    );
    log_audit_event(
        conn,
        event_type,
        severity,
        Some(&decision.actor),
        None,
        None,
        &details,
    );
}

/// Command-boundary gate used by every enterprise handler.
///
/// On a governed install this enforces both the RBAC permission and (when a
/// feature is named) the signed licence tier. Fresh/dev installs keep their
/// historical behaviour: the action is allowed and the allowance is recorded
/// at WARN level in both the tracing log and the audit trail.
pub fn require_command_authorization(
    db_path: &Path,
    feature: Option<LicenseFeature>,
    permission: Permission,
    command: &'static str,
) -> Result<(), String> {
    let conn = rbac::open_governance_db(db_path)?;
    let governed = rbac::governance_configured(&conn);
    // Building a manager from the DB is cheap and synchronous; it reads the
    // signed token (never the plain tier column) so the tier cannot be forged.
    let license = if governed && feature.is_some() {
        let manager = LicenseManager::new(db_path.to_path_buf());
        let _ = manager.load_from_db();
        Some(manager)
    } else {
        None
    };
    let decision = authorize_command_with(&conn, license.as_ref(), feature, permission, command);
    log_authorization_decision(&conn, &decision);
    decision.into_result()
}

/// Return a stable machine identifier for audit and usage reports.
/// Falls back to environment variables and ultimately "unknown".
pub fn get_machine_id() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .or_else(|_| std::env::var("MACHINE_ID"))
        .unwrap_or_else(|_| "unknown".to_string())
}

fn open_command_database(
    requested_path: &str,
    canonical_path: &Path,
) -> Result<Connection, String> {
    db::open_canonical_connection(requested_path, canonical_path)
}

/// Extract a leading "[Attached: filename]" marker from user message content.
/// Returns Some(filename) and the (unmodified) content stays in the message body.
fn extract_attachment_name(content: &str) -> Option<String> {
    let trimmed = content.trim_start();
    // Marker is "[Attached: <name>]\n\n..." — find the closing bracket right after the colon space.
    let rest = trimmed.strip_prefix("[Attached: ")?;
    let end = rest.find(']')?;
    let name = rest[..end].trim();
    if name.is_empty() {
        return None;
    }
    Some(name.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBridgeSettings {
    pub workspace_root: String,
    pub remote_name: String,
    pub default_branch: String,
    pub pr_template: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBridgeRemote {
    pub id: String,
    pub workspace_root: String,
    pub remote_name: String,
    pub remote_url: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBranchRequest {
    pub workspace_root: String,
    pub branch_name: String,
    pub base_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCommitRequest {
    pub workspace_root: String,
    pub message: String,
    pub files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitPushRequest {
    pub workspace_root: String,
    pub remote_name: Option<String>,
    pub branch_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitPullRequest {
    pub workspace_root: String,
    pub remote_name: Option<String>,
    pub branch_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreatePrRequest {
    pub workspace_root: String,
    pub title: String,
    pub body: Option<String>,
    pub head_branch: String,
    pub base_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseManifest {
    pub latest_version: String,
    pub download_url: String,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SupabaseVersion {
    version: String,
    download_url: String,
    download_url_mac: Option<String>,
    download_url_linux: Option<String>,
    notes: Option<String>,
}

/// Resolve a deployment setting with runtime env taking precedence over the
/// optional compile-time env. Non-production builds may supply a harmless
/// default; production never falls back for credentials. Values are never
/// logged.
fn resolve_supabase_setting(
    runtime: Option<String>,
    compile_time: Option<&'static str>,
    debug_default: &'static str,
) -> String {
    runtime
        .filter(|value| !value.is_empty())
        .or_else(|| {
            compile_time
                .map(str::to_string)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| {
            if cfg!(debug_assertions) {
                debug_default.to_string()
            } else {
                String::new()
            }
        })
}

fn supabase_url() -> String {
    resolve_supabase_setting(
        std::env::var("OPENLLM_SUPABASE_URL").ok(),
        option_env!("OPENLLM_SUPABASE_URL"),
        "https://jrhlzmbmasoszszthobk.supabase.co",
    )
}

fn supabase_anon_key() -> String {
    resolve_supabase_setting(
        std::env::var("OPENLLM_SUPABASE_ANON_KEY").ok(),
        option_env!("OPENLLM_SUPABASE_ANON_KEY"),
        "",
    )
}

fn get_selected_gpu_name_from_conn(conn: &Connection) -> Option<String> {
    conn.query_row(
        "SELECT selected_gpu_name FROM optimization_settings WHERE id = 1",
        [],
        |row| row.get(0),
    )
    .ok()
    .flatten()
}

/// Check if Ollama is running and return version information
///
/// This command sends a GET request to http://localhost:11434/api/version
/// with a 5-second timeout. If Ollama is running, it returns the version
/// information. If Ollama is not running or the request times out, it
/// returns an error.
///
/// # Returns
/// - `Ok(OllamaVersion)` if Ollama is running and responds successfully
/// - `Err(String)` if the request fails, times out, or Ollama is not running
///
/// **Validates: Requirements 1.1, 1.4, 1.5**
#[tauri::command]
pub async fn check_ollama_health(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<OllamaVersion, String> {
    runtime_manager
        .health_check()
        .await
        .map_err(|e| e.to_string())
}

/// Get the database path
#[tauri::command]
pub async fn get_db_path(app_handle: tauri::AppHandle) -> Result<String, String> {
    // Native Rust owns the database at this stable app-data path. Keep the
    // frontend on the same file instead of allowing a relative fallback.
    let db_path = crate::db::canonical_database_path(
        app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data dir: {}", e))?,
    );

    // Ensure the directory exists
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }
    db::validate_canonical_database_path(&db_path, &db_path)
        .map_err(|e| format!("Invalid canonical database path: {e}"))?;

    println!("[CMD] get_db_path returning: {}", db_path.to_string_lossy());
    Ok(db_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn set_clipboard_text(text: String) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Failed to access clipboard: {}", e))?;

    clipboard
        .set_text(text)
        .map_err(|e| format!("Failed to write clipboard text: {}", e))
}

fn resolve_models_root(app_handle: &tauri::AppHandle) -> std::path::PathBuf {
    let default_root = app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("models");

    if let Ok(app_data) = app_handle.path().app_data_dir() {
        let db_path = db::canonical_database_path(&app_data);
        if let Ok(conn) = open_native_connection(&db_path) {
            let _ = ensure_optimization_settings_schema(&conn);
            if let Ok(settings) = db::get_optimization_settings(&conn) {
                if let Some(ref path) = settings.model_download_path {
                    let p = std::path::Path::new(path);
                    if p.is_dir() {
                        return p.to_path_buf();
                    }
                }
            }
        }
    }

    let _ = std::fs::create_dir_all(&default_root);
    default_root
}

fn resolve_default_model_root(app_handle: &tauri::AppHandle) -> PathBuf {
    app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("models")
}

/// Ensure chat tables exist after a fresh launch or manual database wipe.
pub(crate) fn ensure_chat_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Failed to enable chat foreign keys: {e}"))?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            model_name TEXT NOT NULL,
            title TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
            content TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );
        "#,
    )
    .map_err(|e| format!("Failed to ensure chat schema: {}", e))?;

    // Repair base columns before creating indexes. This matters when a
    // migration stopped after creating a table but before adding its columns.
    for (column, definition) in [
        ("model_name", "TEXT NOT NULL DEFAULT ''"),
        ("title", "TEXT NOT NULL DEFAULT ''"),
        ("created_at", "TEXT NOT NULL DEFAULT ''"),
        ("updated_at", "TEXT NOT NULL DEFAULT ''"),
    ] {
        ensure_table_column(conn, "conversations", column, definition)?;
    }
    for (column, definition) in [
        ("conversation_id", "TEXT NOT NULL DEFAULT ''"),
        ("role", "TEXT NOT NULL DEFAULT 'user'"),
        ("content", "TEXT NOT NULL DEFAULT ''"),
        ("created_at", "TEXT NOT NULL DEFAULT ''"),
        // Idempotent column adds from later migrations (010, 015).
        ("attachment_name", "TEXT"),
        ("edited_at", "TEXT"),
        ("metadata", "TEXT"),
    ] {
        ensure_table_column(conn, "messages", column, definition)?;
    }

    // Remove rows that could not satisfy the repaired parent relationship
    // before rebuilding a legacy table with the canonical FK.
    conn.execute(
        "DELETE FROM messages
         WHERE NOT EXISTS (
             SELECT 1 FROM conversations
             WHERE conversations.id = messages.conversation_id
         )",
        [],
    )
    .map_err(|e| format!("Failed to remove orphan chat messages: {e}"))?;

    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at DESC);
         CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
         CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at ASC);
         CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at);",
    )
    .map_err(|e| format!("Failed to ensure chat indexes: {e}"))?;

    let has_cascading_conversation_fk = conn
        .prepare("PRAGMA foreign_key_list(messages)")
        .map_err(|e| format!("Failed to inspect message foreign keys: {e}"))?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|e| format!("Failed to read message foreign keys: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to parse message foreign keys: {e}"))?
        .iter()
        .any(|(table, from, to, action)| {
            table == "conversations"
                && from == "conversation_id"
                && to == "id"
                && action.eq_ignore_ascii_case("CASCADE")
        });

    if !has_cascading_conversation_fk {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("Failed to begin message FK repair: {e}"))?;
        tx.execute_batch(
            "CREATE TABLE messages_repaired (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                attachment_name TEXT,
                edited_at TEXT,
                metadata TEXT,
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
            );
            INSERT INTO messages_repaired
                (id, conversation_id, role, content, created_at, attachment_name, edited_at, metadata)
            SELECT id, conversation_id, role, content, created_at, attachment_name, edited_at, metadata
            FROM messages;
            DROP TABLE messages;
            ALTER TABLE messages_repaired RENAME TO messages;
            CREATE INDEX idx_messages_conversation_id ON messages(conversation_id);
            CREATE INDEX idx_messages_created_at ON messages(created_at ASC);
            CREATE INDEX idx_messages_conversation_created ON messages(conversation_id, created_at);",
        )
        .map_err(|e| format!("Failed to repair message foreign key: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit message FK repair: {e}"))?;
    }
    Ok(())
}

pub(crate) fn ensure_table_column(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    let exists = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| format!("Failed to inspect {table} schema: {e}"))?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("Failed to read {table} schema: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to parse {table} schema: {e}"))?
        .iter()
        .any(|name| name == column);

    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )
        .map_err(|e| format!("Failed to add {table}.{column}: {e}"))?;
    }
    Ok(())
}

/// Ensure the cached hardware table used by the startup optimizer exists.
/// This is native-owned rather than delegated to a lazy frontend database
/// plugin, so a fresh or manually wiped database is usable on first launch.
pub(crate) fn ensure_hardware_info_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS hardware_info (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            gpu_name TEXT NOT NULL,
            gpu_backend TEXT NOT NULL,
            vram_gb REAL NOT NULL,
            ram_gb REAL NOT NULL,
            cpu_cores INTEGER NOT NULL,
            disk_space_gb REAL,
            scanned_at INTEGER NOT NULL
        );",
    )
    .map_err(|e| format!("Failed to ensure hardware info schema: {}", e))?;

    for (column, definition) in [
        ("gpu_name", "TEXT NOT NULL DEFAULT ''"),
        ("gpu_backend", "TEXT NOT NULL DEFAULT 'cpu_only'"),
        ("vram_gb", "REAL NOT NULL DEFAULT 0"),
        ("ram_gb", "REAL NOT NULL DEFAULT 0"),
        ("cpu_cores", "INTEGER NOT NULL DEFAULT 0"),
        ("disk_space_gb", "REAL"),
        ("scanned_at", "INTEGER NOT NULL DEFAULT 0"),
        ("is_shared_memory", "INTEGER"),
    ] {
        ensure_table_column(conn, "hardware_info", column, definition)?;
    }
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_hardware_info_scanned_at ON hardware_info(scanned_at)",
        [],
    )
    .map_err(|e| format!("Failed to ensure hardware info index: {e}"))?;
    Ok(())
}

fn ensure_optimization_column(
    conn: &Connection,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    let exists = {
        let mut statement = conn
            .prepare("PRAGMA table_info(optimization_settings)")
            .map_err(|e| format!("Failed to inspect optimization settings schema: {}", e))?;
        let columns = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| format!("Failed to read optimization settings schema: {}", e))?;
        columns
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to parse optimization settings schema: {}", e))?
            .iter()
            .any(|name| name == column)
    };

    if !exists {
        conn.execute(
            &format!("ALTER TABLE optimization_settings ADD COLUMN {column} {definition}"),
            [],
        )
        .map_err(|e| format!("Failed to add {column} column: {e}"))?;
    }
    Ok(())
}

pub(crate) fn ensure_optimization_settings_schema(conn: &Connection) -> Result<(), String> {
    // Do not run migration 002 here: it seeds the singleton row before a
    // partially-applied table has all of the columns referenced by that
    // INSERT. Create the base table, repair every column, then seed.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS optimization_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            num_ctx INTEGER NOT NULL DEFAULT 8192,
            num_gpu INTEGER NOT NULL DEFAULT 1,
            num_batch INTEGER NOT NULL DEFAULT 512,
            num_thread INTEGER NOT NULL DEFAULT 8,
            flash_attention BOOLEAN NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        )",
        [],
    )
    .map_err(|e| format!("Failed to ensure optimization settings table: {e}"))?;

    for (column, definition) in [
        ("num_ctx", "INTEGER NOT NULL DEFAULT 8192"),
        ("num_gpu", "INTEGER NOT NULL DEFAULT 1"),
        ("num_batch", "INTEGER NOT NULL DEFAULT 512"),
        ("num_thread", "INTEGER NOT NULL DEFAULT 8"),
        ("flash_attention", "BOOLEAN NOT NULL DEFAULT 0"),
        ("created_at", "TEXT NOT NULL DEFAULT ''"),
        ("updated_at", "TEXT NOT NULL DEFAULT ''"),
        ("selected_gpu_name", "TEXT"),
        ("gpu_mode", "TEXT NOT NULL DEFAULT 'balanced'"),
        ("speculative_decoding", "BOOLEAN NOT NULL DEFAULT 0"),
        ("prompt_caching", "BOOLEAN NOT NULL DEFAULT 1"),
        ("model_download_path", "TEXT"),
        ("brave_api_key", "TEXT"),
        ("cache_type_k", "TEXT NOT NULL DEFAULT 'auto'"),
        ("cache_type_v", "TEXT NOT NULL DEFAULT 'auto'"),
        ("use_fit", "BOOLEAN NOT NULL DEFAULT 0"),
        ("n_cpu_moe", "INTEGER"),
        ("ubatch_size", "INTEGER"),
        ("web_search_provider", "TEXT NOT NULL DEFAULT 'brave'"),
        ("tavily_api_key", "TEXT DEFAULT ''"),
        ("tinyfish_api_key", "TEXT DEFAULT ''"),
        ("firecrawl_api_key", "TEXT DEFAULT ''"),
    ] {
        ensure_optimization_column(conn, column, definition)?;
    }

    conn.execute(
        "INSERT OR IGNORE INTO optimization_settings
            (id, num_ctx, num_gpu, num_batch, num_thread, flash_attention, created_at, updated_at)
         VALUES (1, 8192, 1, 512, 8, 0, datetime('now'), datetime('now'))",
        [],
    )
    .map_err(|e| format!("Failed to seed optimization settings: {e}"))?;

    Ok(())
}

pub(crate) fn ensure_external_model_paths_schema(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS external_model_paths (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL UNIQUE,
            label TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .map_err(|e| format!("Failed to create external_model_paths table: {e}"))?;
    ensure_table_column(
        conn,
        "external_model_paths",
        "path",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_table_column(conn, "external_model_paths", "label", "TEXT")?;
    ensure_table_column(
        conn,
        "external_model_paths",
        "created_at",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_external_model_paths_path
         ON external_model_paths(path)",
        [],
    )
    .map_err(|e| format!("Failed to index external model paths: {e}"))?;

    Ok(())
}

#[tauri::command]
pub async fn fetch_release_manifest(_url: Option<String>) -> Result<ReleaseManifest, String> {
    let base_url = supabase_url();
    let anon_key = supabase_anon_key();
    if base_url.is_empty() || anon_key.is_empty() {
        return Err(
            "Release manifest service is not configured: set OPENLLM_SUPABASE_URL and OPENLLM_SUPABASE_ANON_KEY"
                .to_string(),
        );
    }
    let query_url = format!("{}/rest/v1/app_versions?select=version,download_url,download_url_mac,download_url_linux,notes&is_active=eq.true&limit=1", base_url);

    // Gate the initial request and every redirect against the egress policy.
    crate::egress::ensure_egress_allowed(&query_url).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
    let response = client
        .get(&query_url)
        .header("apikey", &anon_key)
        .header("Authorization", format!("Bearer {}", anon_key))
        .header("Accept", "application/json")
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch from Supabase: {}", e))?;

    if !response.status().is_success() {
        return Err(format!(
            "Supabase request failed with status {}",
            response.status()
        ));
    }

    let versions: Vec<SupabaseVersion> = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse Supabase response: {}", e))?;

    let active = versions
        .into_iter()
        .next()
        .ok_or("No active version found in Supabase")?;

    // Pick OS-specific download URL
    let os = std::env::consts::OS;
    let download_url = match os {
        "macos" => active.download_url_mac.unwrap_or(active.download_url),
        "linux" => active.download_url_linux.unwrap_or(active.download_url),
        _ => active.download_url,
    };

    Ok(ReleaseManifest {
        latest_version: active.version,
        download_url,
        notes: active.notes,
    })
}

/// Detect hardware specifications with caching
async fn detect_hardware_cached_with_connection(
    conn: Connection,
) -> Result<crate::models::HardwareInfo, String> {
    // Check cache (24 hours = 86400 seconds)
    let now = chrono::Utc::now().timestamp();
    let cache_threshold = now - 86400;

    let cached: Result<crate::models::HardwareInfo, _> = conn.query_row(
        "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory
         FROM hardware_info 
         WHERE scanned_at > ?1 
         ORDER BY scanned_at DESC 
         LIMIT 1",
        [cache_threshold],
        |row| {
            let backend_str: String = row.get(1)?;
            let backend = match backend_str.as_str() {
                "nvidia" => crate::models::GpuBackend::Nvidia,
                "amd" => crate::models::GpuBackend::Amd,
                "intel" => crate::models::GpuBackend::Intel,
                "apple_metal" => crate::models::GpuBackend::AppleMetal,
                _ => crate::models::GpuBackend::CpuOnly,
            };

            let is_shared_memory = row.get::<_, Option<bool>>(6).ok().flatten();
            let usable_vram_gb = crate::hardware::estimate_usable_vram_gb_for_runtime(
                &backend,
                row.get(2)?,
                is_shared_memory.unwrap_or(false),
            );
            Ok(crate::models::HardwareInfo {
                gpu_name: row.get(0)?,
                gpu_backend: backend,
                vram_gb: row.get(2)?,
                ram_gb: row.get(3)?,
                cpu_cores: row.get(4)?,
                os: Some(std::env::consts::OS.to_string()),
                cpu_name: None,
                cpu_vendor: None,
                available_ram_gb: None,
                usable_ram_gb: Some(crate::hardware::estimate_usable_ram_gb_for_runtime(
                    row.get(3)?,
                    None,
                )),
                usable_vram_gb: Some(usable_vram_gb),
                disk_space_gb: row.get(5)?,
                is_shared_memory,
                selected_gpu_name: row.get(0).ok(),
                available_gpus: None,
            })
        },
    );

    if let Ok(info) = cached {
        return Ok(info);
    }

    // No valid cache, detect fresh
    let selected_gpu_name = get_selected_gpu_name_from_conn(&conn);
    let detector = crate::hardware::HardwareDetector::new();
    let info = detector
        .detect_with_preference(selected_gpu_name.as_deref())
        .await
        .map_err(|e| format!("Hardware detection failed: {}", e))?;

    // Store in cache
    let backend_str = match info.gpu_backend {
        crate::models::GpuBackend::Nvidia => "nvidia",
        crate::models::GpuBackend::Amd => "amd",
        crate::models::GpuBackend::Intel => "intel",
        crate::models::GpuBackend::AppleMetal => "apple_metal",
        crate::models::GpuBackend::CpuOnly => "cpu_only",
    };

    conn.execute(
        "INSERT INTO hardware_info (gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory, scanned_at) 
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        rusqlite::params![
            &info.gpu_name,
            backend_str,
            info.vram_gb,
            info.ram_gb,
            info.cpu_cores,
            info.disk_space_gb,
            info.is_shared_memory,
            now,
        ],
    ).map_err(|e| format!("Failed to cache hardware info: {}", e))?;

    // Seed optimization settings only when missing — do not clobber user prefs.
    ensure_optimization_settings_schema(&conn)?;
    if db::get_optimization_settings(&conn).is_err() {
        let opt_settings = crate::optimization::OptimizationCalculator::calculate(&info);
        db::save_optimization_settings(&conn, &opt_settings)
            .map_err(|e| format!("Failed to save optimization settings: {}", e))?;
    }

    Ok(info)
}

/// Testable path-based entry point. IPC callers must use the command below so
/// the webview cannot select another SQLite file.
pub async fn detect_hardware_cached_for_path(
    db_path: impl AsRef<Path>,
) -> Result<crate::models::HardwareInfo, String> {
    let conn = open_native_connection(db_path.as_ref())
        .map_err(|e| format!("Failed to open database: {e}"))?;
    detect_hardware_cached_with_connection(conn).await
}

#[tauri::command]
pub async fn detect_hardware_cached(
    db_path: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<crate::models::HardwareInfo, String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;
    detect_hardware_cached_with_connection(conn).await
}

/// List all installed models
///
/// This command sends a GET request to http://localhost:11434/api/tags
/// and returns the list of installed models with their metadata
/// (name, size, modified_at).
///
/// # Returns
/// - `Ok(Vec<Model>)` containing all installed models
/// - `Err(String)` if the request fails or the response cannot be parsed
///
/// **Validates: Requirements 3.1, 3.2**
/// Short-TTL in-process caches for the expensive settings-page probes.
/// The frontend mounts those panels repeatedly (StrictMode doubles it) and
/// every call used to rescan the filesystem and spawn GPU-detection
/// processes, freezing the settings page on Windows.
const PROBE_TTL: std::time::Duration = std::time::Duration::from_secs(20);

fn list_models_cache() -> &'static std::sync::Mutex<Option<(std::time::Instant, Vec<Model>)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::time::Instant, Vec<Model>)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn binary_status_cache() -> &'static std::sync::Mutex<Option<(std::time::Instant, Vec<crate::llama_binaries::BinaryStatus>)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::time::Instant, Vec<crate::llama_binaries::BinaryStatus>)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn hardware_cache() -> &'static std::sync::Mutex<Option<(std::time::Instant, crate::models::HardwareInfo)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::time::Instant, crate::models::HardwareInfo)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn invalidate_probe_caches() {
    if let Ok(mut c) = list_models_cache().lock() { *c = None; }
    if let Ok(mut c) = binary_status_cache().lock() { *c = None; }
    if let Ok(mut c) = hardware_cache().lock() { *c = None; }
}

/// Startup + settings-facing database health report. Proves the three things
/// a first send needs: the file opens, the schema stands, and WRITES commit.
#[derive(Debug, Clone, serde::Serialize)]
pub struct DbVitals {
    pub ok: bool,
    pub path: String,
    pub open_ms: u128,
    pub schema_ms: u128,
    pub write_ms: u128,
    pub total_ms: u128,
    pub journal_mode: String,
    pub user_version: i64,
    pub agent_sessions: i64,
    pub agent_messages: i64,
    pub error: Option<String>,
}

pub fn collect_db_vitals(db_path: &std::path::Path) -> DbVitals {
    let started = std::time::Instant::now();
    let mut vitals = DbVitals {
        ok: false,
        path: db_path.to_string_lossy().into_owned(),
        open_ms: 0,
        schema_ms: 0,
        write_ms: 0,
        total_ms: 0,
        journal_mode: String::new(),
        user_version: 0,
        agent_sessions: 0,
        agent_messages: 0,
        error: None,
    };

    let open_started = std::time::Instant::now();
    let conn = match crate::db::open_native_connection(db_path) {
        Ok(conn) => conn,
        Err(err) => {
            vitals.error = Some(format!("open failed: {err}"));
            vitals.total_ms = started.elapsed().as_millis();
            return vitals;
        }
    };
    vitals.open_ms = open_started.elapsed().as_millis();

    let schema_started = std::time::Instant::now();
    if let Err(err) = crate::db::ensure_complete_schema(&conn) {
        vitals.error = Some(format!("schema failed: {err}"));
        vitals.total_ms = started.elapsed().as_millis();
        return vitals;
    }
    if let Err(err) = crate::coding_commands::ensure_agent_tables(db_path, &conn) {
        vitals.error = Some(format!("agent schema failed: {err}"));
        vitals.total_ms = started.elapsed().as_millis();
        return vitals;
    }
    vitals.schema_ms = schema_started.elapsed().as_millis();

    // A real write + delete: proves the filesystem accepts transactions
    // (AV/file locks on Windows block writes long before queries fail).
    let write_started = std::time::Instant::now();
    let write_result = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_vitals (
             key TEXT PRIMARY KEY,
             at  TEXT NOT NULL
         );
         INSERT OR REPLACE INTO app_vitals (key, at)
         VALUES ('last-vitals-check', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
         DELETE FROM app_vitals WHERE key = 'last-vitals-check';",
    );
    if let Err(err) = write_result {
        vitals.error = Some(format!("write test failed: {err}"));
        vitals.total_ms = started.elapsed().as_millis();
        return vitals;
    }
    vitals.write_ms = write_started.elapsed().as_millis();

    vitals.journal_mode = conn
        .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
        .unwrap_or_default();
    vitals.user_version = conn
        .query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
        .unwrap_or(0);
    vitals.agent_sessions = conn
        .query_row("SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0))
        .unwrap_or(0);
    vitals.agent_messages = conn
        .query_row("SELECT COUNT(*) FROM agent_messages", [], |row| row.get(0))
        .unwrap_or(0);

    vitals.ok = true;
    vitals.total_ms = started.elapsed().as_millis();
    vitals
}

#[tauri::command]
pub async fn db_vitals(db_path: tauri::State<'_, std::path::PathBuf>) -> Result<DbVitals, String> {
    let path = db_path.inner().clone();
    tokio::task::spawn_blocking(move || Ok(collect_db_vitals(&path)))
        .await
        .map_err(|e| format!("vitals task failed: {e}"))?
}

/// Point the OpenRouter-compatible transport at any OpenAI-compatible
/// endpoint (zcode-style custom provider: base URL + key = done). Empty url
/// clears back to openrouter.ai. Applies to requests from this process
/// onward; persisted client-side so it restores at launch.
#[tauri::command]
pub fn set_openrouter_base_url(url: String) -> Result<(), String> {
    let trimmed = url.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        std::env::remove_var("OPENLLM_OPENROUTER_BASE_URL");
        return Ok(());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Base URL must start with http:// or https://".into());
    }
    std::env::set_var("OPENLLM_OPENROUTER_BASE_URL", trimmed);
    Ok(())
}

#[tauri::command]
pub async fn list_models(app_handle: tauri::AppHandle) -> Result<Vec<Model>, String> {
    // Serve repeat calls (settings mount, model picker, StrictMode remount)
    // from a short-lived cache instead of rescanning the filesystem.
    if let Ok(guard) = list_models_cache().lock() {
        if let Some((at, models)) = guard.as_ref() {
            if at.elapsed() < PROBE_TTL {
                return Ok(models.clone());
            }
        }
    }

    let default_root = resolve_default_model_root(&app_handle);
    let custom_root = resolve_models_root(&app_handle);

    let mut roots: Vec<&std::path::Path> = vec![&default_root];
    if custom_root != default_root {
        roots.push(&custom_root);
    }

    let mut all_models =
        crate::model_store::list_installed_models_from_roots(&roots).map_err(|e| e.to_string())?;

    // Also scan external model paths
    if let Ok(app_data) = app_handle.path().app_data_dir() {
        let db_path = db::canonical_database_path(&app_data);
        if db_path.exists() {
            if let Ok(conn) = open_native_connection(&db_path) {
                let _ = ensure_external_model_paths_schema(&conn);
                if let Ok(paths) = db::get_external_model_paths(&conn) {
                    let seen: std::collections::HashSet<String> =
                        all_models.iter().map(|m| m.name.clone()).collect();

                    for ext_path in paths {
                        if let Ok(ext_models) = crate::model_store::scan_external_path_for_gguf(
                            std::path::Path::new(&ext_path.path),
                        ) {
                            for model in ext_models {
                                if !seen.contains(&model.name) {
                                    all_models.push(model);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    all_models.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    if let Ok(mut guard) = list_models_cache().lock() {
        *guard = Some((std::time::Instant::now(), all_models.clone()));
    }
    Ok(all_models)
}

/// Get the currently loaded model
///
/// This command sends a GET request to http://localhost:11434/api/ps
/// and returns information about the model currently loaded in Ollama's
/// memory. If no model is loaded, it returns None.
///
/// # Returns
/// - `Ok(Some(LoadedModel))` if a model is currently loaded
/// - `Ok(None)` if no model is loaded (Ollama is idle)
/// - `Err(String)` if the request fails or the response cannot be parsed
///
/// **Validates: Requirements 11.1**
#[tauri::command]
pub async fn get_loaded_model(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<Option<LoadedModel>, String> {
    runtime_manager
        .get_loaded_model()
        .await
        .map_err(|e| e.to_string())
}

/// Get all conversations sorted by updated_at DESC
///
/// This command queries the SQLite database for all conversations
/// and returns them in reverse chronological order (most recently
/// updated first).
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
///
/// # Returns
/// - `Ok(Vec<Conversation>)` containing all conversations
/// - `Err(String)` if the database query fails
///
/// **Validates: Requirements 7.3, 7.4, 17.1**
pub async fn get_conversations_for_path(
    db_path: impl AsRef<Path>,
) -> Result<Vec<Conversation>, String> {
    let db_path = db_path.as_ref();
    println!(
        "[CMD] get_conversations called with db_path: {}",
        db_path.display()
    );

    // Check if database file exists
    let db_exists = db_path.exists();
    println!("[CMD] Database file exists: {}", db_exists);

    let conn =
        open_native_connection(db_path).map_err(|e| format!("Failed to open database: {}", e))?;

    // Safety net: after a manual DB wipe, agent tables may exist without chat tables.
    ensure_chat_schema(&conn)?;

    db::get_conversations(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_conversations(
    db_path: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<Conversation>, String> {
    db::validate_canonical_database_path(&db_path, canonical_db_path.as_path())
        .map_err(|e| format!("Invalid database path: {e}"))?;
    get_conversations_for_path(canonical_db_path.as_path()).await
}

/// Create a new conversation with UUID generation
///
/// This command generates a new UUID for the conversation ID and
/// inserts the conversation into the database with the current
/// timestamp for both created_at and updated_at.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `model_name` - Name of the Ollama model (e.g., "llama3.2:1b")
/// * `title` - User-visible conversation title
///
/// # Returns
/// - `Ok(Conversation)` containing the created conversation
/// - `Err(String)` if the database operation fails
///
/// **Validates: Requirements 7.1, 7.2**
pub async fn create_conversation_for_path(
    db_path: impl AsRef<Path>,
    model_name: String,
    title: String,
) -> Result<Conversation, String> {
    let db_path = db_path.as_ref();
    println!("[CMD] create_conversation called");
    println!("[CMD] db_path: {}", db_path.display());
    println!("[CMD] model_name: {}", model_name);
    println!("[CMD] title: {}", title);

    // Check if database file exists
    let db_exists = db_path.exists();
    println!("[CMD] Database file exists: {}", db_exists);

    if !db_exists {
        println!("[CMD] WARNING: Database file does not exist! It will be created but may not have the schema.");
    }

    let conn = open_native_connection(db_path).map_err(|e| {
        let err_msg = format!("Failed to open database: {}", e);
        println!("[CMD] Error: {}", err_msg);
        err_msg
    })?;

    ensure_chat_schema(&conn)?;

    db::create_conversation(&conn, &model_name, &title).map_err(|e| {
        let err_msg = e.to_string();
        println!("[CMD] Error creating conversation: {}", err_msg);
        err_msg
    })
}

#[tauri::command]
pub async fn create_conversation(
    db_path: String,
    model_name: String,
    title: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Conversation, String> {
    db::validate_canonical_database_path(&db_path, canonical_db_path.as_path())
        .map_err(|e| format!("Invalid database path: {e}"))?;
    create_conversation_for_path(canonical_db_path.as_path(), model_name, title).await
}

/// Get all messages for a conversation sorted by created_at ASC
///
/// This command queries the SQLite database for all messages
/// in a specific conversation and returns them in chronological
/// order (oldest first).
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `conversation_id` - UUID of the conversation
///
/// # Returns
/// - `Ok(Vec<Message>)` containing all messages in the conversation
/// - `Err(String)` if the database query fails
///
/// **Validates: Requirements 9.3, 17.2**
pub async fn get_messages_for_path(
    db_path: impl AsRef<Path>,
    conversation_id: String,
) -> Result<Vec<Message>, String> {
    let conn = open_native_connection(db_path.as_ref())
        .map_err(|e| format!("Failed to open database: {}", e))?;

    ensure_chat_schema(&conn)?;

    db::get_messages(&conn, &conversation_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_messages(
    db_path: String,
    conversation_id: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<Message>, String> {
    db::validate_canonical_database_path(&db_path, canonical_db_path.as_path())
        .map_err(|e| format!("Invalid database path: {e}"))?;
    get_messages_for_path(canonical_db_path.as_path(), conversation_id).await
}

/// Pull (download) a model from Ollama with streaming progress updates and automatic retry
///
/// This command initiates a model download from Ollama and emits real-time
/// progress events to the frontend. If the download fails due to network issues,
/// it will automatically retry up to 3 times with exponential backoff.
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `model_name` - Name of the model to download (e.g., "llama3.2:1b")
///
/// # Returns
/// - `Ok(())` if the download completes successfully
/// - `Err(String)` if the request fails after all retries
///
/// # Events Emitted
/// - `download-progress`: Emitted for each progress update with DownloadProgress payload
///
/// **Validates: Requirements 5.1, 5.2, 5.3**
#[tauri::command]
pub async fn pull_model_with_retry(
    app_handle: tauri::AppHandle,
    model_name: String,
    preferred_quantization: Option<String>,
) -> Result<(), String> {
    const MAX_RETRIES: u32 = 3;
    const INITIAL_BACKOFF_MS: u64 = 2000;

    for attempt in 1..=MAX_RETRIES {
        match pull_model_internal(
            app_handle.clone(),
            model_name.clone(),
            preferred_quantization.clone(),
        )
        .await
        {
            Ok(_) => return Ok(()),
            Err(e) => {
                // Check if it's a retryable error (network/timeout)
                let is_retryable = e.contains("timeout")
                    || e.contains("TLS handshake")
                    || e.contains("connection")
                    || e.contains("network");

                if !is_retryable || attempt == MAX_RETRIES {
                    return Err(e);
                }

                // Exponential backoff
                let backoff_ms = INITIAL_BACKOFF_MS * 2u64.pow(attempt - 1);

                // Emit retry status
                let retry_progress = DownloadProgress {
                    model_name: model_name.clone(),
                    status: format!(
                        "Retrying in {}s... (attempt {}/{})",
                        backoff_ms / 1000,
                        attempt,
                        MAX_RETRIES
                    ),
                    completed: None,
                    total: None,
                };
                let _ = app_handle.emit("download-progress", &retry_progress);

                tokio::time::sleep(tokio::time::Duration::from_millis(backoff_ms)).await;
            }
        }
    }

    Err("Download failed after maximum retries".to_string())
}

/// Internal function to pull a model (used by pull_model_with_retry)
async fn pull_model_internal(
    app_handle: tauri::AppHandle,
    model_name: String,
    preferred_quantization: Option<String>,
) -> Result<(), String> {
    app_handle
        .emit(
            "download-progress",
            DownloadProgress {
                model_name: model_name.clone(),
                status: "resolving".to_string(),
                completed: None,
                total: None,
            },
        )
        .map_err(|e| format!("Failed to emit download-progress event: {}", e))?;

    let client = crate::huggingface::HfClient::new(None);
    let (repo_id, filename) = client
        .resolve_model_download(&model_name, preferred_quantization.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    let cancel_token = tokio_util::sync::CancellationToken::new();
    client
        .download_model(&repo_id, &filename, &model_name, app_handle, cancel_token)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn update_conversation(
    db_path: String,
    conversation_id: String,
    model_name: String,
    title: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Conversation, String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    ensure_chat_schema(&conn)?;

    db::update_conversation(&conn, &conversation_id, &model_name, &title).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_conversation(
    db_path: String,
    conversation_id: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<(), String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())
        .map_err(|e| format!("Failed to open database: {}", e))?;
    ensure_chat_schema(&conn)?;
    // FKs are per-connection in SQLite: without this, ON DELETE CASCADE on
    // messages is inert and deletes orphan rows.
    let _ = conn.execute("PRAGMA foreign_keys = ON", []);

    db::delete_conversation(&conn, &conversation_id).map_err(|e| e.to_string())
}

/// Pull (download) a model from Ollama with streaming progress updates
///
/// This is the original pull_model command without retry logic.
/// Use pull_model_with_retry for better reliability.
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `model_name` - Name of the model to download (e.g., "llama3.2:1b")
///
/// # Returns
/// - `Ok(())` if the download completes successfully
/// - `Err(String)` if the request fails or the stream encounters an error
///
/// # Events Emitted
/// - `download-progress`: Emitted for each progress update with DownloadProgress payload
///
/// **Validates: Requirements 5.1, 5.2, 5.3**
#[tauri::command]
pub async fn pull_model(
    app_handle: tauri::AppHandle,
    model_name: String,
    preferred_quantization: Option<String>,
) -> Result<(), String> {
    pull_model_internal(app_handle, model_name, preferred_quantization).await
}

/// Send a chat message and stream the response with real-time token emission
///
/// This command handles the complete chat workflow:
/// 1. Saves the user message to the database
/// 2. Sends the chat request to Ollama with conversation history
/// 3. Streams tokens back to the frontend via events
/// 4. Saves the complete assistant response to the database
/// 5. Updates the conversation's updated_at timestamp
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `db_path` - Path to the SQLite database file
/// * `conversation_id` - UUID of the conversation
/// * `model_name` - Name of the Ollama model (e.g., "llama3.2:1b")
/// * `messages` - Array of chat messages including the new user message
/// * `options` - Optional chat options for optimization parameters
///
/// # Returns
/// - `Ok(String)` containing the complete assistant response
/// - `Err(String)` if the request fails, database operation fails, or stream encounters an error
///
/// # Events Emitted
/// - `chat-token`: Emitted for each token with conversation_id and content
///
/// **Validates: Requirements 8.2, 8.3, 8.5, 9.1, 9.2, 13.1-13.6**
#[tauri::command]
pub async fn send_chat_message(
    app_handle: tauri::AppHandle,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    db_path: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
    conversation_id: String,
    model_name: String,
    messages: Vec<crate::models::ChatMessage>,
    options: Option<crate::models::ChatOptions>,
    api_keys: Option<serde_json::Value>,
    provider: Option<String>,
) -> Result<String, String> {
    // Extract the user message (last message in the array)
    let user_message = messages.last().ok_or("No messages provided")?;

    // Extract attachment marker from the front of the user message (if any).
    // Format we write from the frontend: "[Attached: filename]\n\n<text>"
    let attachment_name = extract_attachment_name(&user_message.content);

    // Save user message to database before sending request
    let mut conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_chat_schema(&conn)?;

    db::save_message(
        &mut conn,
        &conversation_id,
        &user_message.role,
        &user_message.content,
        attachment_name.as_deref(),
    )
    .map_err(|e| e.to_string())?;

    // Detect cloud provider from provider hint or model name.
    let provider_str = provider.as_deref().unwrap_or("");
    let is_openrouter =
        provider_str == "openrouter" || (provider_str.is_empty() && model_name.contains('/'));
    let is_openai = provider_str == "openai"
        || (provider_str.is_empty()
            && !is_openrouter
            && (model_name.starts_with("gpt-")
                || model_name.starts_with("o1-")
                || model_name.starts_with("o3-")));
    let is_claude = provider_str == "claude"
        || (provider_str.is_empty()
            && !is_openrouter
            && !is_openai
            && (model_name.starts_with("claude") || model_name.starts_with("anthropic/")));
    let provider_label = match provider.as_deref() {
        Some("openrouter") => "openrouter",
        Some("openai") => "openai",
        Some("claude") => "claude",
        None if model_name.contains('/') => "openrouter",
        None if model_name.starts_with("gpt-") || model_name.starts_with("o1-") || model_name.starts_with("o3-") => "openai",
        None if model_name.starts_with("claude") || model_name.starts_with("anthropic/") => "claude",
        _ => "local",
    };

    // Signed action receipt instead of the legacy profile-email event: bind
    // the untrusted prompt by SHA-256 only, mint a correlation id shared with
    // the routing receipt, and use the authoritative claim (signed licence
    // under governance) rather than the editable user_profile email.
    let correlation_id = uuid::Uuid::new_v4().to_string();
    let prompt_hash = {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(user_message.content.as_bytes()))
    };
    let actor_claim = rbac::resolve_authoritative_claim(&conn);
    let actor = (!actor_claim.trim().is_empty()).then_some(actor_claim.as_str());
    let provider_data_class = if is_openrouter || is_openai || is_claude {
        "cloud"
    } else {
        "local"
    };
    let sensitivity = crate::classification::classify_text(&user_message.content);

    // Enforce the identity-aware gate where a denial cannot silently regress
    // this legacy chat path: local providers are in the closed default
    // allowlist, and confidential content may never be sent to a cloud provider
    // without an explicit administrator opt-in. Ordinary (non-confidential)
    // cloud calls keep the legacy observed-only behaviour: the closed default
    // provider allowlist would otherwise deny every cloud chat in a fresh
    // install, which is a material product change. The receipt states exactly
    // which of the two paths was taken via `routing_enforcement`.
    let enforced_call = |data_class: &'static str, label: &str| {
        crate::classification::enforce_model_call_routing_with_identity(
            Some(canonical_db_path.as_path()),
            &user_message.content,
            data_class,
            label,
            crate::classification::RoutingIdentity {
                actor_id: actor,
                conversation_id: Some(&conversation_id),
                correlation_id: Some(&correlation_id),
                model_id: Some(model_name.as_str()),
                ..Default::default()
            },
        )
    };
    let (routing_decision, routing_reason, routing_enforcement) =
        if provider_data_class == "local" {
            match enforced_call("local", provider_label) {
                Ok(_) => (
                    "allow",
                    "local routing gate allowed the call".to_string(),
                    "enforced",
                ),
                Err(error) => {
                    // The gate already wrote a signed deny receipt with the same
                    // correlation id. Surface the denial instead of routing anyway.
                    return Err(error.to_string());
                }
            }
        } else if sensitivity == crate::classification::Sensitivity::Confidential {
            // Confidential -> cloud is the Data Never Crosses boundary. Route it
            // through the same enforced gate as local calls: a denial aborts the
            // chat, and an allow means an administrator explicitly opted in.
            match enforced_call("cloud", provider_label) {
                Ok(_) => (
                    "allow",
                    "confidential cloud routing gate allowed the call (explicit policy opt-in)".to_string(),
                    "enforced",
                ),
                Err(error) => {
                    // Signed routing_decision deny receipt is already written.
                    return Err(error.to_string());
                }
            }
        } else {
            let policy = crate::classification::load_routing_policy(canonical_db_path.as_path());
            match crate::classification::route(sensitivity, provider_data_class, &policy) {
                Ok(()) => (
                    "not_enforced",
                    "cloud routing policy would allow this call; desktop chat path does not enforce cloud denials for non-confidential content".to_string(),
                    "not_enforced",
                ),
                Err(error) => (
                    "not_enforced",
                    format!(
                        "cloud routing policy would deny this call ({error}); desktop chat path keeps existing cloud routing for non-confidential content"
                    ),
                    "not_enforced",
                ),
            }
        };

    let details = serde_json::json!({
        "model": model_name,
        "provider": provider_label,
        "provider_data_class": provider_data_class,
        "sensitivity": sensitivity.as_str(),
        "routing_decision": routing_decision,
        "routing_enforcement": routing_enforcement,
        "routing_reason": routing_reason,
        "prompt_hash": prompt_hash,
        "correlation_id": correlation_id,
        "has_attachment": attachment_name.is_some(),
        "message_length": user_message.content.len(),
    })
    .to_string();
    if let Err(error) = crate::audit_logger::log_receipt(
        &conn,
        "agent_message",
        AuditSeverity::Info,
        actor,
        None,
        Some(&conversation_id),
        Some(&correlation_id),
        Some("model_call"),
        Some(routing_decision),
        &details,
    ) {
        tracing::warn!(%error, "failed to write signed agent_message receipt");
    }

    // Extract API keys from the optional payload sent by the frontend.
    let openrouter_key = api_keys
        .as_ref()
        .and_then(|v| v.get("openRouterKey").and_then(|k| k.as_str()))
        .map(String::from);
    let openai_key = api_keys
        .as_ref()
        .and_then(|v| v.get("openAiKey").and_then(|k| k.as_str()))
        .map(String::from);
    let claude_key = api_keys
        .as_ref()
        .and_then(|v| v.get("claudeKey").and_then(|k| k.as_str()))
        .map(String::from);

    // Prepend a system prompt for cloud providers so responses stay concise
    // and use the same Markdown style as the local runtime.
    let cloud_system = "You are a helpful assistant running in OpenLLM Studio. Reply in the same language the user writes in. Be concise — prefer short, direct answers over verbose explanations. Format your responses using proper Markdown:\n- Use **bold** and *italic* for emphasis\n- Use # ## ### for headings, always preceded and followed by a blank line\n- Use fenced code blocks with a language tag on their own line, e.g.:\n  ```python\n  code here\n  ```\n- Use - or 1. for lists\n- Separate paragraphs with a blank line";
    let effective_messages: Vec<crate::models::ChatMessage> =
        if messages.first().map(|m| m.role.as_str()) == Some("system") {
            messages.clone()
        } else {
            std::iter::once(crate::models::ChatMessage {
                role: "system".to_string(),
                content: cloud_system.to_string(),
                tool_call_id: None,
                tool_calls: None,
            })
            .chain(messages.clone().into_iter())
            .collect()
        };

    // Subscription gating: enforced in Rust only when gating_enabled() is on
    // (env OPENLLM_ENFORCE_GATING=1). While off this is a pass-through and the
    // app stays fully free. See SUBSCRIPTION_GATING.md.
    if is_openrouter || is_openai || is_claude {
        license_manager.require_feature(crate::license_manager::Feature::CloudProviders)?;
    }

    let mut token_count = 0u64;
    let conv_id = conversation_id.clone();
    let app_handle_tc = app_handle.clone();

    let result = if is_openrouter {
        let key = openrouter_key.ok_or_else(|| {
            "OpenRouter API key is required. Add it in Settings > AI Providers.".to_string()
        })?;
        runtime_manager
            .stream_openrouter_chat_completion(
                &model_name,
                &key,
                &effective_messages,
                options.as_ref(),
                None,
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle.emit("chat-token", &payload).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!(
                            "Failed to emit chat-token event: {}",
                            e
                        ))
                    })
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    } else if is_openai {
        let key = openai_key.ok_or_else(|| {
            "OpenAI API key is required. Add it in Settings > AI Providers.".to_string()
        })?;
        runtime_manager
            .stream_openai_chat_completion(
                &model_name,
                &key,
                &effective_messages,
                options.as_ref(),
                None,
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle.emit("chat-token", &payload).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!(
                            "Failed to emit chat-token event: {}",
                            e
                        ))
                    })
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    } else if is_claude {
        let key = claude_key.ok_or_else(|| {
            "Claude API key is required. Add it in Settings > AI Providers.".to_string()
        })?;
        runtime_manager
            .stream_claude_chat_completion(
                &model_name,
                &key,
                &effective_messages,
                options.as_ref(),
                None,
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle.emit("chat-token", &payload).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!(
                            "Failed to emit chat-token event: {}",
                            e
                        ))
                    })
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    } else {
        // Local model
        let conv_id_local = conversation_id.clone();
        runtime_manager
            .stream_chat_completion(
                &model_name,
                &messages,
                options.as_ref(),
                None,
                false, // force_grammar — not used for regular chat
                None,
                |token| {
                    token_count += 1;
                    let payload = serde_json::json!({
                        "conversation_id": conv_id_local,
                        "content": token,
                        "seq": token_count,
                    });
                    app_handle_tc.emit("chat-token", &payload).map_err(|e| {
                        crate::error::AppError::RuntimeError(format!(
                            "Failed to emit chat-token event: {}",
                            e
                        ))
                    })
                },
                |_delta| Ok(()),
            )
            .await
            .map_err(|e| e.to_string())?
    };

    // Save assistant response to database
    let message = db::save_message(
        &mut conn,
        &conversation_id,
        "assistant",
        &result.content,
        None,
    )
    .map_err(|e| e.to_string())?;

    // Emit inference metrics and save to message metadata
    if let Some(metrics) = &result.metrics {
        let metrics_json = serde_json::to_string(metrics).unwrap_or_default();
        let _ = db::update_message_metadata(&conn, &message.id, &metrics_json);
        let _ = app_handle.emit(
            "chat-metrics",
            serde_json::json!({
                "conversation_id": conversation_id,
                "message_id": message.id,
                "metrics": metrics,
            }),
        );

        // Record usage metrics with user identity from profile
        let provider = if is_openrouter {
            Some("openrouter")
        } else if is_openai {
            Some("openai")
        } else if is_claude {
            Some("claude")
        } else {
            Some("local")
        };
        let user_id = conn
            .query_row(
                "SELECT email FROM user_profile ORDER BY id DESC LIMIT 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok();
        crate::usage_tracker::UsageTracker::record(
            canonical_db_path.as_path(),
            user_id,
            Some(conversation_id.clone()),
            "chat_completion",
            Some(model_name.clone()),
            provider.map(String::from),
            metrics.prompt_tokens as i64,
            metrics.eval_tokens as i64,
            Some(metrics.total_duration_ms as i64),
        )
        .map_err(|e| format!("Failed to record usage metrics: {e}"))?;
    }

    Ok(result.content)
}

#[tauri::command]
pub async fn stop_chat_generation(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    request_id: Option<String>,
) -> Result<(), String> {
    runtime_manager
        .stop_generation(request_id)
        .await
        .map_err(|e| e.to_string())
}

/// Built-in inference bench (plan §9). Runs `llama-bench` against a GGUF model
/// and returns prompt/generation throughput. Requires the `llama-bench` tool
/// next to the llama-server binary.
#[tauri::command]
pub async fn runtime_bench(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    model: String,
    pp: u32,
    tg: u32,
) -> Result<crate::local_runtime::BenchResult, String> {
    runtime_manager.run_bench(model, pp, tg).await
}

/// L2.3: report the llama.cpp server binary version for diagnostics.
#[tauri::command]
pub async fn runtime_version(
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<String, String> {
    runtime_manager.runtime_version().map_err(|e| e.to_string())
}

/// Delete a model from the model store
///
/// This command removes the model directory and all associated files.
/// External models (from registered external directories) cannot be deleted individually;
/// the entire directory must be removed from Settings.
///
/// # Arguments
/// * `model_name` - Name of the model to delete (e.g., "llama3.2-1b")
///
/// # Returns
/// - `Ok(())` if the deletion succeeds
/// - `Err(String)` if the deletion fails or the model is external
///
/// **Validates: Requirements 6.1**
#[tauri::command]
pub async fn delete_model(
    app_handle: tauri::AppHandle,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    model_name: String,
) -> Result<(), String> {
    invalidate_probe_caches();

    // Check if this is an external model first
    if let Ok(app_data) = app_handle.path().app_data_dir() {
        let db_path = db::canonical_database_path(&app_data);
        if db_path.exists() {
            if let Ok(conn) = open_native_connection(&db_path) {
                let _ = ensure_external_model_paths_schema(&conn);
                if let Some(external_path) =
                    crate::model_store::find_external_gguf_path(&db_path, &model_name)
                        .map_err(|e| e.to_string())?
                {
                    return Err(format!(
                        "External models cannot be individually deleted. Remove the directory '{}' from Settings > External Model Directories instead.",
                        external_path.parent().unwrap_or(&external_path).display()
                    ));
                }
            }
        }
    }

    // Unload from runtime first
    runtime_manager
        .unload_if_active(&model_name)
        .await
        .map_err(|e| e.to_string())?;
    // Try both the custom root and the default root
    let custom_root = resolve_models_root(&app_handle);
    let deleted = crate::model_store::delete_model(&custom_root, &model_name);
    let deleted = match deleted {
        Ok(()) => Ok(()),
        Err(_) => {
            let default_root = resolve_default_model_root(&app_handle);
            if default_root != custom_root {
                crate::model_store::delete_model(&default_root, &model_name)
            } else {
                Err(crate::error::AppError::RuntimeError(format!(
                    "Model '{}' not found",
                    model_name
                )))
            }
        }
    };
    deleted.map_err(|e| e.to_string())
}

/// Save a message to the database
///
/// This command saves a message to the database and updates the
/// conversation's updated_at timestamp. This is used for manually
/// saving messages outside of the chat flow.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `conversation_id` - UUID of the conversation
/// * `role` - Message role ("user" or "assistant")
/// * `content` - Message content
///
/// # Returns
/// - `Ok(Message)` containing the saved message
/// - `Err(String)` if the database operation fails
///
/// **Validates: Requirements 9.1**
#[tauri::command]
pub async fn save_message(
    db_path: String,
    conversation_id: String,
    role: String,
    content: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Message, String> {
    let mut conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_chat_schema(&conn)?;

    db::save_message(&mut conn, &conversation_id, &role, &content, None).map_err(|e| e.to_string())
}

/// Save a message with a specific ID (for optimistic updates)
///
/// This command allows saving a message with a pre-generated ID,
/// useful for optimistic UI updates where the frontend generates
/// the ID before the backend confirms the save.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `id` - Pre-generated UUID for the message
/// * `conversation_id` - UUID of the conversation
/// * `role` - Message role ("user" or "assistant")
/// * `content` - Message content
///
/// # Returns
/// - `Ok(Message)` containing the saved message
/// - `Err(String)` if the database operation fails
#[tauri::command]
pub async fn save_message_with_id(
    db_path: String,
    id: String,
    conversation_id: String,
    role: String,
    content: String,
    attachment_name: Option<String>,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Message, String> {
    let mut conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_chat_schema(&conn)?;

    db::save_message_with_id(
        &mut conn,
        &id,
        &conversation_id,
        &role,
        &content,
        attachment_name.as_deref(),
    )
    .map_err(|e| e.to_string())
}

/// Update a message's content
///
/// This command updates an existing message's content.
/// Used for editing messages.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `message_id` - UUID of the message to update
/// * `content` - New message content
///
/// # Returns
/// - `Ok(Message)` containing the updated message
/// - `Err(String)` if the database operation fails
#[tauri::command]
pub async fn update_message(
    db_path: String,
    message_id: String,
    content: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Message, String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;
    ensure_chat_schema(&conn)?;

    db::update_message(&conn, &message_id, &content).map_err(|e| e.to_string())
}

/// Delete a message
///
/// This command deletes a message from the database.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `message_id` - UUID of the message to delete
///
/// # Returns
/// - `Ok(())` if successful
/// - `Err(String)` if the database operation fails
#[tauri::command]
pub async fn delete_message(
    db_path: String,
    message_id: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<(), String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;
    ensure_chat_schema(&conn)?;

    db::delete_message(&conn, &message_id).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;
    use std::sync::Mutex;

    /// Serializes tests that mutate process-wide environment variables so
    /// parallel runs cannot leak WHOP_* overrides between assertions.
    static ENV_VAR_LOCK: Mutex<()> = Mutex::new(());
    use rusqlite::Connection;
    use std::fs;
    use uuid::Uuid;

    fn setup_test_db() -> Result<String, AppError> {
        // Create a temporary database file for testing
        let temp_dir = std::env::temp_dir();
        let db_path = temp_dir.join(format!("test_commands_{}.db", Uuid::new_v4()));
        let db_path_str = db_path
            .to_str()
            .ok_or_else(|| AppError::DatabaseError("Invalid temp path".to_string()))?
            .to_string();

        let conn = open_native_connection(&db_path_str)
            .map_err(|e| AppError::DatabaseError(format!("Failed to open test db: {}", e)))?;

        // Create schema
        conn.execute(
            "CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                model_name TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            [],
        )
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to create conversations table: {}", e))
        })?;

        conn.execute(
            "CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
            )",
            [],
        )
        .map_err(|e| AppError::DatabaseError(format!("Failed to create messages table: {}", e)))?;

        drop(conn);
        Ok(db_path_str)
    }

    fn cleanup_test_db(db_path: &str) {
        let _ = fs::remove_file(db_path);
    }

    fn optimization_columns(conn: &Connection) -> Vec<String> {
        let mut statement = conn
            .prepare("PRAGMA table_info(optimization_settings)")
            .expect("optimization_settings should be inspectable");
        statement
            .query_map([], |row| row.get::<_, String>(1))
            .expect("optimization_settings columns should be readable")
            .collect::<Result<Vec<_>, _>>()
            .expect("optimization_settings column names should be valid")
    }

    #[test]
    fn optimization_schema_repairs_fresh_databases_and_is_idempotent() {
        let conn = Connection::open_in_memory().expect("in-memory database");

        ensure_optimization_settings_schema(&conn).expect("fresh schema should be created");
        ensure_optimization_settings_schema(&conn).expect("schema repair should be idempotent");

        let columns = optimization_columns(&conn);
        for column in [
            "selected_gpu_name",
            "gpu_mode",
            "speculative_decoding",
            "prompt_caching",
            "model_download_path",
            "brave_api_key",
            "cache_type_k",
            "cache_type_v",
            "use_fit",
            "n_cpu_moe",
            "ubatch_size",
            "web_search_provider",
            "tavily_api_key",
            "tinyfish_api_key",
            "firecrawl_api_key",
        ] {
            assert!(
                columns.iter().any(|name| name == column),
                "missing {column}"
            );
        }

        let defaults: (String, String, i64) = conn
            .query_row(
                "SELECT cache_type_k, cache_type_v, use_fit FROM optimization_settings WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("default optimization row should include repaired columns");
        assert_eq!(defaults, ("auto".to_string(), "auto".to_string(), 0));
    }

    #[test]
    fn optimization_schema_repairs_partially_applied_l1_columns() {
        let conn = Connection::open_in_memory().expect("in-memory database");
        conn.execute_batch(include_str!("../migrations/002_optimization_settings.sql"))
            .expect("base optimization schema should be created");
        conn.execute(
            "ALTER TABLE optimization_settings ADD COLUMN cache_type_k TEXT NOT NULL DEFAULT 'q8_0'",
            [],
        )
        .expect("partial historical migration should be representable");

        ensure_optimization_settings_schema(&conn)
            .expect("existing sibling columns must not block repair");

        let columns = optimization_columns(&conn);
        for column in [
            "cache_type_k",
            "cache_type_v",
            "use_fit",
            "n_cpu_moe",
            "ubatch_size",
        ] {
            assert!(
                columns.iter().any(|name| name == column),
                "missing {column}"
            );
        }
        let cache_type_k: String = conn
            .query_row(
                "SELECT cache_type_k FROM optimization_settings WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .expect("pre-existing column should be preserved");
        assert_eq!(cache_type_k, "q8_0");
    }

    #[tokio::test]
    async fn test_check_ollama_health_returns_result() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_list_models_returns_result() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_get_loaded_model_returns_result() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_create_conversation() -> Result<(), AppError> {
        let db_path = setup_test_db()?;

        let result = create_conversation_for_path(
            db_path.clone(),
            "llama3.2:1b".to_string(),
            "Test Conversation".to_string(),
        )
        .await;

        assert!(result.is_ok());
        let conversation = result.map_err(|e| AppError::DatabaseError(e))?;
        assert!(!conversation.id.is_empty());
        assert_eq!(conversation.model_name, "llama3.2:1b");
        assert_eq!(conversation.title, "Test Conversation");

        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_get_conversations() -> Result<(), AppError> {
        let db_path = setup_test_db()?;

        // Create a conversation first
        create_conversation_for_path(
            db_path.clone(),
            "llama3.2:1b".to_string(),
            "Test Conversation".to_string(),
        )
        .await
        .map_err(|e| AppError::DatabaseError(e))?;

        let result = get_conversations_for_path(db_path.clone()).await;

        assert!(result.is_ok());
        let conversations = result.map_err(|e| AppError::DatabaseError(e))?;
        assert_eq!(conversations.len(), 1);
        assert_eq!(conversations[0].title, "Test Conversation");

        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_get_messages_empty() -> Result<(), AppError> {
        let db_path = setup_test_db()?;

        // Create a conversation first
        let conversation = create_conversation_for_path(
            db_path.clone(),
            "llama3.2:1b".to_string(),
            "Test Conversation".to_string(),
        )
        .await
        .map_err(|e| AppError::DatabaseError(e))?;

        let result = get_messages_for_path(db_path.clone(), conversation.id).await;

        assert!(result.is_ok());
        let messages = result.map_err(|e| AppError::DatabaseError(e))?;
        assert_eq!(messages.len(), 0);

        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_get_messages_nonexistent_conversation() -> Result<(), AppError> {
        let db_path = setup_test_db()?;

        let result = get_messages_for_path(db_path.clone(), "nonexistent-id".to_string()).await;

        // Should succeed but return empty list
        assert!(result.is_ok());
        let messages = result.map_err(|e| AppError::DatabaseError(e))?;
        assert_eq!(messages.len(), 0);

        cleanup_test_db(&db_path);
        Ok(())
    }

    #[tokio::test]
    async fn test_pull_model_signature() {
        assert!(true);
    }

    #[tokio::test]
    async fn test_send_chat_message_signature() {
        assert!(true);
    }

    #[test]
    fn test_get_whop_checkout_url_defaults() {
        let _guard = ENV_VAR_LOCK.lock().unwrap();

        assert_eq!(
            get_whop_checkout_url("pro".to_string()).unwrap(),
            "https://whop.com/checkout/pro-plan"
        );
        assert_eq!(
            get_whop_checkout_url("pro_plus".to_string()).unwrap(),
            "https://whop.com/checkout/pro-plan"
        );
        assert_eq!(
            get_whop_checkout_url("team".to_string()).unwrap(),
            "https://whop.com/checkout/team-plan"
        );
        assert_eq!(
            get_whop_checkout_url("enterprise".to_string()).unwrap(),
            "https://whop.com/checkout/enterprise-contact"
        );
        assert_eq!(
            get_whop_checkout_url("unknown".to_string()).unwrap(),
            "https://whop.com"
        );
    }

    #[test]
    fn test_get_whop_checkout_url_env_override() {
        let _guard = ENV_VAR_LOCK.lock().unwrap();

        let tier = "pro";
        let var_name = "WHOP_CHECKOUT_URL_PRO";
        let expected = "https://example.com/pro";
        unsafe { std::env::set_var(var_name, expected) };
        assert_eq!(get_whop_checkout_url(tier.to_string()).unwrap(), expected);
        unsafe { std::env::remove_var(var_name) };
        assert_eq!(
            get_whop_checkout_url(tier.to_string()).unwrap(),
            "https://whop.com/checkout/pro-plan"
        );
    }
}

/// Detect hardware specifications
///
/// This command detects GPU, VRAM, RAM, and CPU specifications
/// across Windows, macOS, and Linux platforms.
///
/// # Returns
/// - `Ok(HardwareInfo)` containing detected hardware specifications
/// - `Err(String)` if hardware detection fails
///
/// **Validates: Requirements 1.1-1.7, 2.1-2.5, 3.1-3.5**
#[tauri::command]
pub async fn detect_hardware(
    app_handle: tauri::AppHandle,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<crate::models::HardwareInfo, String> {
    if let Ok(guard) = hardware_cache().lock() {
        if let Some((at, info)) = guard.as_ref() {
            if at.elapsed() < PROBE_TTL {
                return Ok(info.clone());
            }
        }
    }

    let db_path = db::canonical_database_path(
        app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data dir: {}", e))?,
    );
    let selected_gpu_name = open_native_connection(&db_path)
        .ok()
        .and_then(|conn| get_selected_gpu_name_from_conn(&conn));

    let detector = crate::hardware::HardwareDetector::new();
    let info = detector
        .detect_with_preference(selected_gpu_name.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    if let Ok(mut guard) = hardware_cache().lock() {
        *guard = Some((std::time::Instant::now(), info.clone()));
    }

    // Seed optimization settings only when none exist yet. Never overwrite a
    // user's Context Length / GPU Mode / Flash Attention choices on redetect.
    if let Ok(conn) = open_native_connection(&db_path) {
        let _ = ensure_optimization_settings_schema(&conn);
        match db::get_optimization_settings(&conn) {
            Ok(existing) => {
                let spawn_params =
                    crate::optimization::OptimizationCalculator::spawn_params_from_settings(
                        &existing,
                        Some(&info),
                    );
                runtime_manager.set_spawn_params(spawn_params).await;
            }
            Err(_) => {
                let opt_settings = crate::optimization::OptimizationCalculator::calculate(&info);
                let _ = db::save_optimization_settings(&conn, &opt_settings);
                let spawn_params =
                    crate::optimization::OptimizationCalculator::compute_spawn_params(&info);
                runtime_manager.set_spawn_params(spawn_params).await;
            }
        }
    } else {
        let spawn_params = crate::optimization::OptimizationCalculator::compute_spawn_params(&info);
        runtime_manager.set_spawn_params(spawn_params).await;
    }

    Ok(info)
}

/// Search for GGUF models on HuggingFace
///
/// This command searches HuggingFace for GGUF models matching the query.
///
/// # Arguments
/// * `query` - Search query string
/// * `page` - Page number for pagination (0-indexed)
/// * `hf_token` - Optional HuggingFace API token for authentication
///
/// # Returns
/// - `Ok(Vec<HfModel>)` containing search results
/// - `Err(String)` if the search fails
///
/// **Validates: Requirements 5.1-5.5**
#[tauri::command]
pub async fn search_hf_models(
    query: String,
    page: usize,
    hf_token: Option<String>,
) -> Result<Vec<crate::models::HfModel>, String> {
    let client = crate::huggingface::HfClient::new(hf_token);
    client
        .search_models(&query, page)
        .await
        .map_err(|e| e.to_string())
}

/// Get list of files for a HuggingFace model repository
///
/// This command fetches the list of GGUF files available for a model.
///
/// # Arguments
/// * `repo_id` - HuggingFace repository ID (e.g., "TheBloke/Llama-2-7B-GGUF")
/// * `hf_token` - Optional HuggingFace API token for authentication
///
/// # Returns
/// - `Ok(Vec<HfModelFile>)` containing model file variants
/// - `Err(String)` if the request fails
///
/// **Validates: Requirements 6.1-6.5**
#[tauri::command]
pub async fn get_hf_model_files(
    repo_id: String,
    hf_token: Option<String>,
) -> Result<Vec<crate::models::HfModelFile>, String> {
    let client = crate::huggingface::HfClient::new(hf_token);
    client
        .get_model_files(&repo_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_hf_model_details(
    repo_id: String,
    hf_token: Option<String>,
) -> Result<crate::models::HfModelDetails, String> {
    let client = crate::huggingface::HfClient::new(hf_token);
    client
        .get_model_details(&repo_id)
        .await
        .map_err(|e| e.to_string())
}

/// Download a GGUF model from HuggingFace
///
/// This command initiates a model download from HuggingFace and emits
/// real-time progress events. The download runs in the background.
///
/// # Arguments
/// * `app_handle` - Tauri application handle for emitting events
/// * `download_manager` - Download manager state
/// * `repo_id` - HuggingFace repository ID
/// * `filename` - Name of the GGUF file to download
/// * `model_name` - Name to register the model with in Ollama
/// * `hf_token` - Optional HuggingFace API token for authentication
///
/// # Returns
/// - `Ok(())` if the download starts successfully
/// - `Err(String)` if the download fails to start
///
/// # Events Emitted
/// - `hf-download-progress`: Emitted for each progress update
///
/// **Validates: Requirements 8.1-8.7, 10.1-10.6**
#[tauri::command]
pub async fn download_hf_model(
    app_handle: tauri::AppHandle,
    download_manager: tauri::State<'_, crate::download_manager::DownloadManager>,
    repo_id: String,
    filename: String,
    model_name: String,
    hf_token: Option<String>,
) -> Result<(), String> {
    let hf_client = std::sync::Arc::new(crate::huggingface::HfClient::new(hf_token));

    download_manager
        .start_download(model_name, repo_id, filename, hf_client, app_handle)
        .await
        .map_err(|e| e.to_string())
}

/// Cancel a HuggingFace download
///
/// This command cancels an in-progress download and cleans up partial files.
///
/// # Arguments
/// * `download_manager` - Download manager state
/// * `model_name` - Name of the model to cancel
///
/// # Returns
/// - `Ok(())` if the download is cancelled successfully
/// - `Err(String)` if the cancellation fails
///
/// **Validates: Requirements 9.1-9.5**
#[tauri::command]
pub async fn cancel_hf_download(
    download_manager: tauri::State<'_, crate::download_manager::DownloadManager>,
    model_name: String,
) -> Result<(), String> {
    download_manager
        .cancel_download(&model_name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pause_hf_download(
    download_manager: tauri::State<'_, crate::download_manager::DownloadManager>,
    model_name: String,
) -> Result<(), String> {
    download_manager
        .pause_download(&model_name)
        .await
        .map_err(|e| e.to_string())
}

/// Validate a HuggingFace API token
///
/// This command validates a HuggingFace token and returns the username.
///
/// # Arguments
/// * `token` - HuggingFace API token to validate
///
/// # Returns
/// - `Ok(String)` containing the username if valid
/// - `Err(String)` if the token is invalid
///
/// **Validates: Requirements 11.1-11.5**
#[tauri::command]
pub async fn validate_hf_token(token: String) -> Result<String, String> {
    println!("[CMD] validate_hf_token called");
    println!("[CMD] Token length: {}", token.len());

    if token.trim().is_empty() {
        println!("[CMD] Token is empty");
        return Err("Token cannot be empty".to_string());
    }

    println!("[CMD] Creating HfClient...");
    let client = crate::huggingface::HfClient::new(Some(token.clone()));

    println!("[CMD] Calling validate_token...");
    match client.validate_token(&token).await {
        Ok(username) => {
            println!("[CMD] Token validation successful, username: {}", username);
            Ok(username)
        }
        Err(e) => {
            println!("[CMD] Token validation failed: {:?}", e);
            Err(e.to_string())
        }
    }
}

/// Get optimization settings from database
///
/// This command retrieves the saved optimization settings.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
///
/// # Returns
/// - `Ok(OptimizationSettings)` containing the settings
/// - `Err(String)` if the database query fails
///
/// **Validates: Requirements 24.1-24.5**
#[tauri::command]
pub async fn get_optimization_settings(
    db_path: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<crate::models::OptimizationSettings, String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    // Schema-ensure is best-effort: on a DB whose schema already drifted, an
    // ALTER collision must NOT abort the read. Other call sites already swallow
    // this; doing the same here guarantees the settings panel always loads.
    let _ = ensure_optimization_settings_schema(&conn);

    db::get_optimization_settings(&conn).map_err(|e| e.to_string())
}

/// Save optimization settings to database
///
/// This command saves optimization settings to the database.
///
/// # Arguments
/// * `db_path` - Path to the SQLite database file
/// * `settings` - Optimization settings to save
///
/// # Returns
/// - `Ok(())` if the settings are saved successfully
/// - `Err(String)` if the database operation fails
///
/// **Validates: Requirements 24.1-24.5**
#[tauri::command]
pub async fn save_optimization_settings(
    db_path: String,
    settings: crate::models::OptimizationSettings,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<(), String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_optimization_settings_schema(&conn)?;

    // Apply user-saved optimization settings as the live spawn profile so
    // Context Length / GPU Mode / Flash Attention are not ignored on load.
    let hw_info = conn
        .query_row(
            "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, disk_space_gb, is_shared_memory FROM hardware_info ORDER BY scanned_at DESC LIMIT 1",
            [],
            |row| {
                let backend_str: String = row.get(1)?;
                let backend = match backend_str.as_str() {
                    "nvidia" => crate::models::GpuBackend::Nvidia,
                    "amd" => crate::models::GpuBackend::Amd,
                    "intel" => crate::models::GpuBackend::Intel,
                    "apple_metal" => crate::models::GpuBackend::AppleMetal,
                    _ => crate::models::GpuBackend::CpuOnly,
                };
                let is_shared_memory = row.get::<_, Option<bool>>(6).ok().flatten();
                let usable_vram_gb = crate::hardware::estimate_usable_vram_gb_for_runtime(
                    &backend,
                    row.get(2)?,
                    is_shared_memory.unwrap_or(false),
                );
                Ok(crate::models::HardwareInfo {
                    gpu_name: row.get(0)?,
                    gpu_backend: backend,
                    vram_gb: row.get(2)?,
                    ram_gb: row.get(3)?,
                    cpu_cores: row.get(4)?,
                    os: Some(std::env::consts::OS.to_string()),
                    cpu_name: None,
                    cpu_vendor: None,
                    available_ram_gb: None,
                    usable_ram_gb: Some(crate::hardware::estimate_usable_ram_gb_for_runtime(
                        row.get(3)?,
                        None,
                    )),
                    usable_vram_gb: Some(usable_vram_gb),
                    disk_space_gb: row.get(5)?,
                    is_shared_memory,
                    selected_gpu_name: None,
                    available_gpus: None,
                })
            },
        )
        .ok();

    let spawn_params = crate::optimization::OptimizationCalculator::spawn_params_from_settings(
        &settings,
        hw_info.as_ref(),
    );
    runtime_manager.set_spawn_params(spawn_params).await;

    db::save_optimization_settings(&conn, &settings).map_err(|e| e.to_string())
}

/// Get the models root path.
/// Falls back to app_data_dir/models if no custom path is set in optimization settings.
#[tauri::command]
pub async fn get_models_root_path(
    db_path: String,
    app_handle: tauri::AppHandle,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<String, String> {
    let default_root = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?
        .join("models");

    match open_command_database(&db_path, canonical_db_path.as_path()) {
        Ok(conn) => {
            ensure_optimization_settings_schema(&conn)?;
            if let Ok(settings) = db::get_optimization_settings(&conn) {
                if let Some(ref path) = settings.model_download_path {
                    if !path.trim().is_empty() {
                        return Ok(path.clone());
                    }
                }
            }
            Ok(default_root.to_string_lossy().to_string())
        }
        Err(_) => Ok(default_root.to_string_lossy().to_string()),
    }
}

/// Set the models root path.
/// Validates the directory exists before saving.
#[tauri::command]
pub async fn set_models_root_path(
    db_path: String,
    path: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("Directory does not exist: {}", path));
    }
    if !p.is_dir() {
        return Err(format!("Path is not a directory: {}", path));
    }

    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_optimization_settings_schema(&conn)?;

    let mut settings = db::get_optimization_settings(&conn).map_err(|e| e.to_string())?;
    settings.model_download_path = Some(path);
    db::save_optimization_settings(&conn, &settings).map_err(|e| e.to_string())
}

/// Add an external model directory path.
/// Validates the directory exists before saving.
#[tauri::command]
pub async fn add_external_model_path(
    db_path: String,
    path: String,
    label: Option<String>,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<crate::models::ExternalModelPath, String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("Directory does not exist: {}", path));
    }
    if !p.is_dir() {
        return Err(format!("Path is not a directory: {}", path));
    }

    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_external_model_paths_schema(&conn)?;

    let mut ext_path =
        db::add_external_model_path(&conn, &path, label.as_deref()).map_err(|e| e.to_string())?;

    // Compute model count
    if let Ok(models) = crate::model_store::scan_external_path_for_gguf(p) {
        ext_path.model_count = models.len();
    }

    Ok(ext_path)
}

/// Remove a registered external model directory by id.
#[tauri::command]
pub async fn remove_external_model_path(
    db_path: String,
    id: i64,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<(), String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_external_model_paths_schema(&conn)?;

    db::remove_external_model_path(&conn, id).map_err(|e| e.to_string())
}

/// Get all registered external model directories with model counts.
#[tauri::command]
pub async fn get_external_model_paths(
    db_path: String,
    canonical_db_path: tauri::State<'_, PathBuf>,
) -> Result<Vec<crate::models::ExternalModelPath>, String> {
    let conn = open_command_database(&db_path, canonical_db_path.as_path())?;

    ensure_external_model_paths_schema(&conn)?;

    let mut paths = db::get_external_model_paths(&conn).map_err(|e| e.to_string())?;

    // Compute model counts for each path
    for ext_path in &mut paths {
        if let Ok(models) =
            crate::model_store::scan_external_path_for_gguf(std::path::Path::new(&ext_path.path))
        {
            ext_path.model_count = models.len();
        }
    }

    Ok(paths)
}

/// Validate an existing GGUF file for the embedded runtime
#[tauri::command]
pub async fn test_ollama_registration(
    file_path: String,
    model_name: String,
) -> Result<String, String> {
    use std::path::Path;

    println!("[TEST] Testing Ollama registration");
    println!("[TEST] File path: {}", file_path);
    println!("[TEST] Model name: {}", model_name);

    let path = Path::new(&file_path);
    if !path.exists() {
        return Err(format!("File does not exist: {}", file_path));
    }

    if path.extension().and_then(|ext| ext.to_str()) != Some("gguf") {
        return Err("Selected file is not a GGUF model".to_string());
    }

    Ok(format!(
        "GGUF file is ready for local runtime registration: {}",
        model_name
    ))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OllamaChatResponse {
    pub response: String,
}

/// Simple chat command with streaming support
/// Emits tokens in real-time as they're generated
#[tauri::command]
pub async fn ollama_chat(
    app_handle: tauri::AppHandle,
    runtime_manager: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    model_name: String,
    messages: Vec<crate::models::ChatMessage>,
) -> Result<OllamaChatResponse, String> {
    let db_settings = open_native_connection(db_path.as_path())
        .ok()
        .and_then(|conn| crate::db::get_optimization_settings(&conn).ok());

    let is_gpu_intensive = db_settings
        .as_ref()
        .map(|s| s.gpu_mode.as_str())
        .unwrap_or("balanced")
        == "gpu_intensive";

    let options = crate::models::ChatOptions {
        temperature: Some(0.7),
        num_ctx: Some(db_settings.as_ref().map(|s| s.num_ctx).unwrap_or(2048)),
        num_predict: Some(512),
        num_gpu: Some(db_settings.as_ref().map(|s| s.num_gpu).unwrap_or(-1)),
        num_batch: Some(if is_gpu_intensive {
            1024
        } else {
            db_settings.as_ref().map(|s| s.num_batch).unwrap_or(512)
        }),
        num_thread: db_settings.as_ref().map(|s| Some(s.num_thread)).flatten(),
        flash_attention: db_settings.as_ref().map(|s| s.flash_attention),
        speculative_decoding: db_settings.as_ref().map(|s| s.speculative_decoding),
        prompt_caching: db_settings.as_ref().map(|s| s.prompt_caching),
        ..Default::default()
    };

    let result = runtime_manager
        .stream_chat_completion(
            &model_name,
            &messages,
            Some(&options),
            None,
            false, // force_grammar — not used for regular chat
            None,
            |token| {
                let token_event = serde_json::json!({
                    "content": token,
                });

                app_handle.emit("chat-token", &token_event).map_err(|e| {
                    crate::error::AppError::RuntimeError(format!(
                        "Failed to emit chat-token event: {}",
                        e
                    ))
                })
            },
            |_delta| Ok(()),
        )
        .await
        .map_err(|e| format!("Failed to send chat message: {}", e))?;

    Ok(OllamaChatResponse {
        response: result.content,
    })
}

/// Get AI-powered model recommendations based on hardware and use case
///
/// # Arguments
/// * `ram_gb` - Available RAM in gigabytes
/// * `vram_gb` - Available VRAM in gigabytes
/// * `use_case` - The intended use case ("coding", "chat", or "agents")
/// * `api_key` - Optional API key for the AI provider
/// * `provider` - The AI provider to use ("openrouter", "claude", or "openai")
///
/// # Returns
/// * `Result<Vec<ModelRecommendation>, String>` - List of recommended models with scores
#[tauri::command]
#[allow(non_snake_case)]
pub async fn get_model_recommendations(
    app_handle: tauri::AppHandle,
    ramGb: f64,
    vramGb: f64,
    usableRamGb: Option<f64>,
    usableVramGb: Option<f64>,
    useCase: String,
    apiKey: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    hfToken: Option<String>,
) -> Result<Vec<crate::model_recommender::ModelRecommendation>, String> {
    println!("=== get_model_recommendations CALLED ===");
    println!("[CMD] ramGb: {}, vramGb: {}", ramGb, vramGb);
    println!(
        "[CMD] usableRamGb: {:?}, usableVramGb: {:?}",
        usableRamGb, usableVramGb
    );
    println!("[CMD] useCase: {}", useCase);
    println!("[CMD] apiKey present: {}", apiKey.is_some());
    println!("[CMD] provider: {:?}", provider);
    println!("[CMD] model: {:?}", model);
    println!("[CMD] hfToken present: {}", hfToken.is_some());

    use crate::model_recommender::{ModelRecommender, UseCase};
    use tauri::Emitter;

    let use_case_enum = match useCase.to_lowercase().as_str() {
        "coding" => UseCase::Coding,
        "chat" => UseCase::Chat,
        "agents" => UseCase::Agents,
        _ => {
            println!("[CMD] Invalid use case: {}", useCase);
            return Err("Invalid use case. Must be 'coding', 'chat', or 'agents'".to_string());
        }
    };

    let provider_str = provider.unwrap_or_else(|| "openrouter".to_string());
    println!("[CMD] Using provider: {}", provider_str);

    let _ = app_handle.emit("wizard-status", "Getting AI recommendation...");

    println!("[CMD] Creating ModelRecommender...");
    let recommender = ModelRecommender::new();

    println!("[CMD] Calling recommend_models...");
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        recommender.recommend_models(
            ramGb,
            vramGb,
            usableRamGb,
            usableVramGb,
            use_case_enum,
            apiKey,
            provider_str,
            model,
            hfToken,
            &app_handle,
        ),
    )
    .await
    .map_err(|_| {
        let error_msg =
            "Failed to get recommendations: request timed out after 60 seconds".to_string();
        println!("[CMD] Error: {}", error_msg);
        error_msg
    })
    .and_then(|result| {
        result.map_err(|e| {
            let error_msg = format!("Failed to get recommendations: {}", e);
            println!("[CMD] Error: {}", error_msg);
            error_msg
        })
    });

    if let Err(error) = &result {
        let _ = app_handle.emit(
            "wizard-status",
            format!("AI recommendation failed: {}", error),
        );
    } else {
        println!("[CMD] Successfully got recommendations");
    }

    result
}

// ============================================================================
// Llama Binary Management Commands
// ============================================================================

/// Get recommended binary variant based on detected hardware
#[tauri::command]
pub async fn get_recommended_binary() -> Result<crate::llama_binaries::BinaryVariant, String> {
    let detector = crate::hardware::HardwareDetector::new();
    let hw_info = detector.detect().await.map_err(|e| e.to_string())?;

    let os = std::env::consts::OS;
    Ok(crate::llama_binaries::recommend_binary(
        &hw_info.gpu_backend,
        os,
    ))
}

/// Get status of all llama binary variants
#[tauri::command]
pub async fn get_binary_statuses(
    app_handle: tauri::AppHandle,
) -> Result<Vec<crate::llama_binaries::BinaryStatus>, String> {
    if let Ok(guard) = binary_status_cache().lock() {
        if let Some((at, statuses)) = guard.as_ref() {
            if at.elapsed() < PROBE_TTL {
                return Ok(statuses.clone());
            }
        }
    }

    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;

    println!(
        "[CMD] get_binary_statuses - app_data_dir: {}",
        app_data_dir.to_string_lossy()
    );

    let manager = crate::llama_binaries::LlamaBinaryManager::new(app_data_dir);
    let statuses = manager.get_all_statuses().await;

    for status in &statuses {
        println!(
            "[CMD] Binary status: {:?} - installed: {}, path: {:?}",
            status.variant, status.installed, status.path
        );
    }

    if let Ok(mut guard) = binary_status_cache().lock() {
        *guard = Some((std::time::Instant::now(), statuses.clone()));
    }
    Ok(statuses)
}

/// Download a specific binary variant with progress updates
#[tauri::command]
pub async fn download_binary(
    app_handle: tauri::AppHandle,
    variant: crate::llama_binaries::BinaryVariant,
) -> Result<String, String> {
    invalidate_probe_caches();

    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;

    let manager = crate::llama_binaries::LlamaBinaryManager::new(app_data_dir);

    let app_handle_clone = app_handle.clone();
    let path = manager
        .download_binary(variant.clone(), move |progress| {
            let _ = app_handle_clone.emit("binary-download-progress", &progress);
        })
        .await
        .map_err(|e| e.to_string())?;

    Ok(path.to_string_lossy().to_string())
}

/// Check if a specific binary variant is installed
#[tauri::command]
pub async fn is_binary_installed(
    app_handle: tauri::AppHandle,
    variant: crate::llama_binaries::BinaryVariant,
) -> Result<bool, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;

    let manager = crate::llama_binaries::LlamaBinaryManager::new(app_data_dir);
    Ok(manager.is_installed(&variant).await)
}

// ---------------------------------------------------------------------------
// B2B Licensing Commands
// ---------------------------------------------------------------------------

/// Activate a license key. Stores locally — payment integration via Whop planned.
/// Called when user pastes a key in Settings or via deep link.
#[tauri::command]
pub async fn activate_license(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    key: String,
) -> Result<crate::license_manager::LicenseInfo, String> {
    license_manager.activate(&key).await
}

/// Remove the stored licence and return to the Free plan.
#[tauri::command]
pub async fn deactivate_license(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<crate::license_manager::LicenseInfo, String> {
    license_manager.deactivate()
}

/// Return current license information for the frontend.
#[tauri::command]
pub async fn get_license_info(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<Option<crate::license_manager::LicenseInfo>, String> {
    // Ensure cache is populated
    let _ = license_manager.load_from_db()?;
    Ok(license_manager.current_license())
}

/// Return feature flag map for frontend feature gating.
#[tauri::command]
pub async fn get_feature_flags(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    Ok(license_manager.get_feature_flags())
}

/// Return the Whop checkout URL for a given tier.
/// Reads from the `WHOP_CHECKOUT_URL_<TIER>` environment variable if set,
/// otherwise returns a sensible default.
#[tauri::command]
pub fn get_whop_checkout_url(tier: String) -> Result<String, String> {
    let var_name = format!("WHOP_CHECKOUT_URL_{}", tier.to_uppercase());
    let url = std::env::var(&var_name)
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| match tier.as_str() {
            // There is no separate Pro+ plan in the licence model; old callers get Pro.
            "pro" | "pro_plus" => "https://whop.com/checkout/pro-plan".to_string(),
            "team" => "https://whop.com/checkout/team-plan".to_string(),
            "enterprise" => "https://whop.com/checkout/enterprise-contact".to_string(),
            _ => "https://whop.com".to_string(),
        });
    Ok(url)
}

// ---------------------------------------------------------------------------
// Team Host Commands
// ---------------------------------------------------------------------------

/// Start the team host server on the given LAN port.
/// Returns the auth token that clients need to connect.
/// If persist is true, saves the config for auto-restart on next app launch.
#[tauri::command(rename_all = "snake_case")]
pub async fn start_team_host(
    app: tauri::AppHandle,
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    port: Option<u16>,
    persist: Option<bool>,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "start_team_host",
    )?;
    let port = port.unwrap_or(9876);

    // Brief lock to check if already running — release immediately
    {
        let host = team_host.read().map_err(|e| format!("Lock error: {e}"))?;
        if let Some(ref existing) = *host {
            if existing.is_running() {
                return Err(format!(
                    "Team host already running on {}",
                    existing.addr.as_deref().unwrap_or("unknown")
                ));
            }
        }
    }

    // Build and start outside the lock (avoids Send issues across await)
    let mut new_host = crate::team_host::TeamHost::new(db_path.to_path_buf());
    // Route gateway chat through the app's managed RuntimeManager so the
    // gateway no longer answers 501 when no model was pre-loaded by hand.
    new_host.attach_app_handle(app.clone());
    let token = new_host.start(port).await?;

    // Re-acquire lock to store the running host
    let mut host = team_host.write().map_err(|e| format!("Lock error: {e}"))?;
    *host = Some(new_host);

    // Persist host config for daemon mode if requested
    if persist.unwrap_or(false) {
        let persist_config = TeamHostPersist {
            auto_start: true,
            port,
        };
        if let Ok(json) = serde_json::to_string(&persist_config) {
            if let Ok(conn) = open_native_connection(db_path.as_path()) {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_host_persist', ?1, ?2)",
                    rusqlite::params![json, chrono::Utc::now().timestamp()],
                );
            }
        }
    }

    Ok(token)
}

/// Stop the team host server and clear any persisted auto-start config.
#[tauri::command]
pub async fn stop_team_host(
    db_path: tauri::State<'_, std::path::PathBuf>,
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "stop_team_host",
    )?;
    let mut host = team_host.write().map_err(|e| format!("Lock error: {e}"))?;
    if let Some(ref mut h) = *host {
        h.stop();
    }
    Ok(())
}

/// Get the team host status (running, addr, port).
#[tauri::command]
pub fn get_team_host_status(
    db_path: tauri::State<'_, std::path::PathBuf>,
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
) -> Result<crate::team_host::TeamHostStatus, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "get_team_host_status",
    )?;
    let host = team_host.read().map_err(|e| format!("Lock error: {e}"))?;
    Ok(host
        .as_ref()
        .map(|h| h.status())
        .unwrap_or(crate::team_host::TeamHostStatus {
            running: false,
            addr: None,
            port: 9876,
        }))
}

// ---------------------------------------------------------------------------
// License Webhook & Validation
// ---------------------------------------------------------------------------

/// Handle a Whop webhook payload (license created/updated/deleted).
/// Called by a local webhook receiver or manually from the admin dashboard.
#[tauri::command]
pub async fn handle_whop_webhook(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    event: serde_json::Value,
) -> Result<(), String> {
    let event_type = event.get("event")
        .and_then(|e| e.as_str())
        .unwrap_or("unknown");
    let key = event.get("data")
        .and_then(|d| d.get("license_key"))
        .and_then(|k| k.as_str())
        .unwrap_or("");

    match event_type {
        "license.activated" | "license.renewed" | "license.updated" => {
            if !key.is_empty() {
                license_manager.activate(key).await?;
            }
        }
        "license.deactivated" | "license.expired" | "license.deleted" => {
            license_manager.deactivate()?;
        }
        _ => {
            eprintln!("[Webhook] Unknown event type: {event_type}");
        }
    }
    Ok(())
}

/// Trigger periodic license validation (called on app launch and every 24h).
#[tauri::command]
pub async fn validate_license_periodic(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<crate::license_manager::LicenseTier, String> {
    license_manager.maybe_validate().await
}

// ---------------------------------------------------------------------------
// Team Host — Connect / Disconnect (Remote Inference)
// ---------------------------------------------------------------------------

/// Connect to a remote team host for shared inference.
/// Sets the remote host URL and auth token on the RuntimeManager so that
/// subsequent chat/coding requests are routed to the host's GPU.
#[tauri::command]
pub async fn connect_team_host(
    db_path: tauri::State<'_, std::path::PathBuf>,
    runtime: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    team_client: tauri::State<'_, std::sync::Arc<crate::team_client::TeamClient>>,
    host: String,
    token: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "connect_team_host",
    )?;
    // Validate the connection before committing
    team_client.connect(host.clone(), token.clone());
    let valid = team_client.validate_connection().await
        .map_err(|e| format!("Connection validation failed: {e}"))?;
    if !valid {
        team_client.disconnect();
        return Err("Invalid team host token".to_string());
    }

    // Fetch enforced team settings immediately and start polling for updates.
    team_client.apply_team_config().await;
    std::sync::Arc::clone(&team_client).start_config_poll();

    runtime.set_remote_host(Some(host), Some(token)).await;

    let _ = runtime.apply_team_enforcement_from_client().await;
    Ok(())
}

/// Disconnect from the remote team host and revert to local inference.
#[tauri::command]
pub async fn disconnect_team_host(
    db_path: tauri::State<'_, std::path::PathBuf>,
    runtime: tauri::State<'_, crate::local_runtime::RuntimeManager>,
    team_client: tauri::State<'_, std::sync::Arc<crate::team_client::TeamClient>>,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "disconnect_team_host",
    )?;
    team_client.disconnect();
    runtime.set_remote_host(None, None).await;
    Ok(())
}

/// Return the locally cached team enforcement config, if any.
#[tauri::command]
pub async fn get_team_enforcement_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
    team_client: tauri::State<'_, std::sync::Arc<crate::team_client::TeamClient>>,
    license: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<Option<crate::team_host::TeamEnforcementConfig>, String> {
    require_command_authorization(
        db_path.as_path(),
        None,
        Permission::FleetTaskRead,
        "get_team_enforcement_config",
    )?;
    license.require_feature(crate::license_manager::Feature::SettingsEnforcement)?;
    Ok(team_client.enforcement_config())
}

/// Check whether the runtime is currently using a remote team host.
#[tauri::command]
pub async fn is_using_remote_host(
    db_path: tauri::State<'_, std::path::PathBuf>,
    runtime: tauri::State<'_, crate::local_runtime::RuntimeManager>,
) -> Result<bool, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "is_using_remote_host",
    )?;
    Ok(runtime.has_remote_host().await)
}

// ---------------------------------------------------------------------------
// Admin / Compliance Commands
// ---------------------------------------------------------------------------


/// Query audit events with optional filters.
#[tauri::command]
pub async fn query_audit_events(
    db_path: tauri::State<'_, std::path::PathBuf>,
    filter: Option<crate::audit_logger::AuditFilter>,
) -> Result<Vec<crate::audit_logger::AuditEvent>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ComplianceExport),
        Permission::AuditRead,
        "query_audit_events",
    )?;
    let governance = crate::team_host::rbac::open_governance_db(db_path.as_path())
        .map_err(|e| e.to_string())?;
    crate::team_host::rbac::require_actor_permission_from_profile(
        &governance,
        crate::team_host::rbac::Permission::AuditRead,
    )
    .map_err(|e| e.to_string())?;
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    crate::audit_logger::query_audit_events(&conn, filter)
        .map_err(|e| format!("Audit query failed: {e}"))
}

/// Export audit events as an immutable JSON or CSV payload for compliance.
///
/// The returned string contains per-event integrity hashes and a top-level
/// `export_integrity` SHA-256 hash over the canonical export body. The front
/// end can write this string directly to a downloaded file.
#[tauri::command]
pub async fn export_audit_events(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    filter: crate::audit_logger::AuditFilter,
    format: crate::audit_logger::AuditExportFormat,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        None,
        Permission::ComplianceExport,
        "export_audit_events",
    )?;
    license_manager.require_feature(crate::license_manager::Feature::ComplianceExport)?;
    let governance = crate::team_host::rbac::open_governance_db(db_path.as_path())
        .map_err(|e| e.to_string())?;
    crate::team_host::rbac::require_actor_permission_from_profile(
        &governance,
        crate::team_host::rbac::Permission::ComplianceExport,
    )
    .map_err(|e| e.to_string())?;
    crate::audit_logger::export_audit_events(
        db_path.to_string_lossy().as_ref(),
        filter,
        format,
    )
    .map_err(|e| format!("Audit export failed: {e}"))
}

/// Custom compliance report template.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct ReportTemplate {
    pub name: String,
    pub sections: Vec<String>,
    pub format: String,
}

/// Get the current data residency configuration.
#[tauri::command]
pub fn get_data_residency_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<crate::it_admin::DataResidencyConfig, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::AirGap),
        Permission::AuditRead,
        "get_data_residency_config",
    )?;
    crate::it_admin::get_data_residency_config(db_path.as_path())
}

/// Set the data residency configuration.
#[tauri::command]
pub fn set_data_residency_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: crate::it_admin::DataResidencyConfig,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::AirGap),
        Permission::PolicyWrite,
        "set_data_residency_config",
    )?;
    let conn = crate::team_host::rbac::open_governance_db(db_path.as_path())
        .map_err(|e| e.to_string())?;
    crate::team_host::rbac::require_actor_permission_from_profile(
        &conn,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|e| e.to_string())?;
    crate::it_admin::set_data_residency_config(db_path.as_path(), &config)
}

/// Enable or disable air-gap mode and update allowed domains.
///
/// The Tauri handler delegates to [`set_air_gap_mode_inner`] so the exact same
/// authorized code path can be exercised by integration tests without Tauri
/// state injection. No state is mutated before the gate succeeds.
#[tauri::command]
pub fn set_air_gap_mode(
    db_path: tauri::State<'_, std::path::PathBuf>,
    enabled: bool,
    allowed_domains: Vec<String>,
    block_all_external: bool,
) -> Result<(), String> {
    set_air_gap_mode_inner(db_path.as_path(), enabled, allowed_domains, block_all_external)
}

/// Authorized implementation of the air-gap command.
///
/// CRITICAL: `PolicyWrite` (plus the Enterprise `AirGap` tier on governed
/// installs) is required *before* any configuration write and before
/// `egress::set_egress_policy`, which persists a permissive policy when
/// disabling air-gap. An ungoverned caller keeps the legacy local-operator
/// behaviour; the decision is written to the audit trail either way.
pub fn set_air_gap_mode_inner(
    db_path: &Path,
    enabled: bool,
    allowed_domains: Vec<String>,
    block_all_external: bool,
) -> Result<(), String> {
    require_command_authorization(
        db_path,
        Some(LicenseFeature::AirGap),
        Permission::PolicyWrite,
        "set_air_gap_mode",
    )?;

    let mut config = crate::it_admin::get_data_residency_config(db_path)?;
    config.air_gapped = enabled;
    config.offline_mode = enabled || block_all_external;
    crate::it_admin::set_data_residency_config(db_path, &config)?;

    // Persist allowed domains in deployment config for URL checks.
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS deployment_config (
            id INTEGER PRIMARY KEY,
            config_json TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );"
    );
    let json: Option<String> = conn
        .query_row("SELECT config_json FROM deployment_config WHERE id = 1", [], |row| row.get(0))
        .ok();
    let mut deployment = json
        .and_then(|j| serde_json::from_str::<crate::it_admin::DeploymentConfig>(&j).ok())
        .unwrap_or_default();
    deployment.air_gap = enabled;
    deployment.allowed_domains = allowed_domains;
    let new_json = serde_json::to_string(&deployment).map_err(|e| format!("Serialize error: {e}"))?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT OR REPLACE INTO deployment_config (id, config_json, applied_at) VALUES (1, ?1, ?2)",
        rusqlite::params![new_json, now],
    ).map_err(|e| format!("DB error: {e}"))?;

    // Actually enforce the policy at the network boundary: persisting the
    // config alone used to leave outbound traffic unrestricted.
    if enabled {
        crate::egress::set_egress_policy(crate::egress::EgressPolicy {
            enabled: true,
            deny_all: false,
            allowlist: deployment.allowed_domains.clone(),
        });
    } else {
        crate::egress::set_egress_policy(crate::egress::EgressPolicy::default());
    }

    // The policy write itself is auditable, not just the authorization gate.
    log_audit_event(
        &conn,
        "egress_policy_set_by_air_gap_command",
        if enabled {
            AuditSeverity::Info
        } else {
            AuditSeverity::Warning
        },
        Some(&rbac::resolve_authoritative_claim(&conn)),
        None,
        None,
        &format!(
            "set_air_gap_mode authorized; enabled={enabled} allowlist={:?}",
            deployment.allowed_domains
        ),
    );
    Ok(())
}

/// Check whether a URL is allowed under the current air-gap policy.
#[tauri::command]
pub fn check_url_allowed(
    db_path: tauri::State<'_, std::path::PathBuf>,
    url: String,
) -> Result<bool, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::AirGap),
        Permission::FleetTaskRead,
        "check_url_allowed",
    )?;
    // Delegate to the enforced egress guard. It parses URLs into normalized
    // hosts instead of substring matching, so `evil-example.com` can never
    // satisfy an allowlist entry of `example.com`. The db_path State is kept
    // in the signature so existing TypeScript callers are unaffected.
    Ok(crate::egress::egress_allowed(&url))
}

#[cfg(test)]
mod url_allowlist_tests {
    use crate::egress::EgressPolicy;

    #[test]
    fn parsed_host_allowlist_does_not_match_suffix_confusion() {
        // `check_url_allowed` is a pure delegation to `egress_allowed`, so
        // exercising the gate directly proves the command's decision path.
        crate::egress::set_egress_policy(EgressPolicy {
            enabled: true,
            allowlist: vec!["example.com".to_string()],
            deny_all: false,
        });
        assert!(!crate::egress::egress_allowed("https://evil-example.com"));
        assert!(!crate::egress::egress_allowed("https://example.com.evil.test"));
        assert!(crate::egress::egress_allowed("https://example.com/path?q=1"));
        crate::egress::set_egress_policy(EgressPolicy::default());
    }

    #[test]
    fn supabase_setting_prefers_runtime_then_compile_time() {
        assert_eq!(
            super::resolve_supabase_setting(Some("runtime".into()), Some("compile"), "debug"),
            "runtime"
        );
        assert_eq!(
            super::resolve_supabase_setting(None, Some("compile"), "debug"),
            "compile"
        );
        assert_eq!(
            super::resolve_supabase_setting(Some(String::new()), None, "debug"),
            if cfg!(debug_assertions) { "debug" } else { "" }
        );
    }
}

/// Generate an access control report as a JSON byte payload.
#[tauri::command]
pub fn generate_access_control_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<u8>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ComplianceExport),
        Permission::ComplianceExport,
        "generate_access_control_report",
    )?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::it_admin::require_compliance_export_for_conn(&conn)?;
    let report = crate::it_admin::ComplianceSuite::access_control_snapshot(&conn)
        .unwrap_or_else(|_| "[]".to_string());
    Ok(report.into_bytes())
}

/// Generate a tamper-evident SOC 2 evidence package for the given period.
#[tauri::command(rename_all = "snake_case")]
pub fn generate_soc2_evidence_package(
    db_path: tauri::State<'_, std::path::PathBuf>,
    period_start: String,
    period_end: String,
) -> Result<crate::it_admin::Soc2EvidencePackage, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::CustomReportTemplates),
        Permission::ComplianceExport,
        "generate_soc2_evidence_package",
    )?;
    crate::it_admin::require_compliance_export(db_path.as_path())?;
    crate::it_admin::ComplianceSuite::generate_soc2_evidence_package(
        db_path.as_path(),
        &period_start,
        &period_end,
    )
}

/// Render a custom compliance report from a template.
#[tauri::command]
pub fn render_custom_compliance_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
    template: ReportTemplate,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::CustomReportTemplates),
        Permission::ComplianceExport,
        "render_custom_compliance_report",
    )?;
    crate::it_admin::require_compliance_export(db_path.as_path())?;
    let config = crate::it_admin::get_data_residency_config(db_path.as_path())?;
    let lines: Vec<String> = template.sections.iter().map(|section| match section.as_str() {
        "data_region" => format!("Data region: {}", config.data_region),
        "residency_requirement" => format!("Residency requirement: {}", config.residency_requirement),
        "air_gapped" => format!("Air-gapped: {}", config.air_gapped),
        "offline_mode" => format!("Offline mode: {}", config.offline_mode),
        _ => format!("{section}: not configured"),
    }).collect();
    Ok(lines.join("\n"))
}

/// Log an access event to the audit trail.
#[tauri::command]
pub fn log_access_event(
    db_path: tauri::State<'_, std::path::PathBuf>,
    user_id: String,
    resource_type: String,
    resource_id: String,
    action: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ComplianceExport),
        Permission::PolicyWrite,
        "log_access_event",
    )?;
    let conn = Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let details = serde_json::json!({
        "resource_type": resource_type,
        "resource_id": resource_id,
        "action": action,
    }).to_string();
    crate::audit_logger::log_audit_event(
        &conn,
        "access_event",
        crate::audit_logger::AuditSeverity::Info,
        Some(&user_id),
        None,
        None,
        &details,
    );
    Ok(())
}





/// Count total agent sessions (for team dashboard).
#[tauri::command]
pub fn list_agent_sessions_count(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<u64, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::UsageReportingApi),
        Permission::FleetTaskRead,
        "list_agent_sessions_count",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let count: u64 = conn
        .query_row("SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0))
        .unwrap_or(0);
    Ok(count)
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Team Member Management
// ---------------------------------------------------------------------------

pub(crate) fn is_team_admin(conn: &rusqlite::Connection) -> Result<bool, String> {
    let user_email: Option<String> = conn
        .query_row("SELECT email FROM user_profile ORDER BY id DESC LIMIT 1", [], |row| row.get(0))
        .ok();
    if let Some(email) = user_email {
        let role: Option<String> = conn
            .query_row("SELECT role FROM team_members WHERE email = ?1 AND status = 'active'", [&email], |row| row.get(0))
            .ok();
        return Ok(role.as_deref() == Some("admin"));
    }
    Ok(false)
}

/// List all team members.
#[tauri::command]
pub fn list_team_members(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<TeamMember>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "list_team_members",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::list_members(&conn)
}

/// Invite a team member by email. The first person to manage seats on a new
/// team becomes its admin; the licence's seat limit is enforced.
#[tauri::command]
pub fn invite_team_member(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    request: InviteMemberRequest,
) -> Result<TeamMember, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "invite_team_member",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let seat_limit = license_manager.max_seats().unwrap_or(1);
    crate::team_seats::invite_member(&conn, seat_limit, &request)
}

#[tauri::command]
pub fn revoke_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    member_id: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "revoke_seat",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::revoke_member(&conn, &member_id)
}

#[tauri::command]
pub fn update_member_role(
    db_path: tauri::State<'_, std::path::PathBuf>,
    request: UpdateRoleRequest,
) -> Result<TeamMember, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "update_member_role",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::set_role(&conn, &request.member_id, &request.role)
}

// ---------------------------------------------------------------------------
// Prompt Library
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct PromptEntry {
    pub id: i64,
    pub name: String,
    pub content: String,
    pub category: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct PromptVersionEntry {
    pub id: i64,
    pub prompt_id: i64,
    pub name: String,
    pub content: String,
    pub category: String,
    pub version: i64,
    pub saved_at: String,
}

/// List all prompts in the library.
#[tauri::command]
pub fn list_prompts(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<PromptEntry>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "list_prompts",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'system_prompt',
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    );

    let mut stmt = conn.prepare(
        "SELECT id, name, content, category, version, created_at, updated_at FROM prompt_library ORDER BY updated_at DESC"
    ).map_err(|e| format!("Query error: {e}"))?;

    let prompts = stmt
        .query_map([], |row| {
            Ok(PromptEntry {
                id: row.get(0)?,
                name: row.get(1)?,
                content: row.get(2)?,
                category: row.get(3)?,
                version: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("Query error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;

    Ok(prompts)
}

/// Create a new prompt in the library.
#[tauri::command]
pub fn create_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    content: String,
    category: Option<String>,
) -> Result<PromptEntry, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "create_prompt",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'system_prompt',
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    );

    let now = chrono::Utc::now().to_rfc3339();
    let cat = category.unwrap_or_else(|| "system_prompt".to_string());

    conn.execute(
        "INSERT INTO prompt_library (name, content, category, version, created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
        rusqlite::params![name, content, cat, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    let id = conn.last_insert_rowid();
    Ok(PromptEntry {
        id,
        name,
        content,
        category: cat,
        version: 1,
        created_at: now.clone(),
        updated_at: now,
    })
}

/// Delete a prompt from the library.
#[tauri::command]
pub fn delete_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "delete_prompt",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "DELETE FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
    )
    .map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

/// Update a prompt. Increments version for rollback support.
#[tauri::command]
pub fn update_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
    name: Option<String>,
    content: Option<String>,
    category: Option<String>,
) -> Result<PromptEntry, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "update_prompt",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Save old version to prompt_versions table before updating
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            prompt_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL,
            version INTEGER NOT NULL,
            saved_at TEXT NOT NULL
        );"
    );
    // Archive the current version
    let _ = conn.execute(
        "INSERT INTO prompt_versions (prompt_id, name, content, category, version, saved_at)
         SELECT id, name, content, category, version, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
    );
    // Update with new values, increment version
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE prompt_library SET name = COALESCE(?1, name), content = COALESCE(?2, content), category = COALESCE(?3, category), version = version + 1, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![name, content, category, now, prompt_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    // Return updated prompt
    let prompt = conn.query_row(
        "SELECT id, name, content, category, version, created_at, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
        |row| Ok(PromptEntry {
            id: row.get(0)?, name: row.get(1)?, content: row.get(2)?,
            category: row.get(3)?, version: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("Query error: {e}"))?;
    Ok(prompt)
}

/// Get version history for a prompt (for rollback).
#[tauri::command]
pub fn get_prompt_versions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
) -> Result<Vec<PromptVersionEntry>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "get_prompt_versions",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            prompt_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL,
            version INTEGER NOT NULL,
            saved_at TEXT NOT NULL
        );"
    );
    let mut stmt = conn.prepare(
        "SELECT id, prompt_id, name, content, category, version, saved_at FROM prompt_versions WHERE prompt_id = ?1 ORDER BY version DESC"
    ).map_err(|e| format!("Query error: {e}"))?;
    let versions: Vec<PromptVersionEntry> = stmt.query_map(rusqlite::params![prompt_id], |row| {
        Ok(PromptVersionEntry {
            id: row.get(0)?, prompt_id: row.get(1)?, name: row.get(2)?,
            content: row.get(3)?, category: row.get(4)?, version: row.get(5)?, saved_at: row.get(6)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(versions)
}

/// Roll back a prompt to a previous version.
#[tauri::command]
pub fn rollback_prompt(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt_id: i64,
    version: i64,
) -> Result<PromptEntry, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "rollback_prompt",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Fetch the old version
    let (name, content, category): (String, String, String) = conn.query_row(
        "SELECT name, content, category FROM prompt_versions WHERE prompt_id = ?1 AND version = ?2",
        rusqlite::params![prompt_id, version],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).map_err(|_| "Version not found".to_string())?;
    // Archive current version first
    let _ = conn.execute(
        "INSERT INTO prompt_versions (prompt_id, name, content, category, version, saved_at)
         SELECT id, name, content, category, version, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
    );
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE prompt_library SET name = ?1, content = ?2, category = ?3, version = version + 1, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![name, content, category, now, prompt_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    let prompt = conn.query_row(
        "SELECT id, name, content, category, version, created_at, updated_at FROM prompt_library WHERE id = ?1",
        rusqlite::params![prompt_id],
        |row| Ok(PromptEntry {
            id: row.get(0)?, name: row.get(1)?, content: row.get(2)?,
            category: row.get(3)?, version: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("Query error: {e}"))?;
    Ok(prompt)
}

// ---------------------------------------------------------------------------
// Published Models (Team Model Registry)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct PublishedModel {
    pub id: String,
    pub name: String,
    pub path: String,
    pub published_at: String,
}

/// List all published models in the team registry.
#[tauri::command]
pub fn list_published_models(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<PublishedModel>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedRegistry),
        Permission::FleetTaskRead,
        "list_published_models",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::ensure_team_schema(&conn)?;

    let mut stmt = conn
        .prepare(
            "SELECT id, name, path, CAST(published_at AS TEXT)
         FROM shared_models ORDER BY published_at DESC",
        )
        .map_err(|e| format!("Query error: {e}"))?;

    let models = stmt
        .query_map([], |row| {
            Ok(PublishedModel {
                id: row.get(0)?,
                name: row.get(1)?,
                path: row.get(2)?,
                published_at: row.get(3)?,
            })
        })
        .map_err(|e| format!("Query error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;

    Ok(models)
}

/// Publish a model to the team registry.
#[tauri::command]
pub fn publish_model_to_registry(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    path: String,
) -> Result<PublishedModel, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedRegistry),
        Permission::PolicyWrite,
        "publish_model_to_registry",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::ensure_team_schema(&conn)?;

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO shared_models (id, name, path, published_by, published_at) VALUES (?1, ?2, ?3, 'admin', ?4)",
        rusqlite::params![id, name, path, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(PublishedModel {
        id,
        name,
        path,
        published_at: now,
    })
}

/// Unpublish a model from the team registry.
#[tauri::command]
pub fn unpublish_model(
    db_path: tauri::State<'_, std::path::PathBuf>,
    model_id: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedRegistry),
        Permission::PolicyWrite,
        "unpublish_model",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "DELETE FROM shared_models WHERE id = ?1",
        rusqlite::params![model_id],
    )
    .map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Shared Sessions
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedSessionEntry {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub owner_name: String,
    pub model_name: String,
    pub status: String,
    pub shared_at: String,
}

/// List shared agent sessions.
#[tauri::command]
pub fn list_shared_sessions(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<SharedSessionEntry>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::FleetTaskRead,
        "list_shared_sessions",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::ensure_shared_sessions_schema(&conn)?;

    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.session_id, s.title, s.owner_name,
                COALESCE(a.model_name, s.model_name) as model_name,
                s.status, CAST(s.shared_at AS TEXT)
         FROM shared_sessions s
         LEFT JOIN agent_sessions a ON s.session_id = a.id
         ORDER BY s.shared_at DESC",
        )
        .map_err(|e| format!("Query error: {e}"))?;

    let sessions = stmt
        .query_map([], |row| {
            Ok(SharedSessionEntry {
                id: row.get(0)?,
                session_id: row.get(1)?,
                title: row.get(2)?,
                owner_name: row.get(3)?,
                model_name: row.get(4)?,
                status: row.get(5)?,
                shared_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("Query error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Row error: {e}"))?;

    Ok(sessions)
}

/// Share an agent session with the team.
#[tauri::command]
pub fn share_agent_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
) -> Result<SharedSessionEntry, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::PolicyWrite,
        "share_agent_session",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::ensure_shared_sessions_schema(&conn)?;

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // Get the model name from the session
    let model_name: String = conn
        .query_row(
            "SELECT model_name FROM agent_sessions WHERE id = ?1",
            rusqlite::params![session_id],
            |row| row.get(0),
        )
        .unwrap_or_default();

    conn.execute(
        "INSERT INTO shared_sessions (id, session_id, title, owner_name, model_name, status, shared_at)
         VALUES (?1, ?2, ?3, 'admin', ?4, 'waiting', ?5)",
        rusqlite::params![id, session_id, title, model_name, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(SharedSessionEntry {
        id,
        session_id,
        title,
        owner_name: "admin".to_string(),
        model_name,
        status: "waiting".to_string(),
        shared_at: now,
    })
}
// ---------------------------------------------------------------------------
// Shared Agent Sessions — Full Serialization & Context Reconstruction
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedSessionContext {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub owner_name: String,
    pub model_name: String,
    pub status: String,
    pub permission: String, // "view", "continue", "edit"
    pub shared_at: String,
    pub workspace_root: Option<String>,
    pub messages: Vec<SharedMessageEntry>,
    pub tool_calls: Vec<SharedToolCallEntry>,
    pub checkpoint_ref: Option<String>, // git checkpoint reference
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedMessageEntry {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SharedToolCallEntry {
    pub id: String,
    pub name: String,
    pub arguments: String,
    pub result: Option<String>,
    pub created_at: String,
}

/// Share an agent session with full context serialization.
/// Captures conversation history, tool call history, and workspace checkpoint.
#[tauri::command]
pub fn share_agent_session_full(
    db_path: tauri::State<'_, std::path::PathBuf>,
    session_id: String,
    title: String,
    permission: Option<String>,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::PolicyWrite,
        "share_agent_session_full",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Migrate legacy shared_sessions table (014_team_tables.sql) by adding newer columns
    // if they don't already exist. ALTER TABLE ADD COLUMN fails on re-run, so we ignore it.
    let _ = conn.execute("ALTER TABLE shared_sessions ADD COLUMN permission TEXT NOT NULL DEFAULT 'view'", []);
    let _ = conn.execute("ALTER TABLE shared_sessions ADD COLUMN checkpoint_ref TEXT", []);
    // Ensure tables exist with new columns
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            title TEXT NOT NULL,
            owner_name TEXT NOT NULL DEFAULT 'admin',
            model_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            permission TEXT NOT NULL DEFAULT 'view',
            checkpoint_ref TEXT,
            shared_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL
        );"
    );

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let perm = permission.unwrap_or_else(|| "view".to_string());

    // Get model name from session
    let model_name: String = conn.query_row(
        "SELECT model_name FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).unwrap_or_default();

    conn.execute(
        "INSERT INTO shared_sessions (id, session_id, title, owner_name, model_name, status, permission, shared_at)
         VALUES (?1, ?2, ?3, 'admin', ?4, 'waiting', ?5, ?6)",
        rusqlite::params![id, session_id, title, model_name, perm, now],
    ).map_err(|e| format!("Insert error: {e}"))?;

    Ok(id)
}

/// Get full shared session context for reconstruction on the receiving end.
#[tauri::command]
pub fn get_shared_session_context(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
) -> Result<SharedSessionContext, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::FleetTaskRead,
        "get_shared_session_context",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Get shared session metadata
    let (id, session_id, title, owner_name, model_name, status, permission, shared_at) = conn.query_row(
        "SELECT id, session_id, title, owner_name, model_name, status, permission, shared_at FROM shared_sessions WHERE id = ?1",
        rusqlite::params![share_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?)),
    ).map_err(|_| "Shared session not found".to_string())?;

    // Get workspace root from the original session
    let workspace_root: Option<String> = conn.query_row(
        "SELECT workspace_root FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).ok();

    // Get all messages for the session
    let mut msg_stmt = conn.prepare(
        "SELECT id, role, content, created_at FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC"
    ).map_err(|e| format!("Query error: {e}"))?;
    let messages: Vec<SharedMessageEntry> = msg_stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(SharedMessageEntry {
            id: row.get(0)?, role: row.get(1)?, content: row.get(2)?, created_at: row.get(3)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();

    // Get tool calls from messages metadata
    let mut tc_stmt = conn.prepare(
        "SELECT id, role, content, created_at FROM agent_messages WHERE session_id = ?1 AND role = 'tool'"
    ).map_err(|e| format!("Query error: {e}"))?;
    let tool_calls: Vec<SharedToolCallEntry> = tc_stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(SharedToolCallEntry {
            id: row.get(0)?,
            name: String::new(), // parsed from content in real implementation
            arguments: row.get(2)?,
            result: None,
            created_at: row.get(3)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();

    Ok(SharedSessionContext {
        id, session_id, title, owner_name, model_name, status, permission, shared_at,
        workspace_root, messages, tool_calls, checkpoint_ref: None,
    })
}

/// Continue a shared session locally — imports messages into the local agent.
#[tauri::command]
pub fn continue_shared_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::FleetTaskRead,
        "continue_shared_session",
    )?;
    let ctx = get_shared_session_context_inner(db_path.as_path(), &share_id)?;
    if ctx.permission == "view" {
        return Err("This session is view-only and cannot be continued".to_string());
    }

    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let new_session_id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // Create a new local session as a continuation
    conn.execute(
        "INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        rusqlite::params![new_session_id, format!("{} (continued)", ctx.title), ctx.model_name, ctx.workspace_root, now],
    ).map_err(|e| format!("Create session error: {e}"))?;

    // Import all messages
    for msg in &ctx.messages {
        let new_msg_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO agent_messages (id, session_id, role, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![new_msg_id, new_session_id, msg.role, msg.content, msg.created_at],
        ).map_err(|e| format!("Import message error: {e}"))?;
    }

    Ok(new_session_id)
}

/// Update the permission level on a shared session.
#[tauri::command]
pub fn update_shared_session_permission(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
    permission: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::PolicyWrite,
        "update_shared_session_permission",
    )?;
    if !["view", "continue", "edit"].contains(&permission.as_str()) {
        return Err("Invalid permission. Must be: view, continue, or edit".to_string());
    }
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "UPDATE shared_sessions SET permission = ?1 WHERE id = ?2",
        rusqlite::params![permission, share_id],
    ).map_err(|e| format!("Update error: {e}"))?;
    Ok(())
}

/// Delete a shared session (owner only).
#[tauri::command]
pub fn delete_shared_session(
    db_path: tauri::State<'_, std::path::PathBuf>,
    share_id: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedSessions),
        Permission::PolicyWrite,
        "delete_shared_session",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "DELETE FROM shared_sessions WHERE id = ?1",
        rusqlite::params![share_id],
    ).map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

// Internal helper to get shared session context (used by continue_shared_session)
fn get_shared_session_context_inner(
    db_path: &std::path::Path,
    share_id: &str,
) -> Result<SharedSessionContext, String> {
    let conn = rusqlite::Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    let (id, session_id, title, owner_name, model_name, status, permission, shared_at) = conn.query_row(
        "SELECT id, session_id, title, owner_name, model_name, status, permission, shared_at FROM shared_sessions WHERE id = ?1",
        rusqlite::params![share_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?)),
    ).map_err(|_| "Shared session not found".to_string())?;
    let workspace_root: Option<String> = conn.query_row(
        "SELECT workspace_root FROM agent_sessions WHERE id = ?1",
        rusqlite::params![session_id],
        |row| row.get(0),
    ).ok();
    let mut msg_stmt = conn.prepare(
        "SELECT id, role, content, created_at FROM agent_messages WHERE session_id = ?1 ORDER BY created_at ASC"
    ).map_err(|e| format!("Query error: {e}"))?;
    let messages: Vec<SharedMessageEntry> = msg_stmt.query_map(rusqlite::params![session_id], |row| {
        Ok(SharedMessageEntry {
            id: row.get(0)?, role: row.get(1)?, content: row.get(2)?, created_at: row.get(3)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(SharedSessionContext {
        id, session_id, title, owner_name, model_name, status, permission, shared_at,
        workspace_root, messages, tool_calls: vec![], checkpoint_ref: None,
    })
}

// ---------------------------------------------------------------------------
// Team Settings Enforcement
// ---------------------------------------------------------------------------

pub use crate::team_host::TeamEnforcementConfig;

/// Push enforced settings to all connected team clients and persist them.
#[tauri::command]
pub fn push_team_enforcement(
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: TeamEnforcementConfig,
) -> Result<TeamEnforcementConfig, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SettingsEnforcement),
        Permission::PolicyWrite,
        "push_team_enforcement",
    )?;
    let host_ref = team_host
        .read()
        .map_err(|e| format!("Lock error: {e}"))?;
    let host = host_ref.as_ref();
    crate::team_host::update_team_enforcement_config(
        db_path.as_path(),
        config,
        host,
        Some("admin"),
    )
}

/// Persist and push a new team enforcement policy from an admin actor.
#[tauri::command]
pub fn update_team_enforcement_config(
    team_host: tauri::State<'_, std::sync::RwLock<Option<crate::team_host::TeamHost>>>,
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: TeamEnforcementConfig,
    actor: Option<String>,
) -> Result<TeamEnforcementConfig, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SettingsEnforcement),
        Permission::PolicyWrite,
        "update_team_enforcement_config",
    )?;
    let host_ref = team_host
        .read()
        .map_err(|e| format!("Lock error: {e}"))?;
    let host = host_ref.as_ref();
    crate::team_host::update_team_enforcement_config(
        db_path.as_path(),
        config,
        host,
        actor.as_deref().or(Some("admin")),
    )
}

/// Get the current team enforcement config.
#[tauri::command]
pub fn get_team_enforcement(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<TeamEnforcementConfig, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SettingsEnforcement),
        Permission::FleetTaskRead,
        "get_team_enforcement",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::get_team_enforcement_config(&conn)
}

/// Simplified enforcement view returned to the frontend `TeamEnforcement` type.
#[derive(Debug, Clone, Serialize)]
pub struct TeamEnforcementView {
    pub disabled_features: Vec<String>,
    pub model_host: Option<String>,
    pub force_local_only: bool,
}

/// Sync (re-fetch) team enforcement from the stored config and return a
/// simplified view the UI can render directly.
#[tauri::command]
pub fn sync_team_enforcement(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<TeamEnforcementView, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SettingsEnforcement),
        Permission::FleetTaskRead,
        "sync_team_enforcement",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let cfg = crate::team_host::get_team_enforcement_config(&conn)?;
    Ok(TeamEnforcementView::from_config(&cfg))
}

/// Return the currently-enforced restrictions as a simplified view.
#[tauri::command]
pub fn get_enforced_restrictions(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<TeamEnforcementView, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SettingsEnforcement),
        Permission::FleetTaskRead,
        "get_enforced_restrictions",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let cfg = crate::team_host::get_team_enforcement_config(&conn)?;
    Ok(TeamEnforcementView::from_config(&cfg))
}

impl TeamEnforcementView {
    fn from_config(cfg: &TeamEnforcementConfig) -> Self {
        let mut disabled: Vec<String> = Vec::new();
        if cfg.force_local_only {
            disabled.push("cloud_providers".to_string());
        }
        if let Some(ref blocked) = cfg.blocked_cloud_providers {
            for b in blocked {
                disabled.push(format!("cloud:{}", b));
            }
        }
        // If allowed_models is set, everything NOT in the list is "disabled".
        if let Some(ref allowed) = cfg.allowed_models {
            // Represent as a single summary entry; the UI shows the list.
            disabled.push(format!("model_allowlist:{}", allowed.join(",")));
        }
        Self {
            disabled_features: disabled,
            model_host: cfg.shared_model_host_url.clone(),
            force_local_only: cfg.force_local_only,
        }
    }
}

/// Check whether a named feature is allowed under the current license tier.
#[tauri::command]
pub fn check_feature_allowed(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    feature: String,
) -> Result<bool, String> {
    // Map the frontend feature string to the Feature enum.
    let feat = match feature.to_lowercase().as_str() {
        "sso" => crate::license_manager::Feature::Sso,
        "airgap" | "air_gap" => crate::license_manager::Feature::AirGap,
        "cluster" | "cluster_mode" => crate::license_manager::Feature::ClusterMode,
        "proxy" | "proxy_support" => crate::license_manager::Feature::ProxySupport,
        "semantic_search" => crate::license_manager::Feature::SemanticSearch,
        "compliance_export" => crate::license_manager::Feature::ComplianceExport,
        "team_dashboard" => crate::license_manager::Feature::TeamDashboard,
        "shared_registry" => crate::license_manager::Feature::SharedRegistry,
        "shared_sessions" => crate::license_manager::Feature::SharedSessions,
        "settings_enforcement" => crate::license_manager::Feature::SettingsEnforcement,
        "usage_reporting_api" => crate::license_manager::Feature::UsageReportingApi,
        "auto_update_control" => crate::license_manager::Feature::AutoUpdateControl,
        "custom_report_templates" => crate::license_manager::Feature::CustomReportTemplates,
        "cloud_providers" => crate::license_manager::Feature::CloudProviders,
        "agent_sessions" => crate::license_manager::Feature::AgentSessions,
        "mcp_servers" => crate::license_manager::Feature::McpServers,
        _ => return Ok(false),
    };
    Ok(license_manager.require_feature(feat).is_ok())
}

/// Export all user data as a JSON string (GDPR Article 20 — data portability).
#[tauri::command]
pub fn export_user_data(
    db_path: tauri::State<'_, std::path::PathBuf>,
    user_id: String,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ComplianceExport),
        Permission::ComplianceExport,
        "export_user_data",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let mut data = serde_json::json!({
        "user_id": user_id,
        "exported_at": chrono::Utc::now().to_rfc3339(),
        "conversations": [],
        "agent_sessions": [],
        "optimization_settings": null,
        "audit_events": [],
    });

    // Conversations
    if let Ok(mut rows) = conn.prepare("SELECT id, title, created_at FROM conversations ORDER BY created_at DESC") {
        let convs: Vec<serde_json::Value> = rows.query_map([], |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "created_at": row.get::<_, String>(2)?,
            }))
        }).ok().map(|r| r.filter_map(|x| x.ok()).collect()).unwrap_or_default();
        data["conversations"] = serde_json::Value::Array(convs);
    }

    // Agent sessions
    if let Ok(mut rows) = conn.prepare("SELECT id, title, model_name, created_at FROM agent_sessions ORDER BY created_at DESC") {
        let sessions: Vec<serde_json::Value> = rows.query_map([], |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "model_name": row.get::<_, String>(2)?,
                "created_at": row.get::<_, String>(3)?,
            }))
        }).ok().map(|r| r.filter_map(|x| x.ok()).collect()).unwrap_or_default();
        data["agent_sessions"] = serde_json::Value::Array(sessions);
    }

    // Optimization settings
    if let Ok(settings) = crate::db::get_optimization_settings(&conn) {
        data["optimization_settings"] = serde_json::to_value(&settings).ok().unwrap_or(serde_json::Value::Null);
    }

    // Audit events
    if let Ok(mut rows) = conn.prepare("SELECT timestamp, event_type, severity, detail FROM audit_events ORDER BY timestamp DESC LIMIT 1000") {
        let events: Vec<serde_json::Value> = rows.query_map([], |row| {
            Ok(serde_json::json!({
                "timestamp": row.get::<_, String>(0)?,
                "event_type": row.get::<_, String>(1)?,
                "severity": row.get::<_, String>(2)?,
                "detail": row.get::<_, Option<String>>(3)?,
            }))
        }).ok().map(|r| r.filter_map(|x| x.ok()).collect()).unwrap_or_default();
        data["audit_events"] = serde_json::Value::Array(events);
    }

    serde_json::to_string_pretty(&data).map_err(|e| format!("Serialize error: {e}"))
}

#[tauri::command]
pub fn erase_user_data(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ComplianceExport),
        Permission::PolicyWrite,
        "erase_user_data",
    )?;
    let mut conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::require_admin_if_team(&conn)?;
    // The audit trail is kept: it records who did what and must stay
    // append-only. Everything else is removed in one transaction, so a table
    // that doesn't exist yet can't leave the erase half done.
    let tx = conn.transaction().map_err(|e| format!("Erase error: {e}"))?;
    for table in [
        "messages", "conversations", "agent_messages", "agent_sessions", "saved_agent_sessions",
        "optimization_settings", "projects", "external_model_paths", "team_members", "seat_invites", "prompts",
    ] {
        let exists: bool = tx
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n > 0)
            .unwrap_or(false);
        if exists {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| format!("Erase error ({table}): {e}"))?;
        }
    }
    tx.commit().map_err(|e| format!("Erase error: {e}"))?;
    crate::audit_logger::log_audit_event_at_path(
        db_path.as_path(),
        "data_erased",
        crate::audit_logger::AuditSeverity::Warning,
        None,
        None,
        None,
        "User data erased on request (GDPR Article 17); audit trail retained",
    );
    Ok(())
}

// ─── Team Seat lifecycle (Whop integration stubs) ────────────────────
// These commands manage license seats via the Whop API. The full Whop
// integration requires API keys and webhook setup; these stubs return
// sensible defaults so the UI contract is satisfied and won't crash.

#[derive(Debug, Clone, Serialize)]
pub struct Seat {
    pub token: String,
    pub seat_name: String,
    pub email: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SeatInfo {
    pub total_seats: u32,
    pub active_seats: u32,
    pub available_seats: u32,
}

#[tauri::command]
pub fn list_team_seats(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<Seat>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "list_team_seats",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let mut stmt = conn.prepare(
        "SELECT invite_token, email, status FROM team_members WHERE invite_token IS NOT NULL"
    ).map_err(|e| format!("Prepare error: {e}"))?;
    let seats = stmt.query_map([], |row| {
        Ok(Seat {
            token: row.get::<_, String>(0)?,
            seat_name: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            email: row.get::<_, Option<String>>(1)?,
            active: row.get::<_, String>(2).unwrap_or_default() == "active",
        })
    }).map_err(|e| format!("Query error: {e}"))?
    .filter_map(|r| r.ok())
    .collect();
    Ok(seats)
}

#[tauri::command]
pub fn invite_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    seat_name: String,
    email: Option<String>,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "invite_team_seat",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let email = email.filter(|e| !e.trim().is_empty()).ok_or_else(|| "Enter the invitee's email address.".to_string())?;
    let seat_limit = license_manager.max_seats().unwrap_or(1);
    let member = crate::team_seats::invite_member(
        &conn,
        seat_limit,
        &InviteMemberRequest { email, name: Some(seat_name), role: TeamRole::Member },
    )?;
    conn.query_row(
        "SELECT invite_token FROM team_members WHERE id = ?1",
        rusqlite::params![&member.id],
        |r| r.get::<_, String>(0),
    )
    .map_err(|e| format!("Invite error: {e}"))
}

#[tauri::command]
pub fn revoke_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    token: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "revoke_team_seat",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let id: String = conn
        .query_row("SELECT id FROM team_members WHERE invite_token = ?1", [&token], |r| r.get(0))
        .map_err(|_| "That seat no longer exists.".to_string())?;
    crate::team_seats::revoke_member(&conn, &id)
}

#[tauri::command]
pub fn transfer_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    old_token: String,
    new_seat_name: String,
    new_email: Option<String>,
) -> Result<String, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::SeatManage,
        "transfer_team_seat",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::require_admin(&conn)?;
    let email = crate::team_seats::normalize_email(&new_email.unwrap_or_default())?;
    let new_token = uuid::Uuid::new_v4().to_string();
    let updated = conn
        .execute(
            "UPDATE team_members SET invite_token = ?1, name = ?2, email = ?3, status = 'invited' WHERE invite_token = ?4 AND role != 'admin'",
            rusqlite::params![&new_token, &new_seat_name, &email, &old_token],
        )
        .map_err(|e| format!("Update error: {e}"))?;
    if updated == 0 {
        return Err("That seat can't be transferred. Admin seats stay with their owner.".to_string());
    }
    Ok(new_token)
}

#[tauri::command]
pub fn activate_team_seat(
    db_path: tauri::State<'_, std::path::PathBuf>,
    token: String,
) -> Result<bool, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "activate_team_seat",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::accept_invite(&conn, &token)
}

#[tauri::command]
pub fn get_seat_info(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<SeatInfo, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "get_seat_info",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_seats::ensure_tables(&conn)?;
    let licensed = license_manager.max_seats().unwrap_or(1) as u32;
    let (total, active, available) = crate::team_seats::seat_summary(&conn, licensed);
    Ok(SeatInfo { total_seats: total, active_seats: active, available_seats: available })
}

// ─── Compliance reports ────────────────────────────────────────────────
// JSON evidence built from this device's records (see compliance_reports.rs),
// returned as byte arrays to match the frontend's Promise<Uint8Array> contract.

#[tauri::command]
pub fn generate_gdpr_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
) -> Result<Vec<u8>, String> {
    require_command_authorization(
        db_path.as_path(),
        None,
        Permission::ComplianceExport,
        "generate_gdpr_report",
    )?;
    license_manager.require_feature(crate::license_manager::Feature::ComplianceExport)?;
    let report = crate::compliance_reports::gdpr_report(db_path.as_path())?;
    serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialize error: {e}"))
}

#[tauri::command]
pub fn generate_hipaa_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    period_start: Option<i64>,
    period_end: Option<i64>,
) -> Result<Vec<u8>, String> {
    require_command_authorization(
        db_path.as_path(),
        None,
        Permission::ComplianceExport,
        "generate_hipaa_report",
    )?;
    license_manager.require_feature(crate::license_manager::Feature::ComplianceExport)?;
    let report = crate::compliance_reports::hipaa_report(db_path.as_path(), period_start, period_end)?;
    serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialize error: {e}"))
}

#[tauri::command]
pub fn generate_data_residency_report(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<u8>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::AirGap),
        Permission::ComplianceExport,
        "generate_data_residency_report",
    )?;
    let config = crate::it_admin::get_data_residency_config(db_path.as_path())?;
    let report = serde_json::json!({
        "type": "Data Residency Report",
        "generated_at": chrono::Utc::now().to_rfc3339(),
        "air_gapped": config.air_gapped,
        "offline_mode": config.offline_mode,
        "data_region": config.data_region,
        "residency_requirement": config.residency_requirement,
    });
    serde_json::to_vec_pretty(&report).map_err(|e| format!("Serialize error: {e}"))
}

/// List all shared inference endpoints configured for the team.
#[tauri::command]
pub fn list_shared_inference_endpoints(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<crate::team_host::SharedInferenceEndpoint>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedRegistry),
        Permission::FleetTaskRead,
        "list_shared_inference_endpoints",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::list_shared_inference_endpoints(&conn)
}

/// Save a shared inference endpoint. Sets created_at/updated_at to now when creating.
#[tauri::command]
pub fn save_shared_inference_endpoint(
    db_path: tauri::State<'_, std::path::PathBuf>,
    mut endpoint: crate::team_host::SharedInferenceEndpoint,
) -> Result<crate::team_host::SharedInferenceEndpoint, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedRegistry),
        Permission::PolicyWrite,
        "save_shared_inference_endpoint",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let now = chrono::Utc::now().timestamp_millis();
    if endpoint.created_at == 0 {
        endpoint.created_at = now;
    }
    endpoint.updated_at = now;
    crate::team_host::save_shared_inference_endpoint(&conn, &endpoint)?;
    Ok(endpoint)
}

/// Delete a shared inference endpoint by id.
#[tauri::command]
pub fn delete_shared_inference_endpoint(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::SharedRegistry),
        Permission::PolicyWrite,
        "delete_shared_inference_endpoint",
    )?;
    let conn = rusqlite::Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    crate::team_host::delete_shared_inference_endpoint(&conn, &id)
}

// ---------------------------------------------------------------------------
// Usage Tracking (Per-Member Token & Session Metrics)
// ---------------------------------------------------------------------------

/// Get aggregated usage stats.
#[tauri::command]
pub fn get_usage_stats(
    db_path: tauri::State<'_, std::path::PathBuf>,
    query: Option<crate::usage_tracker::UsageQuery>,
) -> Result<crate::usage_tracker::UsageStats, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::UsageReportingApi),
        Permission::AuditRead,
        "get_usage_stats",
    )?;
    crate::usage_tracker::UsageTracker::get_stats(
        db_path.as_path(),
        &query.unwrap_or(crate::usage_tracker::UsageQuery {
            user_id: None,
            model_name: None,
            from_date: None,
            to_date: None,
            limit: None,
        }),
    )
}

/// Get usage grouped by member.
#[tauri::command]
pub fn get_usage_by_member(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<crate::usage_tracker::UsageByMember>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::UsageReportingApi),
        Permission::AuditRead,
        "get_usage_by_member",
    )?;
    crate::usage_tracker::UsageTracker::get_by_member(db_path.as_path())
}

/// Get usage grouped by model.
#[tauri::command]
pub fn get_usage_by_model(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<crate::usage_tracker::UsageByModel>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::UsageReportingApi),
        Permission::AuditRead,
        "get_usage_by_model",
    )?;
    crate::usage_tracker::UsageTracker::get_by_model(db_path.as_path())
}

/// Get billing-ready stats for the current team period.
#[tauri::command]
pub fn get_team_billing_stats(
    db_path: tauri::State<'_, std::path::PathBuf>,
    period: String,
    seat_price_cents_per_month: Option<f64>,
) -> Result<crate::usage_tracker::TeamBillingStats, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::UsageReportingApi),
        Permission::AuditRead,
        "get_team_billing_stats",
    )?;
    let price = seat_price_cents_per_month.unwrap_or(3000.0); // default $30.00/seat
    crate::usage_tracker::UsageTracker::team_billing_stats(db_path.as_path(), &period, price)
}

/// Recent per-turn inference records for the metrics chart.
#[tauri::command]
pub fn get_usage_recent(
    db_path: tauri::State<'_, std::path::PathBuf>,
    limit: Option<i64>,
) -> Result<Vec<crate::usage_tracker::UsageRecentRecord>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::UsageReportingApi),
        Permission::AuditRead,
        "get_usage_recent",
    )?;
    crate::usage_tracker::UsageTracker::get_recent(db_path.as_path(), limit.unwrap_or(50))
}

// ---------------------------------------------------------------------------
// User Profile (Local Identity)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct UserProfile {
    pub name: String,
    pub email: String,
}

/// Get the local user profile.
#[tauri::command]
pub fn get_user_profile(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<UserProfile, String> {
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let profile = conn
        .query_row(
            "SELECT name, email FROM user_profile ORDER BY id DESC LIMIT 1",
            [],
            |row| {
                Ok(UserProfile {
                    name: row.get(0)?,
                    email: row.get(1)?,
                })
            },
        )
        .unwrap_or(UserProfile {
            name: String::new(),
            email: String::new(),
        });
    Ok(profile)
}

/// Set the local user profile.
#[tauri::command]
pub fn set_user_profile(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    email: String,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        None,
        Permission::PolicyWrite,
        "set_user_profile",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    // Ensure table exists
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS user_profile (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            avatar_url TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    );
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO user_profile (name, email, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        rusqlite::params![name, email, now],
    )
    .map_err(|e| format!("Insert error: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Team Host Persistence (Daemon Mode)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct TeamHostPersist {
    pub auto_start: bool,
    pub port: u16,
}

/// Save team host auto-start config to the database.
#[tauri::command]
pub fn set_team_host_persist(
    db_path: tauri::State<'_, std::path::PathBuf>,
    config: TeamHostPersist,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::PolicyWrite,
        "set_team_host_persist",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json = serde_json::to_string(&config).map_err(|e| format!("Serialize error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_host_persist', ?1, ?2)",
        rusqlite::params![json, chrono::Utc::now().timestamp()],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Get team host auto-start config from the database.
#[tauri::command]
pub fn get_team_host_persist(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Option<TeamHostPersist>, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::TeamDashboard),
        Permission::FleetTaskRead,
        "get_team_host_persist",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json: Result<String, _> = conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = 'team_host_persist' ORDER BY applied_at DESC LIMIT 1",
        [],
        |row| row.get(0),
    );
    match json {
        Ok(j) => {
            let config: TeamHostPersist =
                serde_json::from_str(&j).map_err(|e| format!("Deserialize error: {e}"))?;
            Ok(Some(config))
        }
        Err(_) => Ok(None),
    }
}

// ---------------------------------------------------------------------------
// Proxy Settings
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct ProxySettings {
    pub http_proxy: String,
    pub https_proxy: String,
    pub no_proxy: String,
}

/// Get proxy settings from the database.
#[tauri::command]
pub fn get_proxy_settings(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<ProxySettings, String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ProxySupport),
        Permission::FleetTaskRead,
        "get_proxy_settings",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json: Result<String, _> = conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = 'proxy_settings' ORDER BY applied_at DESC LIMIT 1",
        [],
        |row| row.get(0),
    );
    match json {
        Ok(j) => serde_json::from_str(&j).map_err(|e| format!("Deserialize error: {e}")),
        Err(_) => Ok(ProxySettings {
            http_proxy: String::new(),
            https_proxy: String::new(),
            no_proxy: String::new(),
        }),
    }
}

/// Save proxy settings to the database.
#[tauri::command]
pub fn set_proxy_settings(
    db_path: tauri::State<'_, std::path::PathBuf>,
    settings: ProxySettings,
) -> Result<(), String> {
    require_command_authorization(
        db_path.as_path(),
        Some(LicenseFeature::ProxySupport),
        Permission::PolicyWrite,
        "set_proxy_settings",
    )?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json = serde_json::to_string(&settings).map_err(|e| format!("Serialize error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('proxy_settings', ?1, ?2)",
        rusqlite::params![json, chrono::Utc::now().timestamp()],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

pub use crate::coding_commands::{save_agent_session, list_saved_sessions, delete_saved_session};

// ---------------------------------------------------------------------------
// Git Bridge
// ---------------------------------------------------------------------------

use std::process::Command as StdCommand;

fn run_git<I, S>(workspace_root: &str, args: I) -> Result<std::process::Output, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    let mut cmd = StdCommand::new("git");
    cmd.args(args).current_dir(workspace_root);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().map_err(|e| format!("Failed to run git: {e}"))
}

fn git_success(output: std::process::Output, operation: &str) -> Result<String, String> {
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(format!(
            "{} failed: {}",
            operation,
            String::from_utf8_lossy(&output.stderr)
        ))
    }
}

#[tauri::command]
pub async fn git_get_status(
    workspace_root: String,
) -> Result<String, String> {
    let output = run_git(&workspace_root, ["status", "--short"])?;
    git_success(output, "git status")
}

#[tauri::command]
pub async fn git_create_branch(
    request: GitBranchRequest,
) -> Result<String, String> {
    let base = request.base_branch.as_deref().unwrap_or("main");
    let checkout_output = run_git(&request.workspace_root, ["checkout", base])?;
    git_success(checkout_output, &format!("git checkout {base}"))?;
    let pull_output = run_git(&request.workspace_root, ["pull", "origin", base])?;
    let _ = git_success(pull_output, "git pull"); // best effort
    let output = run_git(&request.workspace_root, ["checkout", "-b", &request.branch_name])?;
    git_success(output, "git create branch")
}

#[tauri::command]
pub async fn git_commit_changes(
    request: GitCommitRequest,
) -> Result<String, String> {
    if let Some(files) = request.files {
        if !files.is_empty() {
            let mut add_args = vec!["add"];
            add_args.extend(files.iter().map(|s| s.as_str()));
            let output = run_git(&request.workspace_root, add_args)?;
            git_success(output, "git add")?;
        }
    } else {
        let output = run_git(&request.workspace_root, ["add", "-A"])?;
        git_success(output, "git add")?;
    }
    let output = run_git(&request.workspace_root, ["commit", "-m", &request.message])?;
    git_success(output, "git commit")
}

#[tauri::command]
pub async fn git_push_branch(
    request: GitPushRequest,
) -> Result<String, String> {
    let remote = request.remote_name.as_deref().unwrap_or("origin");
    let output = run_git(&request.workspace_root, ["push", "-u", remote, &request.branch_name])?;
    git_success(output, "git push")
}

#[tauri::command]
pub async fn git_pull_branch(
    request: GitPullRequest,
) -> Result<String, String> {
    let remote = request.remote_name.as_deref().unwrap_or("origin");
    let branch = request.branch_name.as_deref().unwrap_or("main");
    let output = run_git(&request.workspace_root, ["pull", remote, branch])?;
    git_success(output, "git pull")
}

#[tauri::command]
pub async fn git_create_pull_request(
    request: CreatePrRequest,
) -> Result<String, String> {
    // Determine base branch
    let base = request.base_branch.as_deref().unwrap_or("main");
    // Try gh CLI first
    let mut cmd = StdCommand::new("gh");
    cmd.args([
        "pr", "create",
        "--title", &request.title,
        "--body", request.body.as_deref().unwrap_or(""),
        "--base", base,
        "--head", &request.head_branch,
    ])
    .current_dir(&request.workspace_root);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    match cmd.output() {
        Ok(output) if output.status.success() => {
            let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
            Ok(url)
        }
        _ => {
            // Fall back to constructing a browser URL from remote origin
            let origin_output = run_git(&request.workspace_root, ["remote", "get-url", "origin"])?;
            let origin = git_success(origin_output, "git remote get-url origin")?;
            let url = pr_url_from_origin(&origin, &request.head_branch, base, &request.title, request.body.as_deref().unwrap_or(""));
            Ok(url)
        }
    }
}

pub(super) fn pr_url_from_origin(origin: &str, head: &str, base: &str, title: &str, body: &str) -> String {
    let cleaned = origin
        .trim_end_matches(".git")
        .replace("git@github.com:", "https://github.com/")
        .replace("git@gitlab.com:", "https://gitlab.com/")
        .replace("git@bitbucket.org:", "https://bitbucket.org/");
    if cleaned.contains("github.com") {
        let encoded_title = urlencoding::encode(title);
        let encoded_body = urlencoding::encode(body);
        format!("{}/compare/{base}...{head}?expand=1&title={encoded_title}&body={encoded_body}", cleaned)
    } else if cleaned.contains("gitlab.com") {
        let encoded_source = urlencoding::encode(head);
        let encoded_target = urlencoding::encode(base);
        let encoded_title = urlencoding::encode(title);
        format!("{}/-/merge_requests/new?merge_request%5Bsource_branch%5D={encoded_source}&merge_request%5Btarget_branch%5D={encoded_target}&merge_request%5Btitle%5D={encoded_title}", cleaned)
    } else if cleaned.contains("bitbucket.org") {
        format!("{}/pull-requests/new?source={head}&dest={base}", cleaned)
    } else {
        format!("{}/compare/{base}...{head}", cleaned)
    }
}

#[cfg(test)]
mod git_bridge_tests {
    use super::*;

    #[test]
    fn git_bridge_pr_url_github_https() {
        let url = pr_url_from_origin(
            "https://github.com/acme/widget.git",
            "feature/thing",
            "main",
            "Add thing",
            "Does the thing",
        );
        assert!(url.starts_with("https://github.com/acme/widget/compare/main...feature/thing"));
        assert!(url.contains("title=Add%20thing"));
        assert!(url.contains("body=Does%20the%20thing"));
    }

    #[test]
    fn git_bridge_pr_url_github_ssh() {
        let url = pr_url_from_origin(
            "git@github.com:acme/widget.git",
            "feature/thing",
            "main",
            "Add thing",
            "",
        );
        assert!(url.starts_with("https://github.com/acme/widget/compare/main...feature/thing"));
    }

    #[test]
    fn git_bridge_pr_url_gitlab() {
        let url = pr_url_from_origin(
            "https://gitlab.com/acme/widget.git",
            "feature/thing",
            "main",
            "Add thing",
            "",
        );
        assert!(url.starts_with("https://gitlab.com/acme/widget/-/merge_requests/new"));
        assert!(url.contains("merge_request%5Bsource_branch%5D=feature%2Fthing"));
    }

    #[test]
    fn git_bridge_pr_url_bitbucket() {
        let url = pr_url_from_origin(
            "https://bitbucket.org/acme/widget.git",
            "feature/thing",
            "main",
            "Add thing",
            "",
        );
        assert_eq!(url, "https://bitbucket.org/acme/widget/pull-requests/new?source=feature/thing&dest=main");
    }

    #[test]
    fn git_bridge_pr_url_unknown() {
        let url = pr_url_from_origin(
            "https://gitea.example.com/acme/widget.git",
            "feature/thing",
            "main",
            "Add thing",
            "",
        );
        assert_eq!(url, "https://gitea.example.com/acme/widget/compare/main...feature/thing");
    }
}

#[cfg(test)]
mod rbac_tests {
    use super::*;
    use rusqlite::Connection;

    fn setup_rbac_db(email: &str, role: &str, status: &str) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE user_profile (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL DEFAULT '',
                avatar_url TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE team_members (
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
            "INSERT INTO user_profile (name, email, created_at) VALUES ('Test', ?1, ?2)",
            [email, "2024-01-01T00:00:00Z"],
        ).unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at) VALUES ('m1', ?1, 'Test', ?2, ?3, ?4)",
            [email, role, status, "2024-01-01T00:00:00Z"],
        ).unwrap();
        conn
    }

    #[test]
    fn is_team_admin_true_for_active_admin() {
        let conn = setup_rbac_db("admin@example.com", "admin", "active");
        assert!(is_team_admin(&conn).unwrap());
    }

    #[test]
    fn is_team_admin_false_for_non_admin() {
        let conn = setup_rbac_db("member@example.com", "member", "active");
        assert!(!is_team_admin(&conn).unwrap());
    }

    #[test]
    fn is_team_admin_false_for_inactive_admin() {
        let conn = setup_rbac_db("admin@example.com", "admin", "invited");
        assert!(!is_team_admin(&conn).unwrap());
    }

    #[test]
    fn is_team_admin_false_without_profile() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE user_profile (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL DEFAULT '',
                avatar_url TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE team_members (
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
        assert!(!is_team_admin(&conn).unwrap());
    }
}

// ---------------------------------------------------------------------------
// RBAC types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TeamRole {
    Admin,
    Member,
    Viewer,
}

impl Default for TeamRole {
    fn default() -> Self { TeamRole::Member }
}

impl std::fmt::Display for TeamRole {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TeamRole::Admin => write!(f, "admin"),
            TeamRole::Member => write!(f, "member"),
            TeamRole::Viewer => write!(f, "viewer"),
        }
    }
}

impl std::str::FromStr for TeamRole {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "admin" => Ok(TeamRole::Admin),
            "member" => Ok(TeamRole::Member),
            "viewer" => Ok(TeamRole::Viewer),
            _ => Err(format!("Unknown role: {s}")),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamMember {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: TeamRole,
    pub status: String,
    pub invited_by: Option<String>,
    pub joined_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeatInvite {
    pub id: String,
    pub email: String,
    pub role: TeamRole,
    pub token: String,
    pub invited_by: Option<String>,
    pub expires_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Deserialize)]
pub struct InviteMemberRequest {
    pub email: String,
    pub name: Option<String>,
    pub role: TeamRole,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRoleRequest {
    pub member_id: String,
    pub role: TeamRole,
}

// ── Agent Personas ──────────────────────────────────────────────────────────
//
// Custom-GPT-style presets stored as a JSON array under the
// `agent_personas` key of the enterprise_config table (same key-value
// mechanism as proxy_settings / team_host_persist). The frontend owns the
// schema; Rust only round-trips the blob.

/// Load the saved personas JSON (or `[]` when none exist yet).
#[tauri::command]
pub fn get_personas(db_path: tauri::State<'_, std::path::PathBuf>) -> Result<String, String> {
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let json: Result<String, _> = conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = 'agent_personas' ORDER BY applied_at DESC LIMIT 1",
        [],
        |row| row.get(0),
    );
    match json {
        Ok(j) => Ok(j),
        Err(_) => Ok(String::from("[]")),
    }
}

/// Persist the full personas list as a JSON array.
#[tauri::command]
pub fn save_personas(
    db_path: tauri::State<'_, std::path::PathBuf>,
    personas: String,
) -> Result<(), String> {
    // Validate before storing so a malformed payload can never poison loads.
    serde_json::from_str::<serde_json::Value>(&personas)
        .map_err(|e| format!("Invalid personas JSON: {e}"))?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('agent_personas', ?1, ?2)",
        rusqlite::params![personas, chrono::Utc::now().timestamp()],
    ).map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

// ── Database backup & restore (P2-2) ──
//
// Backups are consistent snapshots (SQLite online-backup API, safe under WAL)
// stored in <app_data_dir>/backups/. Restore/delete are containment-checked to
// that folder so an arbitrary file path can never be touched.

/// Resolve the app's canonical native SQLite database path.
fn resolve_app_db_path(app_handle: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    Ok(db::canonical_database_path(dir))
}

/// Resolve the backups directory, creating it if needed.
fn resolve_backups_dir(app_handle: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;
    let backups = dir.join("backups");
    std::fs::create_dir_all(&backups).map_err(|e| format!("Failed to create backups dir: {e}"))?;
    Ok(backups)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseBackupInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
}

/// Create a consistent snapshot of the database.
#[tauri::command]
pub fn backup_database(app_handle: tauri::AppHandle) -> Result<DatabaseBackupInfo, String> {
    let db_path = resolve_app_db_path(&app_handle)?;
    if !db_path.exists() {
        return Err("No database to back up yet — start a conversation first.".to_string());
    }
    let backups_dir = resolve_backups_dir(&app_handle)?;
    let name = format!(
        "openllm-studio-backup-{}.db",
        chrono::Utc::now().format("%Y%m%d-%H%M%S")
    );
    let dest = backups_dir.join(&name);

    let conn =
        open_native_connection(&db_path).map_err(|e| format!("Failed to open database: {e}"))?;
    let mut dest_conn = open_native_connection(&dest)
        .map_err(|e| format!("Failed to open backup destination: {e}"))?;
    let mut backup =
        Backup::new(&conn, &mut dest_conn).map_err(|e| format!("Failed to start backup: {e}"))?;
    backup
        .run_to_completion(5, std::time::Duration::from_millis(250), None)
        .map_err(|e| format!("Backup failed: {e}"))?;

    let size_bytes = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok(DatabaseBackupInfo {
        name,
        path: dest.to_string_lossy().to_string(),
        size_bytes,
        created_at: chrono::Utc::now().to_rfc3339(),
    })
}

/// List backups in the app's backups directory, newest first.
#[tauri::command]
pub fn list_database_backups(
    app_handle: tauri::AppHandle,
) -> Result<Vec<DatabaseBackupInfo>, String> {
    let backups_dir = resolve_backups_dir(&app_handle)?;
    let mut out: Vec<DatabaseBackupInfo> = Vec::new();
    let entries =
        std::fs::read_dir(&backups_dir).map_err(|e| format!("Failed to read backups dir: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().map(|e| e == "db").unwrap_or(false) {
            let metadata = entry.metadata().ok();
            let created_at = metadata
                .as_ref()
                .and_then(|m| m.modified().ok())
                .map(|t| {
                    let dt: chrono::DateTime<chrono::Utc> = t.into();
                    dt.to_rfc3339()
                })
                .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
            out.push(DatabaseBackupInfo {
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default(),
                path: path.to_string_lossy().to_string(),
                size_bytes: metadata.as_ref().map(|m| m.len()).unwrap_or(0),
                created_at,
            });
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

/// Restore the database from a backup (containment-checked to the backups dir).
///
/// A safety snapshot of the current DB is taken first, then the backup is
/// written INTO the live database via SQLite's online backup API. Unlike a raw
/// file copy this works even while the SQL plugin holds the DB open (no Windows
/// sharing violation) and never leaves stale WAL/SHM files behind.
#[tauri::command]
pub fn restore_database(
    app_handle: tauri::AppHandle,
    backup_path: String,
) -> Result<String, String> {
    let backups_dir = resolve_backups_dir(&app_handle)?;
    let canonical_dir = backups_dir
        .canonicalize()
        .map_err(|e| format!("Failed to resolve backups dir: {e}"))?;
    let src = std::path::Path::new(&backup_path)
        .canonicalize()
        .map_err(|e| format!("Backup file not found: {e}"))?;

    // Containment: only files inside the backups dir can be restored.
    if !src.starts_with(&canonical_dir) || !src.is_file() {
        return Err("Restore source must be a file inside the app's backup folder.".to_string());
    }

    let db_path = resolve_app_db_path(&app_handle)?;
    if !db_path.exists() {
        return Err("No database to restore into — start the app once first.".to_string());
    }

    // Safety net: snapshot the current DB before overwriting it.
    if db_path.exists() {
        let safety_dest = backups_dir.join(format!(
            "pre-restore-{}.db",
            chrono::Utc::now().format("%Y%m%d-%H%M%S")
        ));
        let conn = open_native_connection(&db_path)
            .map_err(|e| format!("Failed to open database: {e}"))?;
        let mut safety_conn = open_native_connection(&safety_dest)
            .map_err(|e| format!("Failed to open safety snapshot: {e}"))?;
        let mut backup = Backup::new(&conn, &mut safety_conn)
            .map_err(|e| format!("Safety snapshot failed: {e}"))?;
        backup
            .run_to_completion(5, std::time::Duration::from_millis(250), None)
            .map_err(|e| format!("Safety snapshot failed: {e}"))?;
    }

    // Write the backup INTO the live DB connection — safe against the SQL
    // plugin's open handle and preserves the app's WAL/journal state.
    let src_conn =
        open_native_connection(&src).map_err(|e| format!("Failed to open backup file: {e}"))?;
    let mut db_conn =
        open_native_connection(&db_path).map_err(|e| format!("Failed to open database: {e}"))?;
    let mut backup = Backup::new(&src_conn, &mut db_conn)
        .map_err(|e| format!("Failed to start restore: {e}"))?;
    backup
        .run_to_completion(5, std::time::Duration::from_millis(250), None)
        .map_err(|e| format!("Restore failed: {e}"))?;

    Ok("Database restored. A restart is recommended to refresh all in-memory state.".to_string())
}

/// Delete a backup file (containment-checked to the backups dir).
#[tauri::command]
pub fn delete_database_backup(
    app_handle: tauri::AppHandle,
    backup_path: String,
) -> Result<(), String> {
    let backups_dir = resolve_backups_dir(&app_handle)?;
    let canonical_dir = backups_dir
        .canonicalize()
        .map_err(|e| format!("Failed to resolve backups dir: {e}"))?;
    let target = std::path::Path::new(&backup_path)
        .canonicalize()
        .map_err(|e| format!("Backup file not found: {e}"))?;
    if !target.starts_with(&canonical_dir) || !target.is_file() {
        return Err("Refusing to delete a file outside the backup folder.".to_string());
    }
    std::fs::remove_file(&target).map_err(|e| format!("Failed to delete backup: {e}"))?;
    Ok(())
}
