use crate::mcp::config::{load_config, McpServerConfig};
use crate::mcp::protocol::{JsonRpcNotification, McpToolDefinition, McpToolCallResult, McpToolsResult};
use crate::mcp::transport::McpTransport;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;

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

/// Internal state for a connected MCP server
struct McpServerInstance {
    config: McpServerConfig,
    transport: McpTransport,
    tools: Vec<McpToolDefinition>,
    error: Option<String>,
}

pub struct McpManager {
    servers: Mutex<HashMap<String, McpServerInstance>>,
    runtime: tokio::runtime::Runtime,
}

impl McpManager {
    pub fn new() -> Self {
        Self {
            servers: Mutex::new(HashMap::new()),
            runtime: tokio::runtime::Runtime::new()
                .expect("Failed to create MCP tokio runtime"),
        }
    }

    /// Start all configured servers that aren't already running
    pub fn start_all(&self) -> Result<Vec<String>, String> {
        let config = load_config()?;
        let mut started = Vec::new();
        let mut instances = self.servers.lock().map_err(|e| format!("Lock error: {}", e))?;

        for server_cfg in &config.servers {
            if instances.contains_key(&server_cfg.name) {
                continue; // already running
            }

            match self.start_single(&server_cfg) {
                Ok(instance) => {
                    let name = server_cfg.name.clone();
                    instances.insert(name.clone(), instance);
                    started.push(name);
                }
                Err(e) => {
                    log_error(&format!("Failed to start MCP server '{}': {}", server_cfg.name, e));
                }
            }
        }

        Ok(started)
    }

    /// Start a single server by name. If the server is already running, returns Ok without doing anything.
    pub fn start_one(&self, name: &str) -> Result<(), String> {
        let config = load_config()?;
        let server_cfg = config
            .servers
            .iter()
            .find(|s| s.name == name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", name))?
            .clone();

        let mut instances = self.servers.lock().map_err(|e| format!("Lock error: {}", e))?;
        if instances.contains_key(name) {
            return Ok(());
        }
        let instance = self.start_single(&server_cfg)?;
        instances.insert(name.to_string(), instance);
        Ok(())
    }

    /// Initialize a server and discover its tools, returning a fully initialized instance
    fn start_single(&self, config: &McpServerConfig) -> Result<McpServerInstance, String> {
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
        let init_resp = self.runtime.block_on(async {
            transport.send_request("initialize", Some(init_params)).await
        })?;

        if let Some(err) = init_resp.error {
            return Err(format!("MCP initialize error: {} (code {})", err.message, err.code));
        }

        // Send initialized notification (required by MCP spec)
        let notification = JsonRpcNotification::initialized();
        let notif_json = serde_json::to_string(&notification)
            .map_err(|e| format!("Failed to serialize notification: {}", e))?;
        let _ = transport.send_raw(notif_json);

        // Discover tools
        let tools_resp = self.runtime.block_on(async {
            transport.send_request("tools/list", None).await
        })?;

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

    /// Stop a specific server
    pub fn stop_server(&self, name: &str) -> Result<(), String> {
        let mut instances = self.servers.lock().map_err(|e| format!("Lock error: {}", e))?;
        if let Some(mut instance) = instances.remove(name) {
            instance.transport.shutdown();
        }
        Ok(())
    }

    /// Stop all servers
    pub fn stop_all(&self) {
        if let Ok(mut instances) = self.servers.lock() {
            for (_, mut instance) in instances.drain() {
                instance.transport.shutdown();
            }
        }
    }

    /// Get status of all servers (running + configured)
    pub fn list_servers(&self) -> Result<Vec<McpServerStatus>, String> {
        let config = load_config()?;
        let instances = self.servers.lock().map_err(|e| format!("Lock error: {}", e))?;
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

    /// List all discovered tools from all running servers
    pub fn list_all_tools(&self) -> Vec<McpDiscoveredTool> {
        let instances = match self.servers.lock() {
            Ok(i) => i,
            Err(_) => return Vec::new(),
        };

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

    /// Call a tool on a server
    pub fn call_tool(&self, server_name: &str, tool_name: &str, arguments: serde_json::Value) -> Result<String, String> {
        let mut instances = self.servers.lock().map_err(|e| format!("Lock error: {}", e))?;
        let instance = instances.get_mut(server_name)
            .ok_or_else(|| format!("MCP server '{}' is not running. Start it first.", server_name))?;

        let params = serde_json::json!({
            "name": tool_name,
            "arguments": arguments,
        });

        let resp = self.runtime.block_on(async {
            instance.transport.send_request("tools/call", Some(params)).await
        })?;

        if let Some(err) = resp.error {
            return Err(format!("MCP tool call error ({}): {}", err.code, err.message));
        }

        let result: McpToolCallResult = serde_json::from_value(
            resp.result.unwrap_or(serde_json::Value::Null)
        ).map_err(|e| format!("Failed to parse tool call result: {}", e))?;

        // Combine text content items into a single string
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

fn log_error(msg: &str) {
    println!("[MCP] {}", msg);
}
