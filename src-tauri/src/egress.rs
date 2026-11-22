//! Enforced egress guard.
//!
//! A process-global policy gates outbound network performed by the app. A
//! **fresh install** (no persisted `egress_policy` row) now starts in the strict
//! mode: [`EgressPolicy::strict_default`] enables the guard with a safe
//! first-party allowlist. This is the market-ready, air-gap-capable default.
//!
//! Dev escape hatch: set `OPENLLM_DEV_PERMISSIVE_EGRESS=1` to make a fresh
//! install fall back to [`EgressPolicy::permissive`] (`enabled = false`) for
//! local development and integration tests. An *explicitly persisted* policy —
//! including a permissive one — is always honoured and is never overwritten by
//! the fresh-install default. Startup wiring should call [`set_egress_db_path`]
//! and [`load_persisted_policy`] so the persisted choice survives restarts.
//! Without that wiring the in-process default wins.
//!
//! Hosts are parsed with a real URL parser — never substring matching — so
//! `evil-example.com` cannot slip past an allowlist entry of `example.com`.
//! Every decision is logged with the *parsed host only*; full URLs are never
//! logged because they commonly carry API tokens or signed download query
//! strings.

use crate::error::AppError;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// Dev escape hatch: a fresh install stays permissive when this is `1`/`true`.
/// Documented in the module header; never affects an explicitly persisted policy.
pub const DEV_PERMISSIVE_EGRESS_ENV: &str = "OPENLLM_DEV_PERMISSIVE_EGRESS";

/// Destinations required by the app's first-party features. Used by
/// [`EgressPolicy::strict_default`] for a fresh air-gap-capable install.
pub const SAFE_ALLOWLIST: &[&str] = &[
    // Hugging Face model metadata + GGUF downloads (and their LFS CDN hops).
    "huggingface.co",
    "cdn-lfs.huggingface.co",
    "cdn-lfs-us-1.huggingface.co",
    "cas-bridge.xethub.hf.co",
    "xethub.hf.co",
    // Embedded llama.cpp runtime binaries (Cloudflare R2 public bucket).
    "pub-db624e2b2bb447f2b29b8cd6b57e4518.r2.dev",
    // Cloudflare D1 model catalogue.
    "api.cloudflare.com",
    // Optional AI enhancement providers.
    "openrouter.ai",
    "api.anthropic.com",
    "api.openai.com",
    // Optional web-search providers.
    "api.search.brave.com",
    "api.tavily.com",
    "api.search.tinyfish.ai",
    "api.firecrawl.dev",
];

/// Outbound network policy.
///
/// Field-level `#[serde(default)]` keeps partially written persisted policies
/// deserializable (an older row that lacks `deny_all` still loads).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EgressPolicy {
    /// When false, all traffic is allowed (legacy behaviour).
    #[serde(default)]
    pub enabled: bool,
    /// Exact host or `host:port` entries that are permitted.
    #[serde(default)]
    pub allowlist: Vec<String>,
    /// When true, every request is denied regardless of the allowlist.
    #[serde(default)]
    pub deny_all: bool,
}

impl EgressPolicy {
    /// Legacy behaviour: the guard is off and everything is permitted.
    pub fn permissive() -> Self {
        Self {
            enabled: false,
            allowlist: Vec::new(),
            deny_all: false,
        }
    }

    /// Fresh-install / air-gap-ready policy: the guard is ON with a safe
    /// allowlist of first-party endpoints. Anything not listed is denied.
    pub fn strict_default() -> Self {
        Self {
            enabled: true,
            allowlist: SAFE_ALLOWLIST.iter().map(|host| (*host).to_string()).collect(),
            deny_all: false,
        }
    }
}

impl Default for EgressPolicy {
    fn default() -> Self {
        Self::permissive()
    }
}

static POLICY: OnceLock<Mutex<EgressPolicy>> = OnceLock::new();
static POLICY_DB: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn policy_cell() -> &'static Mutex<EgressPolicy> {
    POLICY.get_or_init(|| Mutex::new(EgressPolicy::default()))
}

fn lock_policy() -> std::sync::MutexGuard<'static, EgressPolicy> {
    policy_cell()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn policy_db_cell() -> &'static Mutex<Option<PathBuf>> {
    POLICY_DB.get_or_init(|| Mutex::new(None))
}

