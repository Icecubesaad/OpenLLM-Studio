use crate::mcp::config::{self, load_merged_config, McpServerConfig};
use crate::mcp::protocol::{
    JsonRpcNotification, McpToolCallResult, McpToolDefinition, McpToolsResult,
};
use crate::mcp::transport::McpTransport;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerStatus {
    pub name: String,
    pub transport: String,
    pub running: bool,
    pub tool_count: usize,
    pub error: Option<String>,
    #[serde(default)]
    pub last_log: String,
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

/// Metadata used by the command boundary before a raw tool invocation.
#[derive(Debug, Clone)]
pub struct McpToolAccess {
    pub transport: String,
    pub tool: McpToolDefinition,
}

struct McpServerInstance {
    /// The effective config before workspace-specific filesystem substitution.
    config: McpServerConfig,
    transport: McpTransport,
    tools: Vec<McpToolDefinition>,
}

const TOOLS_CACHE_TTL: Duration = Duration::from_secs(60);
const CIRCUIT_FAILURE_THRESHOLD: u32 = 3;
const CIRCUIT_OPEN_DURATION: Duration = Duration::from_secs(30);
const TOOL_AUTHORIZATION_TTL: Duration = Duration::from_secs(60);

#[derive(Debug)]
struct CircuitState {
    failures: u32,
    last_failure: Option<Instant>,
    open: bool,
}

#[derive(Debug)]
struct ToolAuthorization {
    workspace: PathBuf,
    server_name: String,
    tool_name: String,
    expires_at: Instant,
}

/// MCP has one active project at a time. Switching it tears down every child
/// and clears all derived state before the new project's config is read.
#[derive(Clone)]
pub struct McpManager {
    servers: Arc<RwLock<HashMap<String, McpServerInstance>>>,
    tools_cache: Arc<RwLock<Option<(Vec<McpDiscoveredTool>, Instant)>>>,
    active_workspace: Arc<RwLock<Option<PathBuf>>>,
    circuit_breaker: Arc<RwLock<HashMap<String, CircuitState>>>,
    logs: Arc<RwLock<HashMap<String, Vec<String>>>>,
    tool_authorizations: Arc<Mutex<HashMap<String, ToolAuthorization>>>,
    operation_lock: Arc<Mutex<()>>,
}

impl McpManager {
    pub fn new() -> Self {
        Self {
            servers: Arc::new(RwLock::new(HashMap::new())),
            tools_cache: Arc::new(RwLock::new(None)),
            active_workspace: Arc::new(RwLock::new(None)),
            circuit_breaker: Arc::new(RwLock::new(HashMap::new())),
            logs: Arc::new(RwLock::new(HashMap::new())),
            tool_authorizations: Arc::new(Mutex::new(HashMap::new())),
            operation_lock: Arc::new(Mutex::new(())),
        }
    }

    fn canonical_workspace(workspace_root: Option<&str>) -> Result<Option<PathBuf>, String> {
        workspace_root
            .map(|root| {
                Path::new(root)
                    .canonicalize()
                    .map_err(|e| format!("Invalid MCP workspace root: {}", e))
            })
            .transpose()
    }

    /// Issue a short-lived capability for one exact, already-discovered tool.
    /// The capability is held only in native memory and is never persisted.
    pub async fn authorize_tool_once(
        &self,
        server_name: &str,
        tool_name: &str,
        workspace_root: &str,
    ) -> Result<String, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(Some(workspace_root)).await?;
        let workspace = Self::canonical_workspace(Some(workspace_root))?
            .ok_or_else(|| "MCP one-shot authorization requires a workspace".to_string())?;
        let config = load_merged_config(Some(workspace_root))?;
        self.reconcile_instances(&config).await;

        let server = config
            .servers
            .iter()
            .find(|server| server.name == server_name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", server_name))?;
        let instances = self.servers.read().await;
        let instance = instances.get(server_name).ok_or_else(|| {
            format!(
                "MCP server '{}' has not been discovered in the active workspace",
                server_name
            )
        })?;
        if !instance.tools.iter().any(|tool| tool.name == tool_name) {
            return Err(format!(
                "MCP tool '{}.{}' was not returned by tools/list",
                server_name, tool_name
            ));
        }
        drop(instances);

        let token = Uuid::new_v4().to_string();
        let mut authorizations = self.tool_authorizations.lock().await;
        authorizations.retain(|_, authorization| authorization.expires_at > Instant::now());
        authorizations.insert(
            token.clone(),
            ToolAuthorization {
                workspace,
                server_name: server.name.clone(),
                tool_name: tool_name.to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );
        Ok(token)
    }

    /// Atomically consume a capability only when every scope component matches.
    /// A successful match removes the token before the transport call begins.
    pub async fn consume_tool_authorization(
        &self,
        token: &str,
        server_name: &str,
        tool_name: &str,
        workspace_root: &str,
    ) -> bool {
        let workspace = match Self::canonical_workspace(Some(workspace_root)) {
            Ok(Some(workspace)) => workspace,
            _ => return false,
        };
        let mut authorizations = self.tool_authorizations.lock().await;
        let matches = authorizations.get(token).is_some_and(|authorization| {
            authorization.expires_at > Instant::now()
                && authorization.workspace == workspace
                && authorization.server_name == server_name
                && authorization.tool_name == tool_name
        });
        if matches {
            authorizations.remove(token);
        } else {
            authorizations.retain(|_, authorization| authorization.expires_at > Instant::now());
        }
        matches
    }

    fn is_project_stdio_server(server: &McpServerConfig, project_servers: &[String]) -> bool {
        server.transport == "stdio" && project_servers.iter().any(|name| name == &server.name)
    }

    async fn clear_scoped_state(&self) {
        *self.tools_cache.write().await = None;
        self.circuit_breaker.write().await.clear();
        self.logs.write().await.clear();
        self.tool_authorizations.lock().await.clear();
    }

    async fn activate_workspace(&self, workspace_root: Option<&str>) -> Result<(), String> {
        let requested = Self::canonical_workspace(workspace_root)?;
        let mut active = self.active_workspace.write().await;
        if *active == requested {
            return Ok(());
        }

        let old_instances: Vec<McpServerInstance> = {
            let mut instances = self.servers.write().await;
            instances.drain().map(|(_, instance)| instance).collect()
        };
        for mut instance in old_instances {
            instance.transport.shutdown().await;
        }

        *active = requested;
        drop(active);
        self.clear_scoped_state().await;
        Ok(())
    }

    async fn record_log(&self, name: &str, lines: Vec<String>) {
        if lines.is_empty() {
            return;
        }
        self.logs.write().await.insert(name.to_string(), lines);
    }

    async fn clear_log(&self, name: &str) {
        self.logs.write().await.remove(name);
    }

    async fn check_circuit_breaker(&self, server_name: &str) -> Result<(), String> {
        let breaker = self.circuit_breaker.read().await;
        if let Some(state) = breaker.get(server_name) {
            if state.open
                && state
                    .last_failure
                    .map(|last| last.elapsed() < CIRCUIT_OPEN_DURATION)
                    .unwrap_or(false)
            {
                return Err(format!("Circuit breaker open for server '{}'", server_name));
            }
        }
        Ok(())
    }

    async fn record_circuit_failure(&self, server_name: &str) {
        let mut breaker = self.circuit_breaker.write().await;
        let state = breaker
            .entry(server_name.to_string())
            .or_insert(CircuitState {
                failures: 0,
                last_failure: None,
                open: false,
            });
        state.failures += 1;
        state.last_failure = Some(Instant::now());
        state.open = state.failures >= CIRCUIT_FAILURE_THRESHOLD;
    }

    async fn reset_circuit_breaker(&self, server_name: &str) {
        self.circuit_breaker.write().await.remove(server_name);
    }

    async fn invalidate_tools_cache(&self) {
        *self.tools_cache.write().await = None;
    }

    async fn has_instance(&self, name: &str) -> bool {
        self.servers.read().await.contains_key(name)
    }

    async fn reconcile_instances(&self, config: &crate::mcp::config::McpConfig) {
        let stale: Vec<McpServerInstance> = {
            let mut instances = self.servers.write().await;
            let stale_names: Vec<String> = instances
                .iter()
                .filter_map(|(name, instance)| {
                    let configured = config.servers.iter().find(|server| server.name == *name);
                    (configured != Some(&instance.config)).then_some(name.clone())
                })
                .collect();
            stale_names
                .into_iter()
                .filter_map(|name| instances.remove(&name))
                .collect()
        };
        let had_stale = !stale.is_empty();
        for mut instance in stale {
            instance.transport.shutdown().await;
        }
        if had_stale {
            self.invalidate_tools_cache().await;
        }
    }

    /// Start all configured servers for the requested workspace.
    pub async fn start_all(&self, workspace_root: Option<&str>) -> McpStartResult {
        let _operation = self.operation_lock.lock().await;
        if let Err(error) = self.activate_workspace(workspace_root).await {
            return McpStartResult {
                started: Vec::new(),
                failed: vec![McpStartFailure {
                    name: "workspace".to_string(),
                    error,
                }],
            };
        }
        let config = match load_merged_config(workspace_root) {
            Ok(config) => config,
            Err(error) => {
                return McpStartResult {
                    started: Vec::new(),
                    failed: vec![McpStartFailure {
                        name: "config".to_string(),
                        error,
                    }],
                };
            }
        };
        self.reconcile_instances(&config).await;

        let mut result = McpStartResult {
            started: Vec::new(),
            failed: Vec::new(),
        };
        for server in &config.servers {
            if self.has_instance(&server.name).await {
                continue;
            }
            self.clear_log(&server.name).await;
            match self.start_single_inner(server, workspace_root).await {
                Ok(instance) => {
                    self.servers
                        .write()
                        .await
                        .insert(server.name.clone(), instance);
                    result.started.push(server.name.clone());
                    crate::telemetry::record_server_start(&server.name, true);
                }
                Err(error) => {
                    result.failed.push(McpStartFailure {
                        name: server.name.clone(),
                        error,
                    });
                    crate::telemetry::record_server_start(&server.name, false);
                }
            }
        }
        if !result.started.is_empty() {
            self.invalidate_tools_cache().await;
        }
        result
    }

    pub async fn start_one(&self, name: &str, workspace_root: Option<&str>) -> Result<(), String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", name))?
            .clone();
        self.start_configured_server(&server, workspace_root).await
    }

    async fn start_configured_server(
        &self,
        server: &McpServerConfig,
        workspace_root: Option<&str>,
    ) -> Result<(), String> {
        if self.has_instance(&server.name).await {
            return Ok(());
        }
        self.clear_log(&server.name).await;
        let instance = self.start_single_inner(server, workspace_root).await?;
        self.servers
            .write()
            .await
            .insert(server.name.clone(), instance);
        self.invalidate_tools_cache().await;
        Ok(())
    }

    /// Ensure a filesystem MCP package name is never mistaken for an allowed
    /// directory. Only arguments after the package name are directory args.
    fn fix_filesystem_allowed_dir(
        config: &McpServerConfig,
        workspace_root: Option<&str>,
    ) -> McpServerConfig {
        let package = "@modelcontextprotocol/server-filesystem";
        let package_index = config.args.iter().position(|arg| arg == package);
        let is_filesystem = config.name.eq_ignore_ascii_case("filesystem")
            || config.command.contains("server-filesystem")
            || package_index.is_some();
        if !is_filesystem {
            return config.clone();
        }

        let Some(root) = workspace_root.filter(|root| !root.is_empty()) else {
            return config.clone();
        };
        let is_allowed_directory = |arg: &str| {
            let path = Path::new(arg);
            if path.is_absolute() {
                path.is_dir()
            } else {
                Path::new(root).join(path).is_dir() || path.is_dir()
            }
        };
        let allowed_start = package_index.map(|index| index + 1).unwrap_or(0);
        let mut fixed = config.clone();
        let mut replaced = false;
        fixed.args = fixed
            .args
            .into_iter()
            .enumerate()
            .filter_map(|(index, arg)| {
                if index < allowed_start {
                    return Some(arg);
                }
                let invalid = arg == "/path/to/allowed/dir" || !is_allowed_directory(&arg);
                if !invalid {
                    return Some(arg);
                }
                if !replaced {
                    replaced = true;
                    Some(root.to_string())
                } else {
                    None
                }
            })
            .collect();
        if !fixed.args[allowed_start.min(fixed.args.len())..]
            .iter()
            .any(|arg| is_allowed_directory(arg))
        {
            fixed.args.push(root.to_string());
        }
        fixed
    }

    async fn start_single_inner(
        &self,
        config: &McpServerConfig,
        workspace_root: Option<&str>,
    ) -> Result<McpServerInstance, String> {
        let launch_config = Self::fix_filesystem_allowed_dir(config, workspace_root);
        let mut transport = if launch_config.transport == "stdio" {
            let root = workspace_root.ok_or_else(|| {
                "MCP stdio servers require an active workspace sandbox".to_string()
            })?;
            let root = Path::new(root)
                .canonicalize()
                .map_err(|e| format!("Invalid MCP workspace root: {}", e))?;
            McpTransport::connect_in_workspace(&launch_config, &root)?
        } else {
            McpTransport::connect(&launch_config)?
        };
        let result = self.initialize_transport(&mut transport).await;
        match result {
            Ok(tools) => {
                self.record_log(&config.name, transport.take_stderr_log())
                    .await;
                Ok(McpServerInstance {
                    config: config.clone(),
                    transport,
                    tools,
                })
            }
            Err(error) => {
                let mut stderr = transport.take_stderr_log();
                transport.shutdown().await;
                stderr.extend(transport.take_stderr_log());
                let error = with_stderr(error, &stderr);
                self.record_log(&config.name, stderr).await;
                Err(error)
            }
        }
    }

    async fn initialize_transport(
        &self,
        transport: &mut McpTransport,
    ) -> Result<Vec<McpToolDefinition>, String> {
        let init_params = serde_json::json!({
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": { "name": "openllm-studio", "version": "2.0.0" }
        });
        let init_response = transport
            .send_request("initialize", Some(init_params))
            .await?;
        if let Some(error) = init_response.error {
            return Err(format!(
                "MCP initialize error: {} (code {})",
                error.message, error.code
            ));
        }

        let notification = serde_json::to_string(&JsonRpcNotification::initialized())
            .map_err(|error| format!("Failed to serialize notification: {}", error))?;
        transport.send_raw(notification).await?;

        let tools_response = transport.send_request("tools/list", None).await?;
        if let Some(error) = tools_response.error {
            return Err(format!(
                "MCP tools/list error: {} (code {})",
                error.message, error.code
            ));
        }
        let tools: McpToolsResult =
            serde_json::from_value(tools_response.result.unwrap_or(serde_json::Value::Null))
                .map_err(|error| format!("Failed to parse tools/list result: {}", error))?;
        Ok(tools.tools)
    }

    pub async fn stop_server(
        &self,
        name: &str,
        workspace_root: Option<&str>,
    ) -> Result<(), String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        if let Some(mut instance) = self.servers.write().await.remove(name) {
            instance.transport.shutdown().await;
        }
        self.logs.write().await.remove(name);
        self.invalidate_tools_cache().await;
        Ok(())
    }

    pub async fn stop_all(&self) {
        let _operation = self.operation_lock.lock().await;
        let instances: Vec<McpServerInstance> = {
            let mut instances = self.servers.write().await;
            instances.drain().map(|(_, instance)| instance).collect()
        };
        for mut instance in instances {
            instance.transport.shutdown().await;
        }
        self.clear_scoped_state().await;
    }

    pub async fn list_servers(
        &self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<McpServerStatus>, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        let instances = self.servers.read().await;
        let mut live_logs = Vec::new();
        let mut statuses = Vec::with_capacity(config.servers.len());
        for server in &config.servers {
            let (running, tool_count, error, log) = match instances.get(&server.name) {
                Some(instance) => {
                    let log = instance.transport.take_stderr_log();
                    if !log.is_empty() {
                        live_logs.push((server.name.clone(), log.clone()));
                    }
                    (true, instance.tools.len(), None, log)
                }
                None => (false, 0, None, Vec::new()),
            };
            let stored_log = self
                .logs
                .read()
                .await
                .get(&server.name)
                .cloned()
                .unwrap_or(log);
            statuses.push(McpServerStatus {
                name: server.name.clone(),
                transport: server.transport.clone(),
                running,
                tool_count,
                error,
                last_log: stored_log.join("\n"),
            });
        }
        drop(instances);
        for (name, log) in live_logs {
            self.record_log(&name, log).await;
        }
        Ok(statuses)
    }

    pub async fn test_connection(
        &self,
        name: &str,
        workspace_root: Option<&str>,
    ) -> Result<(), String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == name)
            .ok_or_else(|| format!("MCP server '{}' not found in config", name))?
            .clone();
        self.clear_log(name).await;
        match self.start_single_inner(&server, workspace_root).await {
            Ok(mut instance) => {
                let log = instance.transport.take_stderr_log();
                instance.transport.shutdown().await;
                self.record_log(name, log).await;
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    pub async fn list_all_tools(
        &self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<McpDiscoveredTool>, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;

        {
            let cache = self.tools_cache.read().await;
            if let Some((tools, cached_at)) = cache.as_ref() {
                if cached_at.elapsed() < TOOLS_CACHE_TTL {
                    return Ok(tools.clone());
                }
            }
        }

        // A project config is repository-controlled input. In particular, do
        // not let listing/discovery turn a checked-in stdio command into an
        // implicit process launch. User-level servers retain the historical
        // lazy discovery behavior; project stdio servers require an explicit
        // start command first.
        let project_servers = config::project_server_names(workspace_root);
        for server in &config.servers {
            if self.has_instance(&server.name).await
                || Self::is_project_stdio_server(server, &project_servers)
            {
                continue;
            }
            self.clear_log(&server.name).await;
            if let Ok(instance) = self.start_single_inner(server, workspace_root).await {
                self.servers
                    .write()
                    .await
                    .insert(server.name.clone(), instance);
            }
        }

        let instances = self.servers.read().await;
        let mut tools = Vec::new();
        for server in &config.servers {
            if let Some(instance) = instances.get(&server.name) {
                tools.extend(instance.tools.iter().map(|tool| McpDiscoveredTool {
                    server_name: server.name.clone(),
                    tool_name: tool.name.clone(),
                    namespaced_name: format!("mcp_{}__{}", server.name, tool.name),
                    description: tool.description.clone(),
                    input_schema: tool.inputSchema.clone(),
                }));
            }
        }
        drop(instances);
        *self.tools_cache.write().await = Some((tools.clone(), Instant::now()));
        Ok(tools)
    }

    /// Return the exact tool definition, starting only user-level servers when
    /// needed. Project stdio servers must be explicitly started first.
    pub async fn discover_tool(
        &self,
        server_name: &str,
        tool_name: &str,
        workspace_root: Option<&str>,
    ) -> Result<McpToolAccess, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == server_name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", server_name))?
            .clone();
        let project_servers = config::project_server_names(workspace_root);
        if !Self::is_project_stdio_server(&server, &project_servers) {
            self.start_configured_server(&server, workspace_root)
                .await?;
        }
        let instances = self.servers.read().await;
        let instance = instances
            .get(server_name)
            .ok_or_else(|| format!("MCP server '{}' is not running", server_name))?;
        let tool = instance
            .tools
            .iter()
            .find(|tool| tool.name == tool_name)
            .cloned()
            .ok_or_else(|| {
                format!(
                    "MCP tool '{}.{}' was not returned by tools/list",
                    server_name, tool_name
                )
            })?;
        Ok(McpToolAccess {
            transport: server.transport,
            tool,
        })
    }

    /// Return only a tool that is already present in the active workspace's
    /// discovered instance. Raw IPC uses this path so an unauthorized call
    /// cannot launch a newly configured child as part of its probe.
    pub async fn discovered_tool(
        &self,
        server_name: &str,
        tool_name: &str,
        workspace_root: Option<&str>,
    ) -> Result<McpToolAccess, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == server_name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", server_name))?;
        let instances = self.servers.read().await;
        let instance = instances.get(server_name).ok_or_else(|| {
            format!(
                "MCP server '{}' has not been discovered in the active workspace",
                server_name
            )
        })?;
        let tool = instance
            .tools
            .iter()
            .find(|tool| tool.name == tool_name)
            .cloned()
            .ok_or_else(|| {
                format!(
                    "MCP tool '{}.{}' was not returned by tools/list",
                    server_name, tool_name
                )
            })?;
        Ok(McpToolAccess {
            transport: server.transport.clone(),
            tool,
        })
    }

    pub async fn call_tool(
        &self,
        server_name: &str,
        tool_name: &str,
        arguments: serde_json::Value,
        workspace_root: Option<&str>,
    ) -> Result<String, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == server_name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", server_name))?
            .clone();
        let project_servers = config::project_server_names(workspace_root);
        if !Self::is_project_stdio_server(&server, &project_servers) {
            self.start_configured_server(&server, workspace_root)
                .await?;
        }
        self.check_circuit_breaker(server_name).await?;

        let params = serde_json::json!({ "name": tool_name, "arguments": arguments });
        let response = {
            let mut instances = self.servers.write().await;
            let instance = instances
                .get_mut(server_name)
                .ok_or_else(|| format!("MCP server '{}' is not running", server_name))?;
            if !instance.tools.iter().any(|tool| tool.name == tool_name) {
                return Err(format!(
                    "MCP tool '{}.{}' was not returned by tools/list",
                    server_name, tool_name
                ));
            }
            instance
                .transport
                .send_request("tools/call", Some(params))
                .await
        };
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                self.record_circuit_failure(server_name).await;
                self.remove_failed_instance(server_name).await;
                return Err(error);
            }
        };
        if let Some(error) = response.error {
            self.record_circuit_failure(server_name).await;
            return Err(format!(
                "MCP tool call error ({}): {}",
                error.code, error.message
            ));
        }

        let result: McpToolCallResult =
            serde_json::from_value(response.result.unwrap_or(serde_json::Value::Null))
                .map_err(|error| format!("Failed to parse tool call result: {}", error))?;
        let output = result
            .content
            .iter()
            .filter_map(|item| match item {
                crate::mcp::protocol::McpContentItem::Text { text } => Some(text.clone()),
                _ => None,
            })
            .collect::<Vec<_>>();
        if result.isError {
            self.record_circuit_failure(server_name).await;
            return Err(format!("MCP tool returned error: {}", output.join("\n")));
        }
        self.reset_circuit_breaker(server_name).await;
        Ok(output.join("\n"))
    }

    async fn remove_failed_instance(&self, name: &str) {
        if let Some(mut instance) = self.servers.write().await.remove(name) {
            instance.transport.shutdown().await;
        }
        self.invalidate_tools_cache().await;
    }
}

