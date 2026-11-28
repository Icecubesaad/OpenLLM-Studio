use crate::mcp::config;
use crate::mcp::config::McpServerConfig;
use crate::mcp::manager::{
    decode_namespace_component, namespace_tool_name, try_namespace_tool_name, McpManager,
    McpStartResult,
};
use crate::permissions::Permission;
use crate::policy::WorkspaceState;
use std::path::Path;
use tokio::sync::{Mutex as AsyncMutex, MutexGuard as AsyncMutexGuard};

/// Serializes "governance validation -> manager start/test" against every
/// in-process MCP config mutation (`mcp_save_config` and
/// `mcp_import_from_claude_cursor` take the same gate). `McpManager` re-reads
/// the merged config from disk inside its own operation lock, so holding this
/// gate across that call closes the renderer-controlled TOCTOU window between
/// validating one config and starting from another.
static MCP_CONFIG_GATE: AsyncMutex<()> = AsyncMutex::const_new(());

struct GovernedConfigGuard {
    _gate: AsyncMutexGuard<'static, ()>,
    config: crate::mcp::config::McpConfig,
}

/// Load and governance-validate the merged config, keeping the config gate
/// held until the caller has finished the manager operation.
async fn governed_config_for_operation(
    db_path: &Path,
    root: Option<&str>,
) -> Result<GovernedConfigGuard, String> {
    let gate = MCP_CONFIG_GATE.lock().await;
    let config = config::load_merged_config(root)?;
    enforce_mcp_governance(db_path, &config.servers)?;
    Ok(GovernedConfigGuard {
        _gate: gate,
        config,
    })
}

/// Detect an out-of-band config swap that happened after validation but before
/// the manager's own disk reload. The gate covers in-process writers; this
/// check additionally catches a config replaced by another process.
fn config_unchanged_since_validation(
    db_path: &Path,
    root: Option<&str>,
    validated: &crate::mcp::config::McpConfig,
) -> Result<(), String> {
    let current = config::load_merged_config(root)?;
    if current.servers != validated.servers {
        return Err(
            "MCP config changed between governance validation and server start; \
             refusing to run unverified servers"
                .to_string(),
        );
    }
    enforce_mcp_governance(db_path, &current.servers)
}

/// Detect well-known launchers that can fetch remote code at start time.
///
/// This is only used to make the governance error message more precise:
/// [`validate_governed_servers`] requires an exact `version_pin` and `sha256`
/// for **every** command form, because a local interpreter, an unpinned Docker
/// tag or a plain `npx <pkg>` is just as mutable as `npx -y <pkg>`.
fn is_unpinned_fetch(command: &str, args: &[String]) -> bool {
    let base = Path::new(command)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(command)
        .to_ascii_lowercase();
    let base = base.strip_suffix(".exe").unwrap_or(&base);
    let base = base.strip_suffix(".cmd").unwrap_or(base);

    // Node/JS, Python, Rust, Go, Deno and container launchers.
    const FETCHERS: &[&str] = &[
        "npx", "bunx", "npm", "yarn", "pnpm", "bun", "uvx", "pipx", "pip",
        "pip3", "cargo", "go", "deno", "docker", "podman",
    ];
    if FETCHERS.contains(&base) {
        return true;
    }
    // `python -m pip ...` / `python -m <pkg>` can fetch at launch too.
    if base.starts_with("python")
        && args
            .iter()
            .any(|arg| arg == "pip" || arg.starts_with("install"))
    {
        return true;
    }
    // The classic `npx -y` / `npx --yes` form, including renamed binaries.
    args.iter().any(|arg| arg == "-y" || arg == "--yes")
}

