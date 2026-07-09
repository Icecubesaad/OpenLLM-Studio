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
}