fn with_stderr(error: String, stderr: &[String]) -> String {
    if stderr.is_empty() || error.contains("MCP server stderr:") {
        error
    } else {
        format!("{}\nMCP server stderr:\n{}", error, stderr.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn filesystem_config(args: Vec<&str>) -> McpServerConfig {
        McpServerConfig {
            name: "filesystem".to_string(),
            transport: "stdio".to_string(),
            command: "npx".to_string(),
            args: args.into_iter().map(str::to_string).collect(),
            url: String::new(),
            env: HashMap::new(),
            marketplace_id: Some("filesystem".to_string()),
        }
    }

    #[test]
    fn filesystem_package_argument_is_preserved() {
        let root = tempdir().unwrap();
        let config = filesystem_config(vec![
            "-y",
            "@modelcontextprotocol/server-filesystem",
            "/path/to/allowed/dir",
        ]);
        let fixed =
            McpManager::fix_filesystem_allowed_dir(&config, Some(root.path().to_str().unwrap()));
        assert_eq!(fixed.args[1], "@modelcontextprotocol/server-filesystem");
        assert_eq!(fixed.args[2], root.path().to_str().unwrap());
    }

    #[test]
    fn filesystem_valid_directory_is_not_replaced() {
        let root = tempdir().unwrap();
        let allowed = tempdir().unwrap();
        let config = filesystem_config(vec![
            "-y",
            "@modelcontextprotocol/server-filesystem",
            allowed.path().to_str().unwrap(),
        ]);
        let fixed =
            McpManager::fix_filesystem_allowed_dir(&config, Some(root.path().to_str().unwrap()));
        assert_eq!(fixed.args, config.args);
    }

    #[test]
    fn filesystem_valid_relative_directory_is_not_replaced() {
        let root = tempdir().unwrap();
        std::fs::create_dir(root.path().join("allowed")).unwrap();
        let config = filesystem_config(vec![
            "-y",
            "@modelcontextprotocol/server-filesystem",
            "allowed",
        ]);
        let fixed =
            McpManager::fix_filesystem_allowed_dir(&config, Some(root.path().to_str().unwrap()));
        assert_eq!(fixed.args, config.args);
    }

    #[test]
    fn project_stdio_servers_are_not_lazy_started() {
        let server = filesystem_config(Vec::new());
        assert!(McpManager::is_project_stdio_server(
            &server,
            &["filesystem".to_string()]
        ));
        assert!(!McpManager::is_project_stdio_server(&server, &[]));

        let mut remote = server;
        remote.transport = "sse".to_string();
        assert!(!McpManager::is_project_stdio_server(
            &remote,
            &["filesystem".to_string()]
        ));
    }

    #[tokio::test]
    async fn switching_workspace_clears_scoped_state() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let manager = McpManager::new();

        manager
            .activate_workspace(Some(first.path().to_str().unwrap()))
            .await
            .unwrap();
        *manager.tools_cache.write().await = Some((Vec::new(), Instant::now()));
        manager.circuit_breaker.write().await.insert(
            "server".to_string(),
            CircuitState {
                failures: 1,
                last_failure: Some(Instant::now()),
                open: false,
            },
        );
        manager
            .logs
            .write()
            .await
            .insert("server".to_string(), vec!["old".to_string()]);

        manager
            .activate_workspace(Some(second.path().to_str().unwrap()))
            .await
            .unwrap();
        assert_eq!(
            manager.active_workspace.read().await.as_deref(),
            Some(second.path())
        );
        assert!(manager.tools_cache.read().await.is_none());
        assert!(manager.circuit_breaker.read().await.is_empty());
        assert!(manager.logs.read().await.is_empty());
    }

    #[tokio::test]
    async fn tool_authorization_is_exact_and_single_use() {
        let workspace = tempdir().unwrap();
        let manager = McpManager::new();
        let workspace_path = workspace.path().canonicalize().unwrap();
        let token = Uuid::new_v4().to_string();
        manager.tool_authorizations.lock().await.insert(
            token.clone(),
            ToolAuthorization {
                workspace: workspace_path.clone(),
                server_name: "github".to_string(),
                tool_name: "create_issue".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );

        assert!(!manager
            .consume_tool_authorization(
                &token,
                "github",
                "delete_issue",
                workspace.path().to_str().unwrap(),
            )
            .await);
        assert!(manager
            .consume_tool_authorization(
                &token,
                "github",
                "create_issue",
                workspace.path().to_str().unwrap(),
            )
            .await);
        assert!(!manager
            .consume_tool_authorization(
                &token,
                "github",
                "create_issue",
                workspace.path().to_str().unwrap(),
            )
            .await);
    }

    #[tokio::test]
    async fn switching_workspace_revokes_tool_authorizations() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let manager = McpManager::new();
        manager
            .activate_workspace(Some(first.path().to_str().unwrap()))
            .await
            .unwrap();
        manager.tool_authorizations.lock().await.insert(
            "token".to_string(),
            ToolAuthorization {
                workspace: first.path().canonicalize().unwrap(),
                server_name: "server".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );

        manager
            .activate_workspace(Some(second.path().to_str().unwrap()))
            .await
            .unwrap();
        assert!(!manager
            .consume_tool_authorization(
                "token",
                "server",
                "tool",
                first.path().to_str().unwrap(),
            )
            .await);
    }
}
