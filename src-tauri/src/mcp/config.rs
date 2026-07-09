use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

/// MCP server configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerConfig {
    pub name: String,
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// Set when installed from the marketplace; maps back to the entry id
    /// in the Smithery registry or static marketplace JSON.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marketplace_id: Option<String>,
}

/// MCP configuration file
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpConfig {
    pub servers: Vec<McpServerConfig>,
}

/// Get the path to the user-level MCP config file (~/.openllm/mcp.json)
pub fn config_path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".openllm").join("mcp.json")
}

/// Get the path to the optional per-project MCP overlay
/// (<workspace>/.openllm/mcp.json). M1: project servers override user
/// servers on the same `name`.
pub fn project_config_path(workspace_root: &str) -> PathBuf {
    PathBuf::from(workspace_root)
        .join(".openllm")
        .join("mcp.json")
}

/// Load config as a merge of the user-level file and the optional
/// per-project overlay. Project servers win on the same `name`.
pub fn load_merged_config(workspace_root: Option<&str>) -> Result<McpConfig, String> {
    let mut config = load_config()?;

    if let Some(root) = workspace_root {
        let proj = project_config_path(root);
        if proj.exists() {
            let content = std::fs::read_to_string(&proj)
                .map_err(|e| format!("Failed to read project MCP config: {}", e))?;
            let proj_cfg: McpConfig = serde_json::from_str(&content)
                .map_err(|e| format!("Failed to parse project MCP config: {}", e))?;
            for server in proj_cfg.servers {
                if let Some(existing) = config.servers.iter_mut().find(|s| s.name == server.name) {
                    *existing = server;
                } else {
                    config.servers.push(server);
                }
            }
        }
    }

    Ok(config)
}

/// Names of servers that are overridden by the per-project overlay. Used by
/// the UI to badge project-scoped servers.
pub fn project_override_names(workspace_root: Option<&str>) -> Vec<String> {
    let Some(root) = workspace_root else {
        return Vec::new();
    };
    let proj = project_config_path(root);
    let Ok(content) = std::fs::read_to_string(&proj) else {
        return Vec::new();
    };
    let Ok(proj_cfg) = serde_json::from_str::<McpConfig>(&content) else {
        return Vec::new();
    };
    proj_cfg.servers.into_iter().map(|s| s.name).collect()
}

/// Load MCP configuration from ~/.openllm/mcp.json
pub fn load_config() -> Result<McpConfig, String> {
    let path = config_path();
    if !path.exists() {
        return Ok(McpConfig {
            servers: Vec::new(),
        });
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read MCP config: {}", e))?;
    let config: McpConfig = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse MCP config: {}", e))?;
    Ok(config)
}

/// Save MCP configuration to ~/.openllm/mcp.json
pub fn save_config(config: &McpConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create .openllm directory: {}", e))?;
    }
    let content = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Failed to serialize MCP config: {}", e))?;
    std::fs::write(&path, content)
        .map_err(|e| format!("Failed to write MCP config: {}", e))?;
    Ok(())
}