/// Pure validation of governed MCP registry entries. Standalone installs never
/// call this function; governed installs fail closed on any unapproved or
/// unpinned server.
fn validate_governed_servers(servers: &[McpServerConfig]) -> Result<(), String> {
    for server in servers {
        if !server.approved {
            return Err(format!(
                "MCP server '{}' is not approved by an administrator; an owner/admin must review it before it can start.",
                server.name
            ));
        }
        if server.approved_by.as_deref().unwrap_or("").trim().is_empty()
            || server
                .approved_at
                .as_deref()
                .unwrap_or("")
                .trim()
                .is_empty()
        {
            return Err(format!(
                "MCP server '{}' is missing approval metadata (approved_by / approved_at).",
                server.name
            ));
        }
        // Every server command form must be pinned under governance — not just
        // detected `npx -y` fetches. An interpreter, local script or container
        // image whose version is not pinned can pull different code on every
        // launch, so there is no exempt launch path.
        let pin_missing = server
            .version_pin
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty();
        let sha_missing = server.sha256.as_deref().unwrap_or("").trim().is_empty();
        if pin_missing || sha_missing {
            let missing = if pin_missing && sha_missing {
                "a version_pin and sha256"
            } else if pin_missing {
                "a version_pin"
            } else {
                "a sha256"
            };
            let fetch_note = if is_unpinned_fetch(&server.command, &server.args) {
                " (this is a package-fetch launcher such as 'npx -y')"
            } else {
                ""
            };
            return Err(format!(
                "MCP server '{}' is missing {missing}; every server must have a version_pin and sha256 under governance{fetch_note}.",
                server.name
            ));
        }
    }
    Ok(())
}

/// Governance gate shared by MCP start and config-save commands.
fn enforce_mcp_governance(db_path: &Path, servers: &[McpServerConfig]) -> Result<(), String> {
    use crate::team_host::rbac as rbac;

    let conn = rbac::open_governance_db(db_path)?;
    if !rbac::governance_configured(&conn) {
        // Dev / standalone behaviour is deliberately unchanged.
        return Ok(());
    }
    // The actor is resolved from the signed licence / SSO session inside rbac;
    // a renderer-supplied email claim is never trusted under governance.
    let actor = rbac::resolve_authoritative_claim(&conn);
    rbac::require_permission(&conn, &actor, rbac::Permission::PolicyWrite)
        .map_err(|e| e.to_string())?;
    validate_governed_servers(servers)
}

