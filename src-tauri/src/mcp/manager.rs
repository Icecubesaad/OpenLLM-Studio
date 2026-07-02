use crate::audit_logger::{log_audit_event_at_path, AuditSeverity};
use crate::mcp::config::{load_config, McpServerConfig};
use crate::mcp::protocol::{JsonRpcNotification, McpToolDefinition, McpToolCallResult, McpToolsResult};
use crate::mcp::transport::McpTransport;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use tokio::sync::RwLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerStatus {
    pub name: String,
    pub transport: String,
    pub running: bool,
    pub tool_count: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpDiscoveredTool {
    pub server_name: String,
    pub tool_name: String,
    pub namespaced_name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpStartResult {
    pub started: Vec<String>,
    pub failed: Vec<McpStartFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpStartFailure {
    pub name: String,
    pub error: String,
}

/// Internal state for a connected MCP server
struct McpServerInstance {
    config: McpServerConfig,
    transport: McpTransport,
    tools: Vec<McpToolDefinition>,
    error: Option<String>,
}

pub struct McpManager {
    servers: RwLock<HashMap<String, McpServerInstance>>,
    db_path: PathBuf,
}

impl McpManager {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            servers: RwLock::new(HashMap::new()),
            db_path,
        }
    }

    /// Start all configured servers that aren't already running.
    /// Returns both successes and failures so the UI can surface errors.
    pub async fn start_all(&self) -> McpStartResult {
        let config = match load_config() {
            Ok(c) => c,
            Err(e) => {
                return McpStartResult {
                    started: Vec::new(),
                    failed: vec![McpStartFailure {
                        name: "config".to_string(),
                        error: e,
                    }],
                };
            }
        };

        let mut started = Vec::new();
        let mut failed: Vec<McpStartFailure> = Vec::new();
        let mut instances = self.servers.write().await;

        for server_cfg in &config.servers {
            if instances.contains_key(&server_cfg.name) {
                continue; // already running
            }

            match Self::start_single_inner(&server_cfg).await {
                Ok(instance) => {
                    let name = server_cfg.name.clone();
                    let tool_count = instance.tools.len();
                    instances.insert(name.clone(), instance);
                    let details = serde_json::json!({
                        "server": name,
                        "transport": server_cfg.transport,
                        "tool_count": tool_count,
                    })
                    .to_string();
                    log_audit_event_at_path(
                        &self.db_path,
                        "mcp_start",
                        AuditSeverity::Info,
                        None,
                        None,
                        None,
                        &details,
                    );
                    started.push(name);
                }
                Err(e) => {
                    failed.push(McpStartFailure {
                        name: server_cfg.name.clone(),
                        error: e,
                    });
                }
            }
        }

        McpStartResult { started, failed }
    }

    /// Start a single server by name.
    pub async fn start_one(&self, name: &str) -> Result<(), String> {
        let config = load_config()?;
        let server_cfg = config
            .servers
            .iter()
            .find(|s| s.name == name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", name))?
            .clone();

        let mut instances = self.servers.write().await;
        if instances.contains_key(name) {
            return Ok(());
        }
        let instance = Self::start_single_inner(&server_cfg).await?;
        let tool_count = instance.tools.len();
        instances.insert(name.to_string(), instance);
        let details = serde_json::json!({
            "server": name,
            "transport": server_cfg.transport,
            "tool_count": tool_count,
        })
        .to_string();
        log_audit_event_at_path(
            &self.db_path,
            "mcp_start",
            AuditSeverity::Info,
            None,
            None,
            None,
            &details,
        );
        Ok(())
    }

    /// Initialize a server and discover its tools.
    async fn start_single_inner(config: &McpServerConfig) -> Result<McpServerInstance, String> {
        let mut transport = McpTransport::connect(config)?;

        // Handshake: initialize
        let init_params = serde_json::json!({
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {
                "name": "openllm-studio",
                "version": "2.0.0"
            }
        });
        let init_resp = transport.send_request("initialize", Some(init_params)).await?;

        if let Some(err) = init_resp.error {
            return Err(format!("MCP initialize error: {} (code {})", err.message, err.code));
        }

        // Send initialized notification (required by MCP spec)
        let notification = JsonRpcNotification::initialized();
        let notif_json = serde_json::to_string(&notification)
            .map_err(|e| format!("Failed to serialize notification: {}", e))?;
        transport.send_raw(notif_json).await;

        // Discover tools
        let tools_resp = transport.send_request("tools/list", None).await?;

        if let Some(err) = tools_resp.error {
            return Err(format!("MCP tools/list error: {} (code {})", err.message, err.code));
        }

        let tools_result: McpToolsResult = serde_json::from_value(
            tools_resp.result.unwrap_or(serde_json::Value::Null)
        ).map_err(|e| format!("Failed to parse tools/list result: {}", e))?;

        Ok(McpServerInstance {
            config: config.clone(),
            transport,
            tools: tools_result.tools,
            error: None,
        })
    }

    /// Stop a specific server.
    pub async fn stop_server(&self, name: &str) -> Result<(), String> {
        let mut instances = self.servers.write().await;
        if let Some(mut instance) = instances.remove(name) {
            instance.transport.shutdown().await;
        }
        Ok(())
    }

    /// Stop all servers.
    pub async fn stop_all(&self) {
        let mut instances = self.servers.write().await;
        for (_, mut instance) in instances.drain() {
            instance.transport.shutdown().await;
        }
    }

    /// Get status of all servers (running + configured).
    pub async fn list_servers(&self) -> Result<Vec<McpServerStatus>, String> {
        let config = load_config()?;
        let instances = self.servers.read().await;
        let mut statuses = Vec::new();

        for server_cfg in &config.servers {
            if let Some(instance) = instances.get(&server_cfg.name) {
                statuses.push(McpServerStatus {
                    name: server_cfg.name.clone(),
                    transport: server_cfg.transport.clone(),
                    running: true,
                    tool_count: instance.tools.len(),
                    error: instance.error.clone(),
                });
            } else {
                statuses.push(McpServerStatus {
                    name: server_cfg.name.clone(),
                    transport: server_cfg.transport.clone(),
                    running: false,
                    tool_count: 0,
                    error: None,
                });
            }
        }

        Ok(statuses)
    }

    /// List all discovered tools from all running servers.
    pub async fn list_all_tools(&self) -> Vec<McpDiscoveredTool> {
        let instances = self.servers.read().await;
        let mut tools = Vec::new();
        for (server_name, instance) in instances.iter() {
            for tool in &instance.tools {
                tools.push(McpDiscoveredTool {
                    server_name: server_name.clone(),
                    tool_name: tool.name.clone(),
                    namespaced_name: format!("mcp_{}__{}", server_name, tool.name),
                    description: tool.description.clone(),
                    input_schema: tool.inputSchema.clone(),
                });
            }
        }
        tools
    }

    /// Call a tool on a server.
    pub async fn call_tool(&self, server_name: &str, tool_name: &str, arguments: serde_json::Value) -> Result<String, String> {
        let mut instances = self.servers.write().await;
        let instance = instances.get_mut(server_name)
            .ok_or_else(|| format!("MCP server '{}' is not running. Start it first.", server_name))?;

        let params = serde_json::json!({
            "name": tool_name,
            "arguments": arguments,
        });

        let resp = instance.transport.send_request("tools/call", Some(params)).await?;

        if let Some(err) = resp.error {
            return Err(format!("MCP tool call error ({}): {}", err.code, err.message));
        }

        let result: McpToolCallResult = serde_json::from_value(
            resp.result.unwrap_or(serde_json::Value::Null)
        ).map_err(|e| format!("Failed to parse tool call result: {}", e))?;

        let output: Vec<String> = result.content
            .iter()
            .filter_map(|item| {
                match item {
                    crate::mcp::protocol::McpContentItem::Text { text } => Some(text.clone()),
                    _ => None,
                }
            })
            .collect();

        if result.isError {
            let msg = output.join("\n");
            return Err(format!("MCP tool returned error: {}", msg));
        }

        Ok(output.join("\n"))
    }
}
