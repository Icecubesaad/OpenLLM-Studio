use crate::mcp::config;
use crate::mcp::manager::McpManager;

#[tauri::command]
pub fn mcp_list_servers(
    manager: tauri::State<'_, McpManager>,
) -> Result<Vec<crate::mcp::McpServerStatus>, String> {
    manager.list_servers()
}

#[tauri::command]
pub fn mcp_start_all(
    manager: tauri::State<'_, McpManager>,
) -> Result<Vec<String>, String> {
    manager.start_all()
}

#[tauri::command]
pub fn mcp_start_server(
    manager: tauri::State<'_, McpManager>,
    name: String,
) -> Result<(), String> {
    manager.start_one(&name)
}

#[tauri::command]
pub fn mcp_stop_server(
    manager: tauri::State<'_, McpManager>,
    name: String,
) -> Result<(), String> {
    manager.stop_server(&name)
}

#[tauri::command]
pub fn mcp_list_tools(
    manager: tauri::State<'_, McpManager>,
) -> Result<Vec<crate::mcp::McpDiscoveredTool>, String> {
    Ok(manager.list_all_tools())
}

#[tauri::command]
pub fn mcp_call_tool(
    manager: tauri::State<'_, McpManager>,
    server_name: String,
    tool_name: String,
    arguments: serde_json::Value,
) -> Result<String, String> {
    manager.call_tool(&server_name, &tool_name, arguments)
}

#[tauri::command]
pub fn mcp_get_config(
) -> Result<crate::mcp::config::McpConfig, String> {
    config::load_config()
}

#[tauri::command]
pub fn mcp_save_config(
    config: crate::mcp::config::McpConfig,
) -> Result<(), String> {
    config::save_config(&config)
}
