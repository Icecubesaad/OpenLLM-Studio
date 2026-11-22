use crate::mcp::protocol::MAX_NAMESPACE_COMPONENT_BYTES;
use crate::secret_vault;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// MCP server configuration
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
    /// SHA-256 of the server package/artifact. Required with `npx -y` when
    /// governance is configured.
    #[serde(default)]
    pub sha256: Option<String>,
    /// Exact version pin for a fetched package (e.g. `@scope/pkg@1.2.3`).
    /// `npx -y` without a pin is rejected when governance is configured.
    #[serde(default)]
    pub version_pin: Option<String>,
    /// Governance approval flag. Defaults to false so governed installs fail
    /// closed; standalone/dev installs keep their unrestricted behaviour.
    #[serde(default)]
    pub approved: bool,
    /// Resolved actor that granted `approved`.
    #[serde(default)]
    pub approved_by: Option<String>,
    /// RFC 3339 timestamp of the approval.
    #[serde(default)]
    pub approved_at: Option<String>,
}

impl Default for McpServerConfig {
    fn default() -> Self {
        Self {
            name: String::new(),
            transport: "stdio".to_string(),
            command: String::new(),
            args: Vec::new(),
            url: String::new(),
            env: HashMap::new(),
            marketplace_id: None,
            sha256: None,
            version_pin: None,
            approved: false,
            approved_by: None,
            approved_at: None,
        }
    }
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

fn safe_project_config_path(workspace_root: &str) -> Result<Option<PathBuf>, String> {
    let policy = crate::policy::Policy::new(workspace_root)?;
    let project_path = policy.workspace_root().join(".openllm").join("mcp.json");
    if !project_path.exists() {
        return Ok(None);
    }

    let canonical = project_path
        .canonicalize()
        .map_err(|e| format!("Invalid project MCP config: {}", e))?;
    if !canonical.starts_with(policy.workspace_root()) {
        return Err("Project MCP config resolves outside the workspace".to_string());
    }
    Ok(Some(canonical))
}

/// Load config as a merge of the user-level file and the optional
/// per-project overlay. Project servers win on the same `name`.
pub fn load_merged_config(workspace_root: Option<&str>) -> Result<McpConfig, String> {
    let mut config = load_config()?;

    if let Some(root) = workspace_root {
        if let Some(proj) = safe_project_config_path(root)? {
            let content = std::fs::read_to_string(proj)
                .map_err(|e| format!("Failed to read project MCP config: {}", e))?;
            let proj_cfg: McpConfig = serde_json::from_str(&content)
                .map_err(|e| format!("Failed to parse project MCP config: {}", e))?;
            validate_config(&proj_cfg)?;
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

/// Names of servers declared by the per-project overlay.
pub fn project_server_names(workspace_root: Option<&str>) -> Vec<String> {
    let Some(root) = workspace_root else {
        return Vec::new();
    };
    let Ok(Some(proj)) = safe_project_config_path(root) else {
        return Vec::new();
    };
    let Ok(content) = std::fs::read_to_string(proj) else {
        return Vec::new();
    };
    let Ok(proj_cfg) = serde_json::from_str::<McpConfig>(&content) else {
        return Vec::new();
    };
    proj_cfg.servers.into_iter().map(|s| s.name).collect()
}

/// Names of servers that are overridden by the per-project overlay. Used by
/// the UI to badge project-scoped servers.
pub fn project_override_names(workspace_root: Option<&str>) -> Vec<String> {
    project_server_names(workspace_root)
}

/// Load MCP configuration from ~/.openllm/mcp.json
pub fn load_config() -> Result<McpConfig, String> {
    let path = config_path();
    if !path.exists() {
        return Ok(McpConfig {
            servers: Vec::new(),
        });
    }
    let content =
        std::fs::read_to_string(&path).map_err(|e| format!("Failed to read MCP config: {}", e))?;
    let config: McpConfig =
        serde_json::from_str(&content).map_err(|e| format!("Failed to parse MCP config: {}", e))?;
    validate_config(&config)?;
    Ok(config)
}

/// Save global config when no workspace is supplied, or only the project
/// overlay when a workspace is supplied. The latter accepts the merged UI
/// view and removes inherited global entries before writing.
pub fn save_config(config: &McpConfig, workspace_root: Option<&str>) -> Result<(), String> {
    let (path, config_to_write) = match workspace_root {
        None => (config_path(), protect_config(config)?),
        Some(root) => {
            let global = load_config()?;
            let path = project_config_path_for_write(root)?;
            let overlay = project_overlay(config, &global);
            (path, protect_config(&overlay)?)
        }
    };
    write_config_file(&path, &config_to_write)
}

fn validate_config(config: &McpConfig) -> Result<(), String> {
    for server in &config.servers {
        if server.name.trim().is_empty() {
            return Err("MCP server names cannot be empty".to_string());
        }
        if server.name.len() > MAX_NAMESPACE_COMPONENT_BYTES {
            return Err(format!(
                "MCP server name '{}' exceeds the maximum namespace length of {} bytes",
                server.name, MAX_NAMESPACE_COMPONENT_BYTES
            ));
        }
        if !matches!(server.transport.as_str(), "stdio" | "sse" | "http") {
            return Err(format!(
                "Unsupported MCP transport '{}' for server '{}'",
                server.transport, server.name
            ));
        }
        if server.transport == "stdio" && server.command.contains('\0') {
            return Err(format!(
                "MCP command for server '{}' contains a NUL byte",
                server.name
            ));
        }
        if server.url.contains('\0') {
            return Err(format!(
                "MCP URL for server '{}' contains a NUL byte",
                server.name
            ));
        }
        secret_vault::validate_mcp_env(&server.env).map_err(|error| {
            format!(
                "Invalid environment for MCP server '{}': {}",
                server.name, error
            )
        })?;
    }
    Ok(())
}

/// Accept legacy plaintext values in memory, but encrypt them before config
/// persistence. This keeps existing local installations usable while making a
/// normal save/import the explicit migration path to encrypted-at-rest env.
fn protect_config(config: &McpConfig) -> Result<McpConfig, String> {
    validate_config(config)?;
    let mut protected = config.clone();
    for server in &mut protected.servers {
        server.env = secret_vault::protect_mcp_env(&server.env).map_err(|error| {
            format!(
                "Cannot persist environment for MCP server '{}': {}",
                server.name, error
            )
        })?;
    }
    Ok(protected)
}

fn write_config_file(path: &Path, config: &McpConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create .openllm directory: {}", e))?;
    }
    let content = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Failed to serialize MCP config: {}", e))?;
    std::fs::write(&path, content).map_err(|e| format!("Failed to write MCP config: {}", e))?;
    Ok(())
}

fn project_config_path_for_write(workspace_root: &str) -> Result<PathBuf, String> {
    let policy = crate::policy::Policy::new(workspace_root)?;
    let directory = policy.workspace_root().join(".openllm");
    std::fs::create_dir_all(&directory)
        .map_err(|e| format!("Failed to create project .openllm directory: {}", e))?;
    let canonical_directory = directory
        .canonicalize()
        .map_err(|e| format!("Invalid project MCP config directory: {}", e))?;
    if !canonical_directory.starts_with(policy.workspace_root()) {
        return Err("Project MCP config directory resolves outside the workspace".to_string());
    }
    let path = canonical_directory.join("mcp.json");
    if path.exists() {
        let canonical = path
            .canonicalize()
            .map_err(|e| format!("Invalid project MCP config: {}", e))?;
        if !canonical.starts_with(policy.workspace_root()) {
            return Err("Project MCP config resolves outside the workspace".to_string());
        }
    }
    Ok(path)
}

fn project_overlay(merged: &McpConfig, global: &McpConfig) -> McpConfig {
    let servers = merged
        .servers
        .iter()
        .filter(|server| {
            global
                .servers
                .iter()
                .find(|candidate| candidate.name == server.name)
                .map(|candidate| candidate != *server)
                .unwrap_or(true)
        })
        .cloned()
        .collect();
    McpConfig { servers }
}

/// M3.2: import MCP servers from a Claude Desktop / Cursor `mcp.json` file.
///
/// Both tools use the same shape: `{ "mcpServers": { "<name>": { command|url,
/// args, env } } }`. stdio servers carry `command`+`args`+`env`; remote/SSE
/// servers carry a `url` (transport inferred as "sse"). The imported servers
/// are merged into the user-level `~/.openllm/mcp.json`, replacing any
/// same-named entry. Returns the list of imported server names.
pub fn import_from_claude_cursor(
    source_path: &str,
    workspace_root: &Path,
) -> Result<Vec<String>, String> {
    let source_path = canonical_import_source(source_path, workspace_root)?;
    let content = std::fs::read_to_string(&source_path).map_err(|e| {
        format!(
            "Failed to read MCP import file '{}': {}",
            source_path.display(),
            e
        )
    })?;
    let value: serde_json::Value = serde_json::from_str(&content).map_err(|e| {
        format!(
            "Failed to parse MCP import file '{}': {}",
            source_path.display(),
            e
        )
    })?;

    let servers_map = value
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .ok_or_else(|| {
            "Import file has no `mcpServers` object (expected Claude/Cursor mcp.json format)"
                .to_string()
        })?;

    let mut imported: Vec<McpServerConfig> = Vec::new();
    for (name, cfg) in servers_map {
        let url = cfg
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let transport = if !url.is_empty() {
            "sse".to_string()
        } else {
            "stdio".to_string()
        };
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
        secret_vault::validate_mcp_env(&env).map_err(|error| {
            format!(
                "Invalid environment for imported MCP server '{}': {}",
                name, error
            )
        })?;

        imported.push(McpServerConfig {
            name: name.clone(),
            transport,
            command,
            args,
            url,
            env,
            marketplace_id: None,
            ..Default::default()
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
    save_config(&config, None)?;

    Ok(config.servers.iter().map(|s| s.name.clone()).collect())
}

fn canonical_import_source(source_path: &str, workspace_root: &Path) -> Result<PathBuf, String> {
    let source = Path::new(source_path)
        .canonicalize()
        .map_err(|e| format!("Invalid MCP import file: {}", e))?;
    if source
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("json"))
        != Some(true)
    {
        return Err("MCP import file must have a .json extension".to_string());
    }

    let workspace = workspace_root
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;
    if source.starts_with(&workspace) || known_import_paths().iter().any(|path| path == &source) {
        return Ok(source);
    }

    Err("MCP import files must be inside the active workspace or a known Claude/Cursor configuration path".to_string())
}

fn known_import_paths() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };

    let mut paths = vec![
        home.join(".claude").join("mcp.json"),
        home.join(".cursor").join("mcp.json"),
        home.join(".claude.json"),
        home.join("Library/Application Support/Claude/claude_desktop_config.json"),
        home.join("Library/Application Support/Cursor/User/mcp.json"),
        home.join(".config/Claude/claude_desktop_config.json"),
        home.join(".config/Cursor/User/mcp.json"),
    ];
    if let Some(config_dir) = dirs::config_dir() {
        paths.extend([
            config_dir.join("Claude/claude_desktop_config.json"),
            config_dir.join("Cursor/User/mcp.json"),
        ]);
    }
    paths
        .into_iter()
        .filter_map(|path| path.canonicalize().ok())
        .collect()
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
            ..Default::default()
        }
    }

    #[test]
    fn governance_fields_default_to_unapproved_and_unpinned() {
        let raw = r#"{"name":"legacy","transport":"stdio","command":"npx","args":["-y","pkg"]}"#;
        let config: McpServerConfig = serde_json::from_str(raw).unwrap();
        assert!(!config.approved);
        assert!(config.sha256.is_none());
        assert!(config.version_pin.is_none());
        assert!(config.approved_by.is_none());
        assert!(config.approved_at.is_none());
    }

    #[test]
    fn governance_fields_round_trip_through_config_json() {
        let mut cfg = server("approved-server");
        cfg.approved = true;
        cfg.approved_by = Some("admin@example.com".to_string());
        cfg.approved_at = Some("2026-11-22T00:00:00Z".to_string());
        cfg.sha256 = Some("a".repeat(64));
        cfg.version_pin = Some("@scope/pkg@1.2.3".to_string());
        let config = McpConfig {
            servers: vec![cfg.clone()],
        };
        let json = serde_json::to_string(&config).unwrap();
        assert!(json.contains("\"approved\":true"));
        let parsed: McpConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.servers[0], cfg);
    }