#[tauri::command]
pub async fn mcp_list_servers(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::mcp::McpServerStatus>, String> {
    let _transition = workspace_state.lock_transition().await;
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.list_servers(Some(&root)).await
}

#[tauri::command]
pub async fn mcp_start_all(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<McpStartResult, String> {
    let _transition = workspace_state.lock_transition().await;
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    let governed = governed_config_for_operation(manager.db_path(), Some(&root)).await?;
    let result = manager.start_all(Some(&root)).await;
    if let Err(error) = config_unchanged_since_validation(
        manager.db_path(),
        Some(&root),
        &governed.config,
    ) {
        // Roll back anything this call started from the swapped config.
        for name in &result.started {
            let _ = manager.stop_server(name, Some(&root)).await;
        }
        return Err(error);
    }
    Ok(result)
}

#[tauri::command]
pub async fn mcp_start_server(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let _transition = workspace_state.lock_transition().await;
    // Subscription gating: enforced in Rust only when gating_enabled() is on
    // (env OPENLLM_ENFORCE_GATING=1). While off, feature gates pass through
    // AND the per-tier active-server cap is not applied, so the free product
    // stays fully free. See SUBSCRIPTION_GATING.md.
    license_manager.require_feature(crate::license_manager::Feature::McpServers)?;
    if license_manager.gating_enabled() {
        // Check active server count against tier limit
        let root = workspace_state.get()?;
        let root = root.to_string_lossy().into_owned();
        let active = manager.list_servers(Some(&root)).await.unwrap_or_default();
        let active_count = active.iter().filter(|s| s.running).count() as u32;
        let max = license_manager.max_active_mcp_servers();
        if active_count >= max {
            return Err(format!(
                "MCP server limit reached. Your current tier allows {max} active servers. \
                 Upgrade to Pro for unlimited servers."
            ));
        }
    }
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    let governed = governed_config_for_operation(manager.db_path(), Some(&root)).await?;
    let result = manager.start_one(&name, Some(&root)).await;
    if let Err(error) = config_unchanged_since_validation(
        manager.db_path(),
        Some(&root),
        &governed.config,
    ) {
        let _ = manager.stop_server(&name, Some(&root)).await;
        return Err(error);
    }
    result
}

#[tauri::command]
pub async fn mcp_test_connection(
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let _transition = workspace_state.lock_transition().await;
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    // A connection test spawns/probes the configured server, so it is a start
    // path for governance purposes and must be gated like start_one.
    let governed = governed_config_for_operation(manager.db_path(), Some(&root)).await?;
    let result = manager.test_connection(&name, Some(&root)).await;
    if let Err(error) = config_unchanged_since_validation(
        manager.db_path(),
        Some(&root),
        &governed.config,
    ) {
        let _ = manager.stop_server(&name, Some(&root)).await;
        return Err(error);
    }
    result
}

#[tauri::command]
pub async fn mcp_stop_server(
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let _transition = workspace_state.lock_transition().await;
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.stop_server(&name, Some(&root)).await
}

#[tauri::command]
pub async fn mcp_list_tools(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::mcp::McpDiscoveredTool>, String> {
    let _transition = workspace_state.lock_transition().await;
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.list_all_tools(Some(&root)).await
}

fn exact_mcp_permission(
    policy: &crate::policy::Policy,
    server_name: &str,
    tool_name: &str,
) -> Result<Option<Permission>, String> {
    let key = try_namespace_tool_name(server_name, tool_name)?;
    Ok(policy.load_permissions()?.get(&key).cloned())
}

fn mcp_permission_allows(permission: Option<Permission>) -> bool {
    permission == Some(Permission::Allow)
}

fn mcp_authorization_allows(permission: Option<Permission>, one_shot_allowed: bool) -> bool {
    permission != Some(Permission::Deny) && (mcp_permission_allows(permission) || one_shot_allowed)
}

async fn request_native_tool_approval(
    app_handle: tauri::AppHandle,
    server_name: String,
    tool_name: String,
    workspace_root: String,
) -> Result<(), String> {
    let message = format!(
        "Allow MCP tool '{}' from server '{}' to run once in workspace '{}'?",
        tool_name, server_name, workspace_root
    );
    tokio::task::spawn_blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

        let approved = app_handle
            .dialog()
            .message(message)
            .title("MCP tool approval")
            .buttons(MessageDialogButtons::YesNo)
            .blocking_show();
        if approved {
            Ok(())
        } else {
            Err("MCP one-shot authorization was denied".to_string())
        }
    })
    .await
    .map_err(|error| format!("MCP approval request failed: {}", error))?
}

#[tauri::command]
pub async fn mcp_call_tool(
    manager: tauri::State<'_, McpManager>,
    server_name: String,
    tool_name: String,
    arguments: serde_json::Value,
    workspace_root: String,
    approval_token: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    mcp_call_tool_inner(
        &manager,
        &server_name,
        &tool_name,
        arguments,
        &workspace_root,
        approval_token.as_deref(),
        &workspace_state,
    )
    .await
}

#[tauri::command]
pub async fn mcp_authorize_tool_once(
    manager: tauri::State<'_, McpManager>,
    server_name: String,
    tool_name: String,
    workspace_root: String,
    app_handle: tauri::AppHandle,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    let _transition = workspace_state.lock_transition().await;
    let binding = workspace_state.require_exact_workspace_binding(&workspace_root)?;
    let workspace_root = binding.root.clone();
    let server_name = decode_namespace_component(&server_name)?;
    let tool_name = decode_namespace_component(&tool_name)?;
    request_native_tool_approval(
        app_handle,
        server_name.clone(),
        tool_name.clone(),
        workspace_root.to_string_lossy().into_owned(),
    )
    .await?;
    workspace_state.ensure_binding(&binding)?;
    let token = manager
        .authorize_tool_once(&server_name, &tool_name, &workspace_root.to_string_lossy())
        .await?;
    workspace_state.ensure_binding(&binding)?;
    Ok(token)
}

pub(crate) async fn mcp_call_tool_inner(
    manager: &McpManager,
    server_name: &str,
    tool_name: &str,
    arguments: serde_json::Value,
    workspace_root: &str,
    approval_token: Option<&str>,
    workspace_state: &WorkspaceState,
) -> Result<String, String> {
    let _transition = workspace_state.lock_transition().await;
    let binding = workspace_state.require_exact_workspace_binding(workspace_root)?;
    let canonical_workspace = binding.root.to_string_lossy().into_owned();
    let server_name = decode_namespace_component(server_name)?;
    let tool_name = decode_namespace_component(tool_name)?;

    let policy = crate::policy::Policy::new(&canonical_workspace)?;
    let permission = exact_mcp_permission(&policy, &server_name, &tool_name)?;
    workspace_state.ensure_binding(&binding)?;
    if permission == Some(Permission::Deny) {
        return Err(format!(
            "MCP tool '{}' requires an exact 'allow' permission or a valid one-shot approval in the active workspace.",
            namespace_tool_name(&server_name, &tool_name)
        ));
    }
    // Consumption happens before discovery or transport invocation. A failed
    // downstream call therefore cannot be replayed with the token.
    let one_shot_allowed = match approval_token {
        Some(token) => {
            manager
                .consume_tool_authorization(token, &server_name, &tool_name, &canonical_workspace)
                .await
        }
        None => false,
    };
    if !mcp_authorization_allows(permission, one_shot_allowed) {
        return Err(format!(
            "MCP tool '{}' requires an exact 'allow' permission or a valid one-shot approval in the active workspace.",
            namespace_tool_name(&server_name, &tool_name)
        ));
    }
    workspace_state.ensure_binding(&binding)?;

    // Discovery is an authorization boundary: raw IPC cannot invoke an
    // arbitrary server/tool pair merely by guessing its name. Check the exact
    // permission before discovery so a missing permission cannot even trigger
    // a configured server probe.
    manager
        .discovered_tool(&server_name, &tool_name, Some(&canonical_workspace))
        .await?;
    workspace_state.ensure_binding(&binding)?;

    let result = manager
        .call_tool(
            &server_name,
            &tool_name,
            arguments,
            Some(&canonical_workspace),
        )
        .await?;
    workspace_state.ensure_binding(&binding)?;
    Ok(result)
}

/// Require policy:write before exposing MCP config (which contains encrypted
/// credential ciphertext) or the decryption oracle to the renderer.
fn require_secret_admin(db_path: &std::path::Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mcp_get_config(
    db_path: tauri::State<'_, std::path::PathBuf>,
    workspace_root: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<crate::mcp::config::McpConfig, String> {
    require_secret_admin(db_path.as_path())?;
    let _transition = workspace_state.lock_transition().await;
    // M1: return the merged view (user config + per-project overlay).
    let workspace_root = validate_optional_workspace(&workspace_state, workspace_root)?;
    config::load_merged_config(workspace_root.as_deref())
}

#[tauri::command]
pub async fn mcp_import_from_claude_cursor(
    source_path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<String>, String> {
    let _transition = workspace_state.lock_transition().await;
    // Same gate as the start/test paths: a config import must not race a
    // validation that is about to start servers.
    let _config_guard = MCP_CONFIG_GATE.lock().await;
    let workspace_root = workspace_state.require_exact_workspace(&workspace_root)?;
    config::import_from_claude_cursor(&source_path, &workspace_root)
}

#[tauri::command]
pub fn mcp_encrypt_secret(plain: String) -> Result<String, String> {
    crate::secret_vault::encrypt(&plain)
}

#[tauri::command]
pub fn mcp_decrypt_secret(
    db_path: tauri::State<'_, std::path::PathBuf>,
    token: String,
) -> Result<String, String> {
    require_secret_admin(db_path.as_path())?;
    crate::secret_vault::decrypt(&token)
}

#[tauri::command]
pub async fn mcp_get_project_overrides(
    workspace_root: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<String>, String> {
    let _transition = workspace_state.lock_transition().await;
    let workspace_root = validate_optional_workspace(&workspace_state, workspace_root)?;
    Ok(config::project_override_names(workspace_root.as_deref()))
}

#[tauri::command]
pub async fn mcp_save_config(
    manager: tauri::State<'_, McpManager>,
    config: crate::mcp::config::McpConfig,
    workspace_root: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let _transition = workspace_state.lock_transition().await;
    // Hold the config gate across the write so no validated start path can
    // reload a different config between its check and the manager operation.
    let _config_guard = MCP_CONFIG_GATE.lock().await;
    let workspace_root = match workspace_root {
        Some(root) => Some(
            workspace_state
                .require_exact_workspace(&root)?
                .to_string_lossy()
                .into_owned(),
        ),
        None => {
            // A missing root intentionally means global config only when no
            // project is active; never let a project edit flatten its overlay.
            if workspace_state.get().is_ok() {
                return Err("workspace_root is required while a workspace is active".to_string());
            }
            None
        }
    };
    enforce_mcp_governance(manager.db_path(), &config.servers)?;
    config::save_config(&config, workspace_root.as_deref())
}

fn validate_optional_workspace(
    workspace_state: &WorkspaceState,
    workspace_root: Option<String>,
) -> Result<Option<String>, String> {
    workspace_root
        .map(|root| {
            workspace_state
                .require_exact_workspace(&root)
                .map(|canonical| canonical.to_string_lossy().into_owned())
        })
        .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn governed_server() -> McpServerConfig {
        McpServerConfig {
            name: "approved-server".to_string(),
            transport: "stdio".to_string(),
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "@scope/pkg@1.2.3".to_string()],
            approved: true,
            approved_by: Some("admin@example.com".to_string()),
            approved_at: Some("2026-11-22T00:00:00Z".to_string()),
            version_pin: Some("@scope/pkg@1.2.3".to_string()),
            sha256: Some("a".repeat(64)),
            ..Default::default()
        }
    }

    #[test]
    fn governed_registry_accepts_approved_and_pinned_server() {
        assert!(validate_governed_servers(&[governed_server()]).is_ok());
    }

    #[test]
    fn connection_test_governance_gate_rejects_unapproved_server() {
        // `mcp_test_connection` now runs the same gate as the start paths.
        let dir = tempdir().unwrap();
        let db = dir.path().join("gov.db");
        let conn = crate::team_host::rbac::open_governance_db(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS user_profile (id INTEGER PRIMARY KEY, email TEXT);
             CREATE TABLE IF NOT EXISTS team_members (
                 email TEXT, role TEXT, status TEXT, joined_at INTEGER
             );
             CREATE TABLE IF NOT EXISTS licenses_v2 (
                 email TEXT, metadata TEXT, expires_at INTEGER,
                 activated_at INTEGER, seat_limit INTEGER
             );
             CREATE TABLE IF NOT EXISTS sso_sessions (email TEXT, expires_at INTEGER);",
        )
        .unwrap();
        conn.execute(
            "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO team_members (email, role, status, joined_at)
             VALUES ('owner@example.com', 'admin', 'active', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO user_profile (id, email) VALUES (1, 'owner@example.com')",
            [],
        )
        .unwrap();

        assert!(enforce_mcp_governance(&db, &[governed_server()]).is_ok());
        let mut unapproved = governed_server();
        unapproved.approved = false;
        let error = enforce_mcp_governance(&db, &[unapproved]).unwrap_err();
        assert!(error.contains("not approved"), "{error}");
    }

    #[test]
    fn governed_registry_rejects_unapproved_server() {
        let mut server = governed_server();
        server.approved = false;
        let error = validate_governed_servers(&[server]).unwrap_err();
        assert!(error.contains("not approved"), "{error}");
    }

    #[test]
    fn governed_registry_rejects_approval_without_metadata() {
        let mut server = governed_server();
        server.approved_by = None;
        let error = validate_governed_servers(&[server]).unwrap_err();
        assert!(error.contains("approval metadata"), "{error}");
    }

    #[test]
    fn governed_registry_rejects_unpinned_npx_fetch() {
        let mut server = governed_server();
        server.version_pin = None;
        let error = validate_governed_servers(&[server]).unwrap_err();
        assert!(error.contains("npx -y"), "{error}");

        let mut server = governed_server();
        server.sha256 = None;
        assert!(validate_governed_servers(&[server]).is_err());
    }

    #[test]
    fn every_command_form_requires_pins_under_governance() {
        // A bare `npx <pkg>` (no -y) and a plain local interpreter are both
        // mutable launch paths: governance must require pins for all of them.
        let mut bare_npx = governed_server();
        bare_npx.args = vec!["@scope/pkg@1.2.3".to_string()];
        bare_npx.version_pin = None;
        let error = validate_governed_servers(&[bare_npx]).unwrap_err();
        assert!(error.contains("version_pin and sha256"), "{error}");

        let mut local_node = governed_server();
        local_node.command = "node".to_string();
        local_node.args = vec!["server.js".to_string()];
        local_node.sha256 = None;
        let error = validate_governed_servers(&[local_node]).unwrap_err();
        assert!(error.contains("sha256"), "{error}");

        // With both pins present, any command form is accepted.
        let mut pinned_node = governed_server();
        pinned_node.command = "node".to_string();
        pinned_node.args = vec!["server.js".to_string()];
        assert!(validate_governed_servers(&[pinned_node]).is_ok());
    }

    #[test]
    fn raw_mcp_permission_does_not_fall_back_to_bare_tool_name() {
        let workspace = tempdir().unwrap();
        std::fs::create_dir_all(workspace.path().join(".openllm")).unwrap();
        std::fs::write(
            workspace.path().join(".openllm/permissions.json"),
            serde_json::json!({
                "version": 1,
                "tools": { "create_issue": "allow" }
            })
            .to_string(),
        )
        .unwrap();
        let policy = crate::policy::Policy::new(workspace.path()).unwrap();
        assert_eq!(
            exact_mcp_permission(&policy, "github", "create_issue").unwrap(),
            None
        );
    }

    #[test]
    fn missing_mcp_permission_is_not_allowed() {
        assert!(!mcp_permission_allows(None));
        assert!(!mcp_permission_allows(Some(Permission::Ask)));
        assert!(!mcp_permission_allows(Some(Permission::Deny)));
        assert!(mcp_permission_allows(Some(Permission::Allow)));
    }

    #[test]
    fn one_shot_authorization_respects_allow_deny_and_skip() {
        assert!(mcp_authorization_allows(Some(Permission::Allow), false));
        assert!(!mcp_authorization_allows(Some(Permission::Ask), false));
        assert!(mcp_authorization_allows(Some(Permission::Ask), true));
        assert!(!mcp_authorization_allows(Some(Permission::Deny), true));
    }

    #[test]
    fn encoded_namespace_permission_uses_the_same_exact_key() {
        let workspace = tempdir().unwrap();
        let server = "github__enterprise";
        let tool = "create~issue";
        let key = namespace_tool_name(server, tool);
        std::fs::create_dir_all(workspace.path().join(".openllm")).unwrap();
        std::fs::write(
            workspace.path().join(".openllm/permissions.json"),
            serde_json::json!({ "version": 1, "tools": { key.clone(): "allow" } }).to_string(),
        )
        .unwrap();

        let policy = crate::policy::Policy::new(workspace.path()).unwrap();
        assert_eq!(
            exact_mcp_permission(&policy, server, tool).unwrap(),
            Some(Permission::Allow)
        );
        assert!(key.contains("~"));
    }

    #[test]
    fn unsafe_namespace_permission_round_trips_through_the_exact_key() {
        let workspace = tempdir().unwrap();
        let server = "服务/production";
        let tool = "工具 name";
        let key = namespace_tool_name(server, tool);
        std::fs::create_dir_all(workspace.path().join(".openllm")).unwrap();
        std::fs::write(
            workspace.path().join(".openllm/permissions.json"),
            serde_json::json!({ "version": 1, "tools": { key: "allow" } }).to_string(),
        )
        .unwrap();

        let policy = crate::policy::Policy::new(workspace.path()).unwrap();
        assert_eq!(
            exact_mcp_permission(&policy, server, tool).unwrap(),
            Some(Permission::Allow)
        );
    }
}