/// Remember where the persisted policy lives. `set_egress_policy` mirrors
/// future policy changes to that database. Startup wiring is expected to call
/// this once the app data directory is known.
pub fn set_egress_db_path(path: impl Into<PathBuf>) {
    let mut guard = policy_db_cell().lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(path.into());
}

/// The configured policy database path, if any.
pub fn egress_db_path() -> Option<PathBuf> {
    policy_db_cell()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
}

/// Derive the canonical app database path from a Tauri handle. Used by callers
/// that have an `AppHandle` so the persisted policy can be consulted.
pub fn app_db_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let path = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| crate::db::canonical_database_path(dir))?;
    // Registering here means the first app-aware egress check teaches the
    // process where to persist future `set_egress_policy` changes. This does not
    // load a stored policy into the process at boot: startup must still call
    // `load_persisted_policy` (or rely on `get_egress_policy` reading the row)
    // for enforcement to reflect the persisted policy on a fresh launch.
    set_egress_db_path(path.clone());
    Some(path)
}

// ── Persistence ──────────────────────────────────────────────────────────────

fn ensure_policy_table(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS egress_policy (
             id        INTEGER PRIMARY KEY CHECK (id = 1),
             enabled   INTEGER NOT NULL,
             allowlist TEXT    NOT NULL,
             deny_all  INTEGER NOT NULL
         );",
    )
    .map_err(|e| AppError::DatabaseError(format!("Failed to create egress_policy table: {}", e)))
}

/// Persist a policy to `db_path`, creating the table defensively.
pub fn persist_policy(db_path: &Path, policy: &EgressPolicy) -> Result<(), AppError> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| {
                AppError::DatabaseError(format!("Failed to create policy directory: {}", e))
            })?;
        }
    }
    let conn = Connection::open(db_path)?;
    ensure_policy_table(&conn)?;
    let allowlist = serde_json::to_string(&policy.allowlist)?;
    conn.execute(
        "INSERT INTO egress_policy (id, enabled, allowlist, deny_all) VALUES (1, ?1, ?2, ?3) \
         ON CONFLICT(id) DO UPDATE SET \
             enabled = excluded.enabled, \
             allowlist = excluded.allowlist, \
             deny_all = excluded.deny_all",
        params![policy.enabled as i64, allowlist, policy.deny_all as i64],
    )
    .map_err(|e| AppError::DatabaseError(format!("Failed to persist egress policy: {}", e)))?;
    Ok(())
}