    #[test]
    fn project_overlay_does_not_copy_inherited_global_servers() {
        let global = McpConfig {
            servers: vec![server("shared"), server("global-only")],
        };
        let mut changed_shared = server("shared");
        changed_shared.args.push("project-value".to_string());
        let merged = McpConfig {
            servers: vec![
                changed_shared.clone(),
                server("global-only"),
                server("project-only"),
            ],
        };
        let overlay = project_overlay(&merged, &global);
        assert_eq!(
            overlay.servers,
            vec![changed_shared, server("project-only")]
        );
    }

    #[test]
    fn project_overlay_empty_when_merged_view_is_unchanged() {
        let global = McpConfig {
            servers: vec![server("one"), server("two")],
        };
        assert!(project_overlay(&global, &global).servers.is_empty());
    }

    #[test]
    fn project_server_names_identifies_overlay_servers() {
        let workspace = tempfile::tempdir().unwrap();
        let openllm = workspace.path().join(".openllm");
        std::fs::create_dir_all(&openllm).unwrap();
        std::fs::write(
            openllm.join("mcp.json"),
            serde_json::to_string(&McpConfig {
                servers: vec![server("project-only")],
            })
            .unwrap(),
        )
        .unwrap();

        assert_eq!(
            project_server_names(Some(workspace.path().to_str().unwrap())),
            vec!["project-only"]
        );
    }

    #[test]
    fn persistence_failure_is_returned_without_reporting_success() {
        let workspace = tempfile::tempdir().unwrap();
        let target = workspace.path().join("mcp.json");
        std::fs::create_dir(&target).unwrap();

        let error = write_config_file(
            &target,
            &McpConfig {
                servers: vec![server("cannot-write")],
            },
        )
        .unwrap_err();
        assert!(error.contains("Failed to write MCP config"));
    }
}
