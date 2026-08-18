use crate::mcp::config;
use crate::mcp::manager::{McpManager, McpStartResult};
use crate::permissions::Permission;
use crate::policy::{require_workspace_within_allowed, WorkspaceState};

#[tauri::command]
pub async fn mcp_list_servers(
    manager: tauri::State<'_, McpManager>,
) -> Result<Vec<crate::mcp::McpServerStatus>, String> {
    manager.list_servers().await
}

#[tauri::command]
pub async fn mcp_start_all(
    manager: tauri::State<'_, McpManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<McpStartResult, String> {
    let root = workspace_state.get().ok().map(|p| p.to_string_lossy().to_string());
    Ok(manager.start_all(root.as_deref()).await)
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
        let active = manager.list_servers().await.unwrap_or_default();
        let active_count = active.iter().filter(|s| s.running).count() as u32;
        let max = license_manager.max_active_mcp_servers();
        if active_count >= max {
            return Err(format!(
                "MCP server limit reached. Your current tier allows {max} active servers. \
                 Upgrade to Pro for unlimited servers."
            ));
        }
    }
    let root = workspace_state.get().ok().map(|p| p.to_string_lossy().to_string());
    manager.start_one(&name, root.as_deref()).await
}

#[tauri::command]
pub async fn mcp_test_connection(
    manager: tauri::State<'_, McpManager>,
    name: String,
    workspace_root: Option<String>,
) -> Result<(), String> {
    manager.test_connection(&name, workspace_root.as_deref()).await
}

#[tauri::command]
pub async fn mcp_stop_server(
    manager: tauri::State<'_, McpManager>,
    name: String,
) -> Result<(), String> {
    manager.stop_server(&name).await
}

#[tauri::command]
pub async fn mcp_list_tools(
    manager: tauri::State<'_, McpManager>,
) -> Result<Vec<crate::mcp::McpDiscoveredTool>, String> {
    Ok(manager.list_all_tools().await)
}

/// Returns true if the tool name matches common mutating/external-effect patterns.
///
/// These tools can modify files, run commands, or produce external side effects,
/// so they require an explicit `allow` permission in the workspace permissions file.
fn is_mutating_tool_name(tool_name: &str) -> bool {
    let lower = tool_name.to_lowercase();
    let patterns = [
        "write", "delete", "remove", "create", "edit", "patch", "apply",
        "run", "exec", "shell", "command", "spawn", "kill", "move", "rename", "copy",
    ];
    patterns.iter().any(|p| lower.contains(p))
}

#[tauri::command]
pub async fn mcp_call_tool(
    manager: tauri::State<'_, McpManager>,
    server_name: String,
    tool_name: String,
    arguments: serde_json::Value,
    workspace_root: String,
    workspace_state: tauri::State<'_, WorkspaceState>,
) -> Result<String, String> {
    mcp_call_tool_inner(
        &manager,
        &server_name,
        &tool_name,
        arguments,
        &workspace_root,
        &workspace_state,
    )
    .await
}

pub(crate) async fn mcp_call_tool_inner(
    manager: &McpManager,
    server_name: &str,
    tool_name: &str,
    arguments: serde_json::Value,
    workspace_root: &str,
    workspace_state: &WorkspaceState,
) -> Result<String, String> {
    // Scope guard: the command's workspace must be within the app's workspace.
    let allowed_root = workspace_state.get()?;
    let _ = require_workspace_within_allowed(&allowed_root, workspace_root)?;

    // Permission guard for mutating/external-effect tools.
    if is_mutating_tool_name(tool_name) {
        let policy = crate::policy::Policy::new(workspace_root)?;
        match policy.check_tool_permission(tool_name)? {
            Permission::Allow => {}
            Permission::Deny | Permission::Ask => {
                return Err(format!(
                    "Tool '{}' requires permission in workspace '{}'. Denied from raw invoke.",
                    tool_name, workspace_root
                ));
            }
        }
    }

    manager.call_tool(server_name, tool_name, arguments).await
}

#[tauri::command]
pub fn mcp_get_config(
    workspace_root: Option<String>,
) -> Result<crate::mcp::config::McpConfig, String> {
    // M1: return the merged view (user config + per-project overlay).
    config::load_merged_config(workspace_root.as_deref())
}

#[tauri::command]
pub fn mcp_import_from_claude_cursor(
    source_path: String,
) -> Result<Vec<String>, String> {
    config::import_from_claude_cursor(&source_path)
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
) -> Result<Vec<String>, String> {
    Ok(config::project_override_names(workspace_root.as_deref()))
}

#[tauri::command]
pub fn mcp_save_config(
    config: crate::mcp::config::McpConfig,
) -> Result<(), String> {
    config::save_config(&config)
}