/// Read a persisted row. Returns `None` when there is no row (or the database
/// is unreadable) so callers can fall back to the in-memory policy.
fn read_policy_row(db_path: &Path) -> Option<EgressPolicy> {
    if !db_path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let mut stmt = conn
        .prepare("SELECT enabled, allowlist, deny_all FROM egress_policy WHERE id = 1")
        .ok()?;
    let (enabled, allowlist_json, deny_all): (i64, String, i64) = stmt
        .query_row([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .ok()?;
    Some(EgressPolicy {
        enabled: enabled != 0,
        allowlist: serde_json::from_str(&allowlist_json).unwrap_or_default(),
        deny_all: deny_all != 0,
    })
}

/// Whether the documented dev escape hatch is enabled. Opt-in only: the string
/// must be `1`, `true` or `yes` (case-insensitive).
pub fn dev_permissive_egress_enabled() -> bool {
    std::env::var(DEV_PERMISSIVE_EGRESS_ENV)
        .ok()
        .map(|value| {
            let value = value.trim().to_ascii_lowercase();
            value == "1" || value == "true" || value == "yes"
        })
        .unwrap_or(false)
}

/// Policy used when there is no persisted row (a fresh install). Strict by
/// default; only `OPENLLM_DEV_PERMISSIVE_EGRESS=1` restores the legacy lax
/// behaviour for development/tests.
pub fn default_for_fresh_install() -> EgressPolicy {
    if dev_permissive_egress_enabled() {
        tracing::warn!(
            "[egress] {DEV_PERMISSIVE_EGRESS_ENV} is set: fresh install uses the permissive dev policy"
        );
        EgressPolicy::permissive()
    } else {
        EgressPolicy::strict_default()
    }
}

/// Load the persisted policy. A fresh install with no persisted row gets
/// [`default_for_fresh_install`] (strict unless the dev escape hatch is set).
/// An explicitly persisted row — permissive or otherwise — is always honoured.
pub fn load_persisted_policy(db_path: &Path) -> EgressPolicy {
    match read_policy_row(db_path) {
        Some(policy) => policy,
        None => {
            tracing::debug!("[egress] no persisted policy row; applying fresh-install default");
            default_for_fresh_install()
        }
    }
}

/// Whether an administrator has persisted an egress policy row. Startup uses
/// this to decide between the strict governed default and the legacy
/// permissive fallback, without overwriting an explicit administrator choice.
pub fn has_persisted_policy(db_path: &Path) -> bool {
    read_policy_row(db_path).is_some()
}

// ── Gate ─────────────────────────────────────────────────────────────────────

/// Replace the active policy. Trusted Rust callers only (startup, air-gap
/// configuration, tests). When a policy database has been configured, the
/// change is mirrored to disk.
///
/// Renderer callers MUST go through [`set_egress_policy_command`], which
/// enforces the `policy:write` RBAC permission. This function deliberately has
/// no `#[tauri::command]` attribute so it cannot be invoked over IPC.
pub fn set_egress_policy(policy: EgressPolicy) {
    *lock_policy() = policy.clone();
    if let Some(db) = egress_db_path() {
        if let Err(error) = persist_policy(&db, &policy) {
            tracing::warn!("[egress] failed to persist policy: {}", error);
        }
    }
}

/// Explicitly-named trusted entry point for Rust callers (startup/air-gap).
pub fn set_egress_policy_internal(policy: EgressPolicy) {
    set_egress_policy(policy);
}

/// Verify that the caller may change egress policy.
///
/// The actor is *not* taken from a renderer argument: under governance it is
/// derived from the signed licence by [`crate::team_host::rbac::resolve_authoritative_claim`],
/// so a webview cannot claim an admin email to disable egress. Ungoverned
/// installs keep the historical local-operator allow via
/// `require_actor_permission`.
pub fn require_egress_admin(db_path: &Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|error| error.to_string())
}

/// RBAC-gated Tauri command. Registered under the original IPC name
/// `set_egress_policy` (see `rename`) so the TypeScript call site is unchanged;
/// the `db_path` State argument is injected by Tauri and is not a JS argument.
#[tauri::command(rename = "set_egress_policy")]
pub fn set_egress_policy_command(
    db_path: tauri::State<'_, PathBuf>,
    policy: EgressPolicy,
) -> Result<(), String> {
    require_egress_admin(db_path.as_path())?;
    set_egress_policy_internal(policy);
    Ok(())
}

/// Clone of the active policy. Also exposed as a Tauri command. When a policy
/// database is known, the persisted row is authoritative — but that row is only
/// consulted/reloaded if startup wiring has registered the path (see
/// [`set_egress_db_path`] and [`load_persisted_policy`]). Without it this returns
/// the in-process default, so restart-persistent enforcement is not guaranteed.
#[tauri::command]
pub fn get_egress_policy() -> EgressPolicy {
    if let Some(db) = egress_db_path() {
        if let Some(policy) = read_policy_row(&db) {
            return policy;
        }
    }
    lock_policy().clone()
}

/// Snapshot of the active policy for UI callers.
#[tauri::command]
pub fn egress_snapshot() -> EgressPolicy {
    get_egress_policy()
}

/// Extract a normalized `host` or `host:port` from a URL using a real URL
/// parser. Default ports are omitted, matching bare allowlist entries.
///
/// `reqwest::Url` is the re-exported `url::Url` type already available through
/// the project's existing `reqwest` dependency (no new Cargo dependency).
pub fn parse_host(input: &str) -> Result<String, AppError> {
    let parsed = reqwest::Url::parse(input)
        .map_err(|e| AppError::ParseError(format!("Invalid URL '{}': {}", input, e)))?;
    let host = parsed.host_str().ok_or_else(|| {
        AppError::ParseError(format!("URL '{}' has no host component", input))
    })?;
    let host = host.to_ascii_lowercase();
    match parsed.port() {
        Some(port) => Ok(format!("{}:{}", host, port)),
        None => Ok(host),
    }
}

/// Parse either a full URL or a bare `host[:port]` authority (used for raw TCP
/// targets such as cluster RPC endpoints). Whitespace is rejected so garbage
/// cannot be smuggled through the fallback parser.
pub fn parse_host_or_authority(input: &str) -> Result<String, AppError> {
    if input.trim().is_empty() || input.chars().any(char::is_whitespace) {
        return Err(AppError::ParseError(
            "Empty or malformed network target".to_string(),
        ));
    }
    if input.contains("://") {
        parse_host(input)
    } else {
        parse_host(&format!("tcp://{}", input))
    }
}

/// Normalize a single allowlist entry. Accepts either a bare `host[:port]` or
/// a full URL (`https://host[:port]/...`) for administrator convenience.
fn normalize_entry(entry: &str) -> String {
    let entry = entry.trim();
    if entry.contains("://") {
        parse_host_or_authority(entry).unwrap_or_else(|_| entry.to_ascii_lowercase())
    } else {
        entry.to_ascii_lowercase()
    }
}

fn decision_host(input: &str) -> String {
    parse_host_or_authority(input).unwrap_or_else(|_| "<unparseable-target>".to_string())
}

/// Evaluate a target against a policy, logging an allow/deny decision with the
/// parsed host only (never the full URL, which may carry tokens).
fn is_allowed(policy: &EgressPolicy, target: &str) -> bool {
    if !policy.enabled {
        tracing::debug!("[egress] allow host={} (policy disabled)", decision_host(target));
        return true;
    }
    if policy.deny_all {
        tracing::warn!("[egress] deny host={} (deny_all)", decision_host(target));
        return false;
    }
    let host = match parse_host_or_authority(target) {
        Ok(host) => host,
        Err(_) => {
            tracing::warn!("[egress] deny unparseable target (fail closed)");
            return false;
        }
    };
    let allowed = policy
        .allowlist
        .iter()
        .any(|entry| normalize_entry(entry) == host);
    if allowed {
        tracing::debug!("[egress] allow host={} (allowlist)", host);
    } else {
        tracing::warn!("[egress] deny host={} (not in allowlist)", host);
    }
    allowed
}

/// Public form of the pure policy decision, for tests and diagnostics that
/// want to evaluate a specific policy without touching process-global state.
pub fn is_allowed_by(policy: &EgressPolicy, target: &str) -> bool {
    is_allowed(policy, target)
}

fn ensure_with(policy: &EgressPolicy, target: &str) -> Result<(), AppError> {
    if is_allowed(policy, target) {
        Ok(())
    } else {
        Err(AppError::NetworkError(format!(
            "Egress denied by policy: host '{}' is not permitted",
            decision_host(target)
        )))
    }
}

/// Central gate used by `web_fetch`, `web_search`, and `check_egress_allowed`.
/// Reads the in-memory policy. Fails closed on malformed targets when enabled.
pub fn egress_allowed(url: &str) -> bool {
    is_allowed(&get_egress_policy(), url)
}

/// Gate that returns a descriptive `AppError` when traffic is denied.
pub fn ensure_egress_allowed(url: &str) -> Result<(), AppError> {
    ensure_with(&get_egress_policy(), url)
}

/// DB-aware gate. When `db_path` is supplied and a persisted policy row exists,
/// that policy is enforced; otherwise the process-global policy is used.
pub fn ensure_egress_allowed_for(db_path: Option<&Path>, target: &str) -> Result<(), AppError> {
    let policy = db_path
        .and_then(read_policy_row)
        .unwrap_or_else(get_egress_policy);
    ensure_with(&policy, target)
}

/// Convenience gate for callers holding a Tauri `AppHandle`.
pub fn ensure_egress_allowed_app(app: &tauri::AppHandle, target: &str) -> Result<(), AppError> {
    let db_path = app_db_path(app);
    ensure_egress_allowed_for(db_path.as_deref(), target)
}

/// Redirect policy for every egress-gated reqwest client.
///
/// Gating only the initial URL is not enough: a 302 to a denied host would
/// otherwise open a socket to that host. This policy re-runs
/// [`ensure_egress_allowed`] against *each* redirect target and turns a denial
/// into a request error, so the forbidden hop is never made. The initial
/// request remains gated by the caller via `ensure_egress_allowed*`.
pub fn egress_checked_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let target = attempt.url().as_str();
        match ensure_egress_allowed(target) {
            Ok(()) => attempt.follow(),
            Err(error) => {
                tracing::warn!(
                    host = %decision_host(target),
                    %error,
                    "[egress] blocked redirect to a denied host"
                );
                attempt.error(format!("Egress policy blocked redirect: {error}"))
            }
        }
    })
}