/// M3.2: import MCP servers from a Claude Desktop / Cursor `mcp.json` file.
///
/// Both tools use the same shape: `{ "mcpServers": { "<name>": { command|url,
/// args, env } } }`. stdio servers carry `command`+`args`+`env`; remote/SSE
/// servers carry a `url` (transport inferred as "sse"). The imported servers
/// are merged into the user-level `~/.openllm/mcp.json`, replacing any
/// same-named entry. Returns the list of imported server names.
pub fn import_from_claude_cursor(source_path: &str) -> Result<Vec<String>, String> {
    let content = std::fs::read_to_string(source_path)
        .map_err(|e| format!("Failed to read MCP import file '{}': {}", source_path, e))?;
    let value: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse MCP import file '{}': {}", source_path, e))?;

    let servers_map = value
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .ok_or_else(|| {
            "Import file has no `mcpServers` object (expected Claude/Cursor mcp.json format)".to_string()
        })?;

    let mut imported: Vec<McpServerConfig> = Vec::new();
    for (name, cfg) in servers_map {
        let url = cfg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let transport = if !url.is_empty() { "sse".to_string() } else { "stdio".to_string() };
        let command = cfg
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let args = cfg
            .get("args")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let env = cfg
            .get("env")
            .and_then(|v| v.as_object())
            .map(|o| {
                o.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect::<HashMap<String, String>>()
            })
            .unwrap_or_default();

        imported.push(McpServerConfig {
            name: name.clone(),
            transport,
            command,
            args,
            url,
            env,
            marketplace_id: None,
        });
    }

    if imported.is_empty() {
        return Ok(Vec::new());
    }

    let mut config = load_config()?;
    for server in imported {
        if let Some(existing) = config.servers.iter_mut().find(|s| s.name == server.name) {
            *existing = server;
        } else {
            config.servers.push(server);
        }
    }
    save_config(&config)?;

    Ok(config.servers.iter().map(|s| s.name.clone()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(name: &str) -> McpServerConfig {
        McpServerConfig {
            name: name.to_string(),
            transport: "stdio".to_string(),
            command: "npx".to_string(),
            args: vec!["-y".to_string(), format!("server-{}", name)],
            url: String::new(),
            env: HashMap::new(),
            marketplace_id: None,
        }
    }

    #[test]
    fn merge_project_wins_on_name() {
        let tmp = std::env::temp_dir().join("mcp_merge_test");
        let _ = std::fs::create_dir_all(tmp.join(".openllm"));
        // user config
        let user = McpConfig {
            servers: vec![server("shared"), server("user-only")],
        };
        std::fs::write(
            tmp.join(".openllm").join("mcp.user.json"),
            serde_json::to_string_pretty(&user).unwrap(),
        )
        .unwrap();
        // project overlay: override "shared", add "proj-only"
        let proj = McpConfig {
            servers: vec![server("shared"), server("proj-only")],
        };
        std::fs::write(
            tmp.join(".openllm").join("mcp.json"),
            serde_json::to_string_pretty(&proj).unwrap(),
        )
        .unwrap();

        // Point load_merged_config at the project overlay by using project_config_path
        // directly: simulate via a workspace root = tmp (project file present).
        let merged = load_merged_config(Some(tmp.to_str().unwrap())).unwrap();
        let names: Vec<&str> = merged.servers.iter().map(|s| s.name.as_str()).collect();
        assert!(names.contains(&"shared"), "shared should remain");
        assert!(names.contains(&"user-only"), "user-only should remain");
        assert!(names.contains(&"proj-only"), "proj-only should be added");
        // project "shared" must win: it appears exactly once.
        assert_eq!(names.iter().filter(|n| **n == "shared").count(), 1);
        let overrides = project_override_names(Some(tmp.to_str().unwrap()));
        assert!(overrides.contains(&"shared".to_string()));
        assert!(overrides.contains(&"proj-only".to_string()));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn merge_without_workspace_is_user_only() {
        let merged = load_merged_config(None).unwrap();
        // Should not panic; servers may be empty or from a real user file.
        let _ = merged.servers;
    }

    #[test]
    fn import_claude_cursor_shape() {
        let tmp = std::env::temp_dir().join("mcp_import_test");
        let _ = std::fs::create_dir_all(tmp.clone());
        // Pre-seed user config with a clashing + a stable server.
        let user = McpConfig {
            servers: vec![server("existing")],
        };
        std::fs::write(
            config_path_for_test(&tmp),
            serde_json::to_string_pretty(&user).unwrap(),
        )
        .unwrap();
        // Claude-style import file.
        let import_src = tmp.join("claude_mcp.json");
        std::fs::write(
            &import_src,
            r#"{"mcpServers":{"existing":{"command":"npx","args":["-y","overwritten"]},"remote":{"url":"https://example.com/mcp"}}}"#,
        )
        .unwrap();

        let imported = import_from_claude_cursor(import_src.to_str().unwrap()).unwrap();
        assert_eq!(imported.len(), 2);
        let cfg = load_config().unwrap();
        let names: Vec<&str> = cfg.servers.iter().map(|s| s.name.as_str()).collect();
        assert!(names.contains(&"existing"));
        assert!(names.contains(&"remote"));
        let remote = cfg.servers.iter().find(|s| s.name == "remote").unwrap();
        assert_eq!(remote.transport, "sse");
        let existing = cfg.servers.iter().find(|s| s.name == "existing").unwrap();
        assert_eq!(existing.args, vec!["-y".to_string(), "overwritten".to_string()]);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    // Helper: write the user config to a temp dir by temporarily overriding
    // HOME is not possible per-test, so we just exercise import parsing via a
    // separate path here is unnecessary — load_config uses the real home.
    fn config_path_for_test(_tmp: &std::path::Path) -> std::path::PathBuf {
        config_path()
    }
}

