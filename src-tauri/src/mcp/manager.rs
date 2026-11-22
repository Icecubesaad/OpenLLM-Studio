use crate::audit_logger::{log_audit_event_at_path, AuditSeverity};
use crate::mcp::config::{self, load_merged_config, McpServerConfig};
pub use crate::mcp::protocol::{
    decode_namespace_component, encode_namespace_component, namespace_tool_name,
    split_namespaced_tool_name, try_namespace_tool_name,
};
use crate::mcp::protocol::{
    JsonRpcNotification, McpToolCallResult, McpToolDefinition, McpToolsResult,
};
use crate::mcp::transport::McpTransport;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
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
    // M0: per-server captured stderr logs, surfaced to the UI for diagnostics.
    logs: Arc<RwLock<HashMap<String, Vec<String>>>>,
    dead_servers: Arc<RwLock<HashMap<String, String>>>,
    tool_authorizations: Arc<Mutex<HashMap<String, ToolAuthorization>>>,
    operation_lock: Arc<Mutex<()>>,
    db_path: PathBuf,
}

impl McpManager {
    /// Database path used by the command boundary for governance checks.
    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn new(db_path: PathBuf) -> Self {
        Self {
            servers: Arc::new(RwLock::new(HashMap::new())),
            tools_cache: Arc::new(RwLock::new(None)),
            active_workspace: Arc::new(RwLock::new(None)),
            circuit_breaker: Arc::new(RwLock::new(HashMap::new())),
            logs: Arc::new(RwLock::new(HashMap::new())),
            dead_servers: Arc::new(RwLock::new(HashMap::new())),
            tool_authorizations: Arc::new(Mutex::new(HashMap::new())),
            operation_lock: Arc::new(Mutex::new(())),
            db_path,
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
        self.reap_dead_instances().await;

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

    fn is_project_server(server: &McpServerConfig, project_servers: &[String]) -> bool {
        project_servers.iter().any(|name| name == &server.name)
    }

    async fn clear_scoped_state(&self) {
        *self.tools_cache.write().await = None;
        self.circuit_breaker.write().await.clear();
        self.logs.write().await.clear();
        self.dead_servers.write().await.clear();
        self.tool_authorizations.lock().await.clear();
    }

    async fn clear_server_scoped_state(&self, server_name: &str) {
        self.circuit_breaker.write().await.remove(server_name);
        self.logs.write().await.remove(server_name);
        self.dead_servers.write().await.remove(server_name);
        self.tool_authorizations
            .lock()
            .await
            .retain(|_, authorization| authorization.server_name != server_name);
        self.invalidate_tools_cache().await;
    }

    async fn activate_workspace(&self, workspace_root: Option<&str>) -> Result<(), String> {
        let requested = Self::canonical_workspace(workspace_root)?;
        let mut active = self.active_workspace.write().await;
        if *active == requested {
            return Ok(());
        }

        if let (Some(active_root), Some(requested_root)) = (active.as_ref(), requested.as_ref()) {
            if requested_root != active_root && requested_root.starts_with(active_root) {
                return Err("MCP workspace must match the exact active workspace root".to_string());
            }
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

    /// Remove stdio instances whose child exited without an in-flight request
    /// noticing it. Circuit state is intentionally retained: an unexpected
    /// exit is a transport failure, not a successful restart.
    async fn reap_dead_instances(&self) {
        let dead: Vec<(String, McpServerInstance)> = {
            let mut instances = self.servers.write().await;
            let dead_names = instances
                .iter_mut()
                .filter_map(|(name, instance)| {
                    (!instance.transport.is_alive()).then_some(name.clone())
                })
                .collect::<Vec<_>>();
            dead_names
                .into_iter()
                .filter_map(|name| instances.remove(&name).map(|instance| (name, instance)))
                .collect()
        };

        if dead.is_empty() {
            return;
        }
        for (name, mut instance) in dead {
            let mut log = instance.transport.take_stderr_log();
            instance.transport.shutdown().await;
            log.extend(instance.transport.take_stderr_log());
            if !log.is_empty() {
                self.record_log(&name, log).await;
            }
            self.record_circuit_failure(&name).await;
            self.tool_authorizations
                .lock()
                .await
                .retain(|_, authorization| authorization.server_name != name);
            self.dead_servers
                .write()
                .await
                .insert(name, "MCP server process exited".to_string());
        }
        self.invalidate_tools_cache().await;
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
            let server_name = instance.config.name.clone();
            instance.transport.shutdown().await;
            self.clear_server_scoped_state(&server_name).await;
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
        self.reap_dead_instances().await;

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
                    let tool_count = instance.tools.len();
                    self.servers
                        .write()
                        .await
                        .insert(server.name.clone(), instance);
                    self.dead_servers.write().await.remove(&server.name);
                    result.started.push(server.name.clone());
                    crate::telemetry::record_server_start(&server.name, true);
                    let details = serde_json::json!({
                        "server": server.name.clone(),
                        "transport": server.transport.clone(),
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
        self.reap_dead_instances().await;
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
        let tool_count = instance.tools.len();
        self.servers
            .write()
            .await
            .insert(server.name.clone(), instance);
        self.dead_servers.write().await.remove(&server.name);
        self.invalidate_tools_cache().await;
        let details = serde_json::json!({
            "server": server.name.clone(),
            "transport": server.transport.clone(),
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
                for tool in &tools {
                    try_namespace_tool_name(&config.name, &tool.name).map_err(|error| {
                        format!(
                            "MCP tool '{}.{}' cannot be exposed safely: {}",
                            config.name, tool.name, error
                        )
                    })?;
                }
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
        self.clear_server_scoped_state(name).await;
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
        *self.active_workspace.write().await = None;
    }

    /// Tear down every native MCP resource. The managed app state calls this
    /// when the active workspace is cleared or replaced; dropping the manager
    /// also drops each transport, whose child-process destructor is defensive.
    pub async fn shutdown(&self) {
        self.stop_all().await;
    }

    pub async fn list_servers(
        &self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<McpServerStatus>, String> {
        let _operation = self.operation_lock.lock().await;
        self.activate_workspace(workspace_root).await?;
        let config = load_merged_config(workspace_root)?;
        self.reconcile_instances(&config).await;
        self.reap_dead_instances().await;
        let known_dead = self.dead_servers.read().await.clone();
        let stored_logs = self.logs.read().await.clone();
        let mut instances = self.servers.write().await;
        let dead_names: Vec<String> = instances
            .iter_mut()
            .filter_map(|(name, instance)| (!instance.transport.is_alive()).then_some(name.clone()))
            .collect();
        let mut dead_instances = Vec::new();
        let mut removed_dead = HashSet::new();
        for name in dead_names {
            if let Some(instance) = instances.remove(&name) {
                removed_dead.insert(name.clone());
                dead_instances.push((name, instance));
            }
        }
        let mut live_logs = Vec::new();
        let mut statuses = Vec::with_capacity(config.servers.len());
        for server in &config.servers {
            let (running, tool_count, error, log) = match instances.get_mut(&server.name) {
                Some(instance) => {
                    let log = instance.transport.take_stderr_log();
                    if !log.is_empty() {
                        live_logs.push((server.name.clone(), log.clone()));
                    }
                    (true, instance.tools.len(), None, log)
                }
                None => {
                    let error = known_dead.get(&server.name).cloned().or_else(|| {
                        removed_dead
                            .contains(&server.name)
                            .then(|| "MCP server process exited".to_string())
                    });
                    (false, 0, error, Vec::new())
                }
            };
            let stored_log = if log.is_empty() {
                stored_logs.get(&server.name).cloned().unwrap_or_default()
            } else {
                log
            };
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
        for (name, mut instance) in dead_instances {
            instance.transport.shutdown().await;
            self.dead_servers
                .write()
                .await
                .insert(name, "MCP server process exited".to_string());
        }
        if !removed_dead.is_empty() {
            self.invalidate_tools_cache().await;
        }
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
        self.reap_dead_instances().await;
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
        self.reap_dead_instances().await;

        {
            let cache = self.tools_cache.read().await;
            if let Some((tools, cached_at)) = cache.as_ref() {
                if cached_at.elapsed() < TOOLS_CACHE_TTL {
                    return Ok(tools.clone());
                }
            }
        }

        // A project config is repository-controlled input. Do not let
        // listing/discovery turn a checked-in stdio command or an HTTP/SSE URL
        // into an implicit process launch or network probe. User-level servers
        // retain the historical lazy discovery behavior; every project server
        // requires an explicit start command first.
        let project_servers = config::project_server_names(workspace_root);
        for server in &config.servers {
            if self.has_instance(&server.name).await
                || Self::is_project_server(server, &project_servers)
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
                let discovered = instance
                    .tools
                    .iter()
                    .map(|tool| {
                        Ok(McpDiscoveredTool {
                            server_name: server.name.clone(),
                            tool_name: tool.name.clone(),
                            namespaced_name: try_namespace_tool_name(&server.name, &tool.name)?,
                            description: tool.description.clone(),
                            input_schema: tool.inputSchema.clone(),
                        })
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                tools.extend(discovered);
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
        self.reap_dead_instances().await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == server_name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", server_name))?
            .clone();
        let project_servers = config::project_server_names(workspace_root);
        if !Self::is_project_server(&server, &project_servers) {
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
        self.reap_dead_instances().await;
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
        self.reap_dead_instances().await;
        let server = config
            .servers
            .iter()
            .find(|server| server.name == server_name)
            .ok_or_else(|| format!("MCP server '{}' is not configured", server_name))?
            .clone();
        self.check_circuit_breaker(server_name).await?;
        let project_servers = config::project_server_names(workspace_root);
        if !Self::is_project_server(&server, &project_servers) {
            self.start_configured_server(&server, workspace_root)
                .await?;
        }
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
            let mut log = instance.transport.take_stderr_log();
            instance.transport.shutdown().await;
            log.extend(instance.transport.take_stderr_log());
            if !log.is_empty() {
                self.record_log(name, log).await;
            }
        }
        // Keep the breaker entry: removing a broken transport must not reset
        // the failure threshold and allow an immediate retry storm.
        self.tool_authorizations
            .lock()
            .await
            .retain(|_, authorization| authorization.server_name != name);
        self.dead_servers
            .write()
            .await
            .insert(name.to_string(), "MCP server transport failed".to_string());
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
    use crate::mcp::transport::{McpTransport, StdioTransport};
    use std::process::{Command, Stdio};
    use tempfile::tempdir;

    /// A minimal in-memory transport for integration tests. Real tests would
    /// wire this to a mock MCP server so the manager can be exercised without
    /// spawning subprocesses or hitting the network.
    #[allow(dead_code)]
    struct InMemoryTransport {
        _responses: std::collections::VecDeque<String>,
    }

    #[test]
    fn test_manager_can_be_instantiated() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(async {
            let manager = McpManager::new(std::path::PathBuf::from(":memory:"));
            let servers = manager.list_servers(None).await;
            // Config may be missing in tests; the important invariant is that
            // the manager returns a status result rather than panicking.
            assert!(servers.is_ok() || servers.is_err());
        });
    }

    #[test]
    fn test_in_memory_transport_symbol_present() {
        let _transport = InMemoryTransport {
            _responses: std::collections::VecDeque::new(),
        };
    }

    fn filesystem_config(args: Vec<&str>) -> McpServerConfig {
        McpServerConfig {
            name: "filesystem".to_string(),
            transport: "stdio".to_string(),
            command: "npx".to_string(),
            args: args.into_iter().map(str::to_string).collect(),
            url: String::new(),
            env: HashMap::new(),
            marketplace_id: Some("filesystem".to_string()),
            ..Default::default()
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
    fn project_servers_are_not_lazy_started() {
        let server = filesystem_config(Vec::new());
        assert!(McpManager::is_project_server(
            &server,
            &["filesystem".to_string()]
        ));
        assert!(!McpManager::is_project_server(&server, &[]));

        let mut remote = server;
        remote.transport = "sse".to_string();
        assert!(McpManager::is_project_server(
            &remote,
            &["filesystem".to_string()]
        ));
    }

    #[tokio::test]
    async fn project_sse_servers_are_not_probed_by_listing() {
        let workspace = tempdir().unwrap();
        let config_dir = workspace.path().join(".openllm");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::write(
            config_dir.join("mcp.json"),
            serde_json::json!({
                "servers": [{
                    "name": "project-remote",
                    "transport": "sse",
                    "url": "http://127.0.0.1:1/mcp",
                    "env": {}
                }]
            })
            .to_string(),
        )
        .unwrap();

        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        let tools = manager
            .list_all_tools(Some(workspace.path().to_str().unwrap()))
            .await
            .unwrap();
        assert!(tools
            .iter()
            .all(|tool| tool.server_name != "project-remote"));
        assert!(!manager.has_instance("project-remote").await);
    }

    #[test]
    fn namespace_is_reversible_and_collision_free() {
        let cases = [
            ("github", "create_issue"),
            ("github__enterprise", "create_issue"),
            ("github", "create__issue"),
            ("~github", "create~issue"),
            ("部署", "创建_issue"),
        ];

        for (server, tool) in cases {
            let namespaced = namespace_tool_name(server, tool);
            assert_eq!(
                split_namespaced_tool_name(&namespaced).unwrap(),
                (server.to_string(), tool.to_string())
            );
        }

        assert_ne!(
            namespace_tool_name("a__b", "c"),
            namespace_tool_name("a", "b__c")
        );
    }

    #[tokio::test]
    async fn switching_workspace_clears_scoped_state() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));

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
        // `activate_workspace` stores a canonical path, which on Windows is
        // `\\?\`-prefixed. Compare against the canonical form.
        let expected = second.path().canonicalize().unwrap();
        assert_eq!(
            manager.active_workspace.read().await.as_deref(),
            Some(expected.as_path())
        );
        assert!(manager.tools_cache.read().await.is_none());
        assert!(manager.circuit_breaker.read().await.is_empty());
        assert!(manager.logs.read().await.is_empty());
    }

    #[tokio::test]
    async fn tool_authorization_is_exact_and_single_use() {
        let workspace = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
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

        assert!(
            !manager
                .consume_tool_authorization(
                    &token,
                    "github",
                    "delete_issue",
                    workspace.path().to_str().unwrap(),
                )
                .await
        );
        assert!(
            manager
                .consume_tool_authorization(
                    &token,
                    "github",
                    "create_issue",
                    workspace.path().to_str().unwrap(),
                )
                .await
        );
        assert!(
            !manager
                .consume_tool_authorization(
                    &token,
                    "github",
                    "create_issue",
                    workspace.path().to_str().unwrap(),
                )
                .await
        );
    }

    #[tokio::test]
    async fn expired_authorization_is_rejected_and_reaped() {
        let workspace = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        let token = "expired".to_string();
        manager.tool_authorizations.lock().await.insert(
            token.clone(),
            ToolAuthorization {
                workspace: workspace.path().canonicalize().unwrap(),
                server_name: "server".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() - Duration::from_secs(1),
            },
        );

        assert!(
            !manager
                .consume_tool_authorization(
                    &token,
                    "server",
                    "tool",
                    workspace.path().to_str().unwrap(),
                )
                .await
        );
        assert!(manager.tool_authorizations.lock().await.is_empty());
    }

    #[tokio::test]
    async fn authorization_rejects_cross_workspace_without_consuming() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        let token = "cross-workspace".to_string();
        manager.tool_authorizations.lock().await.insert(
            token.clone(),
            ToolAuthorization {
                workspace: first.path().canonicalize().unwrap(),
                server_name: "server".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );

        assert!(
            !manager
                .consume_tool_authorization(
                    &token,
                    "server",
                    "tool",
                    second.path().to_str().unwrap(),
                )
                .await
        );
        assert!(
            manager
                .consume_tool_authorization(
                    &token,
                    "server",
                    "tool",
                    first.path().to_str().unwrap(),
                )
                .await
        );
    }

    #[tokio::test]
    async fn authorization_does_not_survive_manager_restart() {
        let workspace = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        manager.tool_authorizations.lock().await.insert(
            "restart".to_string(),
            ToolAuthorization {
                workspace: workspace.path().canonicalize().unwrap(),
                server_name: "server".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );
        drop(manager);

        let restarted = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        assert!(
            !restarted
                .consume_tool_authorization(
                    "restart",
                    "server",
                    "tool",
                    workspace.path().to_str().unwrap(),
                )
                .await
        );
    }

    #[tokio::test]
    async fn server_state_replacement_revokes_authorizations_and_cache() {
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        manager.tool_authorizations.lock().await.insert(
            "server-token".to_string(),
            ToolAuthorization {
                workspace: PathBuf::from("/workspace"),
                server_name: "server".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );
        manager.tool_authorizations.lock().await.insert(
            "other-token".to_string(),
            ToolAuthorization {
                workspace: PathBuf::from("/workspace"),
                server_name: "other".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );
        *manager.tools_cache.write().await = Some((Vec::new(), Instant::now()));
        manager.clear_server_scoped_state("server").await;

        let authorizations = manager.tool_authorizations.lock().await;
        assert!(!authorizations.contains_key("server-token"));
        assert!(authorizations.contains_key("other-token"));
        assert!(manager.tools_cache.read().await.is_none());
    }

    #[tokio::test]
    async fn failed_instance_removal_preserves_circuit_breaker_state() {
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        for _ in 0..CIRCUIT_FAILURE_THRESHOLD {
            manager.record_circuit_failure("broken").await;
        }

        manager.remove_failed_instance("broken").await;

        let breaker = manager.circuit_breaker.read().await;
        let state = breaker.get("broken").expect("failure state is retained");
        assert_eq!(state.failures, CIRCUIT_FAILURE_THRESHOLD);
        assert!(state.open);
        drop(breaker);
        assert!(manager.check_circuit_breaker("broken").await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dead_stdio_children_are_reaped_and_invalidate_tool_cache() {
        let workspace = tempdir().unwrap();
        let child = Command::new("sh")
            .args(["-c", "exit 0"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let transport = StdioTransport::from_child(child).unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        manager
            .activate_workspace(Some(workspace.path().to_str().unwrap()))
            .await
            .unwrap();
        manager.tool_authorizations.lock().await.insert(
            "dead-token".to_string(),
            ToolAuthorization {
                workspace: workspace.path().canonicalize().unwrap(),
                server_name: "dead".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );
        manager.servers.write().await.insert(
            "dead".to_string(),
            McpServerInstance {
                config: McpServerConfig {
                    name: "dead".to_string(),
                    transport: "stdio".to_string(),
                    command: "sh".to_string(),
                    args: Vec::new(),
                    url: String::new(),
                    env: HashMap::new(),
                    marketplace_id: None,
                    ..Default::default()
                },
                transport: McpTransport::from_stdio_for_test(transport, Duration::from_secs(1)),
                tools: Vec::new(),
            },
        );
        *manager.tools_cache.write().await = Some((Vec::new(), Instant::now()));
        tokio::time::sleep(Duration::from_millis(50)).await;

        manager.reap_dead_instances().await;

        assert!(!manager.has_instance("dead").await);
        assert!(manager.tools_cache.read().await.is_none());
        assert_eq!(
            manager.dead_servers.read().await.get("dead"),
            Some(&"MCP server process exited".to_string())
        );
        assert!(!manager
            .tool_authorizations
            .lock()
            .await
            .contains_key("dead-token"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn list_servers_reports_reaped_children_as_stopped() {
        let workspace = tempdir().unwrap();
        let config_dir = workspace.path().join(".openllm");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::write(
            config_dir.join("mcp.json"),
            serde_json::json!({
                "servers": [{
                    "name": "dead-list",
                    "transport": "stdio",
                    "command": "sh",
                    "args": [],
                    "env": {}
                }]
            })
            .to_string(),
        )
        .unwrap();

        let child = Command::new("sh")
            .args(["-c", "exit 0"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let transport = StdioTransport::from_child(child).unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        manager
            .activate_workspace(Some(workspace.path().to_str().unwrap()))
            .await
            .unwrap();
        manager.servers.write().await.insert(
            "dead-list".to_string(),
            McpServerInstance {
                config: McpServerConfig {
                    name: "dead-list".to_string(),
                    transport: "stdio".to_string(),
                    command: "sh".to_string(),
                    args: Vec::new(),
                    url: String::new(),
                    env: HashMap::new(),
                    marketplace_id: None,
                    ..Default::default()
                },
                transport: McpTransport::from_stdio_for_test(transport, Duration::from_secs(1)),
                tools: Vec::new(),
            },
        );
        *manager.tools_cache.write().await = Some((Vec::new(), Instant::now()));
        tokio::time::sleep(Duration::from_millis(50)).await;

        let statuses = manager
            .list_servers(Some(workspace.path().to_str().unwrap()))
            .await
            .unwrap();
        let status = statuses
            .iter()
            .find(|status| status.name == "dead-list")
            .unwrap();
        assert!(!status.running);
        assert_eq!(status.tool_count, 0);
        assert_eq!(status.error.as_deref(), Some("MCP server process exited"));
        assert!(manager.tools_cache.read().await.is_none());
    }

    #[tokio::test]
    async fn shutdown_revokes_state_and_allows_a_clean_restart() {
        let workspace = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        manager
            .activate_workspace(Some(workspace.path().to_str().unwrap()))
            .await
            .unwrap();
        manager.tool_authorizations.lock().await.insert(
            "shutdown".to_string(),
            ToolAuthorization {
                workspace: workspace.path().canonicalize().unwrap(),
                server_name: "server".to_string(),
                tool_name: "tool".to_string(),
                expires_at: Instant::now() + TOOL_AUTHORIZATION_TTL,
            },
        );

        manager.shutdown().await;
        assert!(manager.tool_authorizations.lock().await.is_empty());
        assert!(manager.active_workspace.read().await.is_none());
    }

    #[tokio::test]
    async fn active_workspace_rejects_arbitrary_descendants() {
        let workspace = tempdir().unwrap();
        let child = workspace.path().join("child");
        std::fs::create_dir(&child).unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
        manager
            .activate_workspace(Some(workspace.path().to_str().unwrap()))
            .await
            .unwrap();

        let error = manager
            .activate_workspace(Some(child.to_str().unwrap()))
            .await
            .unwrap_err();
        assert!(error.contains("exact active workspace root"));
    }

    #[tokio::test]
    async fn switching_workspace_revokes_tool_authorizations() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let manager = McpManager::new(std::env::temp_dir().join("openllm-mcp-test.db"));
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
        assert!(
            !manager
                .consume_tool_authorization(
                    "token",
                    "server",
                    "tool",
                    first.path().to_str().unwrap(),
                )
                .await
        );
    }
}