/// Render a reqwest error including its full source chain.
///
/// A redirect blocked by [`egress_checked_redirect_policy`] is attached as a
/// *source* error, so the top-level `Display` text alone hides the egress
/// decision. IPC callers should use this helper when converting reqwest errors
/// to user-facing strings so a blocked hop is reported honestly.
pub fn describe_reqwest_error(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

/// Build a reqwest client whose redirect policy re-checks egress on every hop.
///
/// Every production HTTP client should be created through this helper (or an
/// equivalent `Client::builder().redirect(egress_checked_redirect_policy())`)
/// instead of `Client::new()` / a bare builder. A 302 to a denied host must
/// never open a socket just because the initial URL was allowed.
pub fn gated_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .redirect(egress_checked_redirect_policy())
        .build()
}

/// Tauri command form of `check_url_allowed` semantics. Rings the same gate via
/// `egress_allowed`; `commands.rs` can reuse `egress_allowed` directly.
#[tauri::command]
pub fn check_egress_allowed(url: String) -> bool {
    egress_allowed(&url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_install_defaults_to_strict_unless_dev_escape_hatch() {
        // Env vars are process-global; serialize this test with itself.
        static ENV_LOCK: Mutex<()> = Mutex::new(());
        let _guard = ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("no-row.db");

        std::env::remove_var(DEV_PERMISSIVE_EGRESS_ENV);
        let fresh = load_persisted_policy(&db);
        assert!(fresh.enabled, "a fresh install must be strict by default");
        assert!(!fresh.deny_all);
        assert_eq!(fresh.allowlist, EgressPolicy::strict_default().allowlist);
        assert!(is_allowed(&fresh, "https://huggingface.co/api/models"));
        assert!(!is_allowed(&fresh, "https://not-in-allowlist.example/x"));

        // Documented dev escape hatch restores the legacy permissive policy.
        std::env::set_var(DEV_PERMISSIVE_EGRESS_ENV, "1");
        assert!(dev_permissive_egress_enabled());
        assert_eq!(default_for_fresh_install(), EgressPolicy::permissive());
        assert_eq!(load_persisted_policy(&db), EgressPolicy::permissive());
        std::env::remove_var(DEV_PERMISSIVE_EGRESS_ENV);

        // An explicitly persisted policy always wins, even a permissive one.
        persist_policy(&db, &EgressPolicy::permissive()).unwrap();
        assert_eq!(load_persisted_policy(&db), EgressPolicy::permissive());
    }

    #[test]
    fn strict_default_is_enabled_with_safe_allowlist() {
        let policy = EgressPolicy::strict_default();
        assert!(policy.enabled);
        assert!(!policy.deny_all);
        assert!(policy.allowlist.iter().any(|h| h == "huggingface.co"));
        assert!(is_allowed(&policy, "https://huggingface.co/api/models"));
        assert!(!is_allowed(&policy, "https://unknown.example.net/x"));
    }

    #[test]
    fn partial_persisted_json_deserializes_with_defaults() {
        let policy: EgressPolicy = serde_json::from_str(r#"{"enabled": true}"#).unwrap();
        assert!(policy.enabled);
        assert!(!policy.deny_all);
        assert!(policy.allowlist.is_empty());
    }

    #[test]
    fn bare_authority_targets_are_parsed() {
        assert_eq!(
            parse_host_or_authority("192.168.1.5:50052").unwrap(),
            "192.168.1.5:50052"
        );
        assert!(parse_host_or_authority("not a url").is_err());
    }
}

