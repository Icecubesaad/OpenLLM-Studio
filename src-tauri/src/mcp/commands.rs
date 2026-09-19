use crate::mcp::config;
use crate::mcp::manager::{McpManager, McpStartResult};
use crate::permissions::Permission;
use crate::policy::WorkspaceState;

#[tauri::command]
pub async fn mcp_list_servers(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::mcp::McpServerStatus>, String> {
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.list_servers(Some(&root)).await
}

#[tauri::command]
pub async fn mcp_start_all(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<McpStartResult, String> {
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    Ok(manager.start_all(Some(&root)).await)
}

#[tauri::command]
pub async fn mcp_start_server(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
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
    manager.start_one(&name, Some(&root)).await
}

#[tauri::command]
pub async fn mcp_test_connection(
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.test_connection(&name, Some(&root)).await
}

#[tauri::command]
pub async fn mcp_stop_server(
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.stop_server(&name, Some(&root)).await
}

#[tauri::command]
pub async fn mcp_list_tools(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<crate::mcp::McpDiscoveredTool>, String> {
    let root = workspace_state.get()?;
    let root = root.to_string_lossy().into_owned();
    manager.list_all_tools(Some(&root)).await
}

fn exact_mcp_permission(
    policy: &crate::policy::Policy,
    server_name: &str,
    tool_name: &str,
) -> Result<Option<Permission>, String> {
    let key = format!("mcp_{}__{}", server_name, tool_name);
    Ok(policy.load_permissions()?.get(&key).cloned())
}

fn mcp_permission_allows(permission: Option<Permission>) -> bool {
    permission == Some(Permission::Allow)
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
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    let workspace_root = workspace_state.require_workspace(&workspace_root)?;
    manager
        .authorize_tool_once(
            &server_name,
            &tool_name,
            &workspace_root.to_string_lossy(),
        )
        .await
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
    // Scope guard: the command's workspace must be within the app's workspace.
    let canonical_workspace = workspace_state.require_workspace(workspace_root)?;
    let canonical_workspace = canonical_workspace.to_string_lossy().into_owned();

    let policy = crate::policy::Policy::new(&canonical_workspace)?;
    let permission = exact_mcp_permission(&policy, server_name, tool_name)?;
    // Consumption happens before discovery or transport invocation. A failed
    // downstream call therefore cannot be replayed with the token.
    let one_shot_allowed = match approval_token {
        Some(token) => {
            manager
                .consume_tool_authorization(
                    token,
                    server_name,
                    tool_name,
                    &canonical_workspace,
                )
                .await
        }
        None => false,
    };
    if permission == Some(Permission::Deny)
        || (!mcp_permission_allows(permission) && !one_shot_allowed)
    {
        return Err(format!(
            "MCP tool 'mcp_{}__{}' requires an exact 'allow' permission or a valid one-shot approval in the active workspace.",
            server_name, tool_name
        ));
    }

    // Discovery is an authorization boundary: raw IPC cannot invoke an
    // arbitrary server/tool pair merely by guessing its name. Check the exact
    // permission before discovery so a missing permission cannot even trigger
    // a configured server probe.
    manager
        .discovered_tool(server_name, tool_name, Some(&canonical_workspace))
        .await?;

    manager
        .call_tool(
            server_name,
            tool_name,
            arguments,
            Some(&canonical_workspace),
        )
        .await
}

#[tauri::command]
pub fn mcp_get_config(
    workspace_root: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<crate::mcp::config::McpConfig, String> {
    // M1: return the merged view (user config + per-project overlay).
    let workspace_root = validate_optional_workspace(&workspace_state, workspace_root)?;
    config::load_merged_config(workspace_root.as_deref())
}

#[tauri::command]
pub fn mcp_import_from_claude_cursor(
    source_path: String,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<String>, String> {
    let workspace_root = workspace_state.require_workspace(&workspace_root)?;
    config::import_from_claude_cursor(&source_path, &workspace_root)
}

#[tauri::command]
pub fn mcp_encrypt_secret(plain: String) -> Result<String, String> {
    crate::secret_vault::encrypt(&plain)
}

#[tauri::command]
pub fn mcp_decrypt_secret(token: String) -> Result<String, String> {
    crate::secret_vault::decrypt(&token)
}

#[tauri::command]
pub fn mcp_get_project_overrides(
    workspace_root: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<Vec<String>, String> {
    let workspace_root = validate_optional_workspace(&workspace_state, workspace_root)?;
    Ok(config::project_override_names(workspace_root.as_deref()))
}

#[tauri::command]
pub fn mcp_save_config(
    config: crate::mcp::config::McpConfig,
    workspace_root: Option<String>,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<(), String> {
    let workspace_root = match workspace_root {
        Some(root) => Some(
            workspace_state
                .require_workspace(&root)?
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
    config::save_config(&config, workspace_root.as_deref())
}

fn validate_optional_workspace(
    workspace_state: &WorkspaceState,
    workspace_root: Option<String>,
) -> Result<Option<String>, String> {
    workspace_root
        .map(|root| {
            workspace_state
                .require_workspace(&root)
                .map(|canonical| canonical.to_string_lossy().into_owned())
        })
        .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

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
}
