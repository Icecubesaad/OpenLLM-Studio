use crate::audit_logger::{log_audit_event_at_path, AuditSeverity};
use crate::error::AppError;
use crate::models::GpuBackend;
use crate::secure_key_storage::{load_rpc_token, persist_rpc_token};
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;
use tokio::time::timeout;

/// mDNS service type used to advertise and discover OpenLLM RPC workers.
const MDNS_SERVICE_TYPE: &str = "_openllm-rpc._tcp.local.";

/// Default browse duration for mDNS discovery.
const MDNS_BROWSE_TIMEOUT: Duration = Duration::from_secs(3);

/// Parse a TXT-record GPU backend value into the canonical `GpuBackend` enum.
fn parse_gpu_backend(s: &str) -> GpuBackend {
    match s.to_ascii_lowercase().as_str() {
        "amd" | "rocm" | "hip" => GpuBackend::Amd,
        "intel" | "openvino" | "sycl" => GpuBackend::Intel,
        "apple_metal" | "metal" | "apple" => GpuBackend::AppleMetal,
        "cpu_only" | "cpu" => GpuBackend::CpuOnly,
        _ => GpuBackend::Nvidia,
    }
}

/// Status of a worker node in the distributed GPU cluster.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeStatus {
    Online,
    Offline,
    Busy,
    Unknown,
}

/// A single discovered or manually-added cluster worker node.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterNode {
    /// Unique node identifier (UUID or user-supplied name).
    pub id: String,
    /// Hostname or IP address of the worker.
    pub host: String,
    /// RPC server port on the worker (default 50052).
    pub port: u16,
    /// Operating system: windows, macos, linux.
    pub os: String,
    /// GPU backend the worker exposes (cuda, metal, vulkan, hip, rocm, sycl, openvino).
    pub gpu_backend: GpuBackend,
    /// Total GPU memory in GB.
    pub vram_total_gb: f64,
    /// Free GPU memory in GB at discovery time.
    pub vram_free_gb: f64,
    /// Current health/status of the node.
    pub status: NodeStatus,
    /// Optional authentication token required to connect to this worker.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<String>,
    /// Models currently loaded on this node. Used for model-aware routing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub loaded_models: Vec<String>,
}

/// Generate a 256-bit hex auth token for RPC workers.
pub fn generate_rpc_auth_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

impl ClusterNode {
    /// Full RPC endpoint address for this node.
    pub fn rpc_addr(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    /// TLS certificate PEM for this node from secure storage, if present.
    pub fn tls_cert(&self) -> Result<Option<String>, crate::error::AppError> {
        crate::secure_key_storage::load_worker_cert(&self.id)
    }

    /// TLS private key PEM for this node from secure storage, if present.
    pub fn tls_key(&self) -> Result<Option<String>, crate::error::AppError> {
        crate::secure_key_storage::load_worker_key(&self.id)
    }

    /// RPC endpoint address with embedded auth token (application-layer format).
    pub fn rpc_addr_with_auth(&self) -> String {
        match self.auth_token {
            Some(ref token) => format!("{}@{}", token, self.rpc_addr()),
            None => self.rpc_addr(),
        }
    }

    /// Validate an incoming RPC auth token.
    pub fn authenticate(&self, token: &str) -> bool {
        match self.auth_token {
            Some(ref expected) => expected == token,
            None => false,
        }
    }

    /// Check whether the RPC endpoint is reachable within `timeout_ms`.
    pub async fn check_health(&self, timeout_ms: u64) -> bool {
        // Enforced egress guard: never open the socket when policy denies.
        if crate::egress::ensure_egress_allowed_for(None, &self.rpc_addr()).is_err() {
            tracing::warn!("[cluster] RPC health check blocked by egress policy");
            return false;
        }
        tokio::time::timeout(
            std::time::Duration::from_millis(timeout_ms),
            tokio::net::TcpStream::connect(self.rpc_addr()),
        )
        .await
        .is_ok_and(|r| r.is_ok())
    }
}

/// Lightweight cluster registry that tracks discovered and manually-added workers.
#[derive(Debug, Clone, Default)]
pub struct ClusterRegistry {
    nodes: Arc<RwLock<Vec<ClusterNode>>>,
    /// Optional audit database path. When set, cluster membership changes are
    /// logged for compliance dashboards.
    audit_db_path: Option<PathBuf>,
}

impl ClusterRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Configure an audit database path for cluster membership events.
    pub fn with_audit_db(self, path: impl Into<PathBuf>) -> Self {
        Self {
            audit_db_path: Some(path.into()),
            ..self
        }
    }

    fn log_event(&self, event_type: &str, details: &str, severity: AuditSeverity) {
        if let Some(ref path) = self.audit_db_path {
            log_audit_event_at_path(path, event_type, severity, None, None, None, details);
        }
    }

    /// Add a node manually (e.g., from UI input or team config).
    pub async fn add_node(&self, node: ClusterNode) {
        let mut nodes = self.nodes.write().await;
        // Replace existing node with the same id/host:port.
        nodes.retain(|n| n.id != node.id && n.rpc_addr() != node.rpc_addr());
        let addr = node.rpc_addr();
        let backend = format!("{:?}", node.gpu_backend);
        let node_id = node.id.clone();
        nodes.push(node);
        drop(nodes);
        self.log_event(
            "cluster_node_added",
            &format!("added {} ({}, backend {})", addr, node_id, backend),
            AuditSeverity::Info,
        );
    }

    /// Remove a node by id.
    pub async fn remove_node(&self, id: &str) {
        let mut nodes = self.nodes.write().await;
        let removed: Vec<String> = nodes
            .iter()
            .filter(|n| n.id == id)
            .map(|n| n.rpc_addr())
            .collect();
        nodes.retain(|n| n.id != id);
        drop(nodes);
        if let Some(addr) = removed.first() {
            self.log_event(
                "cluster_node_removed",
                &format!("removed {} ({})", addr, id),
                AuditSeverity::Info,
            );
        }
    }

    /// List all known nodes.
    pub async fn list_nodes(&self) -> Vec<ClusterNode> {
        self.nodes.read().await.clone()
    }

    /// Mark a node as offline/online.
    pub async fn set_status(&self, id: &str, status: NodeStatus) {
        let mut nodes = self.nodes.write().await;
        let old_status = if let Some(n) = nodes.iter_mut().find(|n| n.id == id) {
            let old = n.status.clone();
            n.status = status.clone();
            Some(old)
        } else {
            None
        };
        drop(nodes);
        if let Some(old) = old_status {
            if old != status {
                let severity = match status {
                    NodeStatus::Offline => AuditSeverity::Warning,
                    _ => AuditSeverity::Info,
                };
                self.log_event(
                    "cluster_node_status_changed",
                    &format!("node {} status changed from {:?} to {:?}", id, old, status),
                    severity,
                );
            }
        }
    }

    /// Run health checks on all registered nodes and update their status.
    pub async fn run_health_checks(&self, timeout_ms: u64) {
        let nodes = self.list_nodes().await;
        for node in nodes {
            let healthy = node.check_health(timeout_ms).await;
            self.set_status(
                &node.id,
                if healthy { NodeStatus::Online } else { NodeStatus::Offline },
            )
            .await;
        }
    }

    /// Assign a fresh auth token to every node that does not already have one,
    /// and persist each token to secure filesystem-backed storage.
    pub async fn ensure_auth_tokens(&self) {
        let mut nodes = self.nodes.write().await;
        for node in nodes.iter_mut() {
            if node.auth_token.is_none() {
                let token = generate_rpc_auth_token();
                // Best-effort persistence; if the secure store is unavailable
                // (e.g., read-only config dir) the token still lives in memory.
                let _ = persist_rpc_token(&node.id, &token);
                node.auth_token = Some(token);
            }
        }
    }

    /// Ensure every registered node has a worker TLS certificate signed by the
    /// cluster CA. The CA and certificates are persisted to secure storage.
    ///
    /// If TLS is disabled via `OPENLLM_RPC_TLS=0`, this is a no-op.
    pub async fn ensure_tls_credentials(&self) -> Result<(), crate::error::AppError> {
        if !crate::cluster_tls::tls_enabled_for_cluster() {
            return Ok(());
        }
        // Ensure the CA exists first so each worker cert has a signer.
        let _ = crate::cluster_tls::ensure_cluster_ca()?;
        let nodes = self.list_nodes().await;
        for node in nodes {
            let _ = crate::cluster_tls::ensure_worker_cert(&node.id)?;
        }
        Ok(())
    }

    /// Return the auth token for a node, loading from secure storage if it is
    /// not currently held in memory.
    pub async fn auth_token(&self, id: &str) -> Option<String> {
        {
            let nodes = self.nodes.read().await;
            if let Some(node) = nodes.iter().find(|n| n.id == id) {
                if let Some(ref token) = node.auth_token {
                    return Some(token.clone());
                }
            }
        }
        load_rpc_token(id).ok().flatten()
    }

    /// Mark a model as loaded on a specific node.
    pub async fn mark_model_loaded(&self, node_id: &str, model_name: &str) {
        let mut nodes = self.nodes.write().await;
        if let Some(n) = nodes.iter_mut().find(|n| n.id == node_id) {
            if !n.loaded_models.contains(&model_name.to_string()) {
                n.loaded_models.push(model_name.to_string());
            }
        }
    }

    /// Mark a model as unloaded on a specific node.
    pub async fn mark_model_unloaded(&self, node_id: &str, model_name: &str) {
        let mut nodes = self.nodes.write().await;
        if let Some(n) = nodes.iter_mut().find(|n| n.id == node_id) {
            n.loaded_models.retain(|m| m != model_name);
        }
    }
}

/// Simple model-aware router that selects the best node for an inference
/// request from a cluster registry.
#[derive(Debug, Clone)]
pub struct ClusterRouter {
    registry: ClusterRegistry,
}

impl ClusterRouter {
    pub fn new(registry: ClusterRegistry) -> Self {
        Self { registry }
    }

    /// Select the best node to run `model_name`.
    ///
    /// Preference order:
    /// 1. Online node that already has the model loaded.
    /// 2. Online node with the most free VRAM.
    /// 3. None if no online nodes are available.
    pub async fn select_node_for_model(&self, model_name: &str) -> Option<ClusterNode> {
        let nodes = self.registry.list_nodes().await;
        nodes
            .into_iter()
            .filter(|n| n.status == NodeStatus::Online)
            .max_by(|a, b| {
                let a_has = a.loaded_models.contains(&model_name.to_string()) as i32;
                let b_has = b.loaded_models.contains(&model_name.to_string()) as i32;
                // First compare by model loaded, then by free VRAM.
                a_has
                    .cmp(&b_has)
                    .then(a.vram_free_gb.partial_cmp(&b.vram_free_gb).unwrap_or(std::cmp::Ordering::Equal))
            })
    }

    /// Return all online nodes sorted from most to least preferred.
    pub async fn ranked_nodes(&self, model_name: &str) -> Vec<ClusterNode> {
        let mut nodes: Vec<_> = self
            .registry
            .list_nodes()
            .await
            .into_iter()
            .filter(|n| n.status == NodeStatus::Online)
            .collect();
        nodes.sort_by(|a, b| {
            let a_has = a.loaded_models.contains(&model_name.to_string()) as i32;
            let b_has = b.loaded_models.contains(&model_name.to_string()) as i32;
            b_has
                .cmp(&a_has)
                .then(b.vram_free_gb.partial_cmp(&a.vram_free_gb).unwrap_or(std::cmp::Ordering::Equal))
        });
        nodes
    }
}

/// Plans and tracks model-file synchronization to remote workers.
///
/// In the MVP this only produces a sync plan (download command + target path).
/// A later iteration will perform the actual transfer over HTTP or rsync and
/// report progress back to the registry.
#[derive(Debug, Clone, Default)]
pub struct ModelSync;

impl ModelSync {
    pub fn new() -> Self {
        Self
    }

    /// Return a shell command to download `model_name` from `source_url` onto
    /// `node` if the model is not already loaded there. Returns `None` when the
    /// worker already has the model.
    pub fn sync_plan(node: &ClusterNode, model_name: &str, source_url: &str) -> Option<String> {
        if node.loaded_models.contains(&model_name.to_string()) {
            None
        } else {
            Some(format!(
                "curl -fsSL -o \"{}\" \"{}\"",
                Self::remote_model_path(node, model_name),
                source_url
            ))
        }
    }

    /// Default path where a model is stored on a worker.
    pub fn remote_model_path(node: &ClusterNode, model_name: &str) -> String {
        format!("//{}/models/{}", node.rpc_addr(), model_name)
    }
}

/// Discover local RPC workers.
///
/// Uses mDNS-SD to browse for `_openllm-rpc._tcp` services advertised by
/// worker nodes. Discovered nodes are returned as `ClusterNode` instances with
/// `status = Online` and no auth token; auth tokens are assigned later via the
/// registry. Manual add-by-IP remains available through `ClusterRegistry::add_node`.
pub struct ClusterDiscovery {
    registry: ClusterRegistry,
}

impl ClusterDiscovery {
    pub fn new(registry: ClusterRegistry) -> Self {
        Self { registry }
    }

    /// Discover workers via mDNS service `_openllm-rpc._tcp`.
    ///
    /// Browses the LAN for up to `MDNS_BROWSE_TIMEOUT` (3 seconds), collects
    /// resolved services, and converts their TXT records into `ClusterNode`
    /// entries. Errors starting the mDNS daemon or browsing are logged and
    /// result in an empty discovery list.
    pub async fn discover_mdns_workers(&self) -> Vec<ClusterNode> {
        // mDNS uses the IPv4 multicast group; gate it like any other egress so
        // air-gapped installs never emit discovery traffic.
        if crate::egress::ensure_egress_allowed_for(None, "224.0.0.251:5353").is_err() {
            tracing::warn!("[cluster] mDNS discovery blocked by egress policy");
            return Vec::new();
        }
        let daemon = match ServiceDaemon::new() {
            Ok(d) => d,
            Err(e) => {
                tracing::error!("failed to create mDNS daemon: {e}");
                return Vec::new();
            }
        };

        let receiver = match daemon.browse(MDNS_SERVICE_TYPE) {
            Ok(r) => r,
            Err(e) => {
                tracing::error!("failed to browse mDNS service {MDNS_SERVICE_TYPE}: {e}");
                let _ = daemon.shutdown();
                return Vec::new();
            }
        };

        let mut discovered: Vec<ClusterNode> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let deadline = tokio::time::Instant::now() + MDNS_BROWSE_TIMEOUT;

        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }

            match timeout(remaining, receiver.recv_async()).await {
                Ok(Ok(ServiceEvent::ServiceResolved(info))) => {
                    if let Some(node) = Self::node_from_service_info(&info) {
                        let key = (node.host.clone(), node.port);
                        if seen.insert(key) {
                            discovered.push(node);
                        }
                    }
                }
                Ok(Ok(ServiceEvent::SearchStopped(_))) => break,
                Ok(Ok(_)) => continue,
                Ok(Err(_)) => break,
                Err(_) => break,
            }
        }

        let _ = daemon.shutdown();
        discovered
    }

    /// Convert a resolved mDNS `ServiceInfo` into a `ClusterNode`.
    fn node_from_service_info(info: &ServiceInfo) -> Option<ClusterNode> {
        let props = info.get_properties();
        let get = |key: &str| props.get_property_val_str(key);

        let id = get("node_id")
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                info.get_fullname()
                    .trim_end_matches(MDNS_SERVICE_TYPE)
                    .trim_end_matches('.')
                    .to_string()
            });

        let host = get("host").map(|s| s.to_string()).unwrap_or_else(|| {
            info.get_addresses()
                .iter()
                .next()
                .map(|ip| ip.to_string())
                .unwrap_or_else(|| info.get_hostname().to_string())
        });

        let port = get("port")
            .and_then(|s| s.parse().ok())
            .unwrap_or_else(|| info.get_port());

        let os = get("os").unwrap_or("unknown").to_string();
        let gpu_backend = parse_gpu_backend(get("gpu_backend").unwrap_or("nvidia"));
        let vram_total_gb = get("vram_total_gb")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0.0);
        let vram_free_gb = get("vram_free_gb")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0.0);

        Some(ClusterNode {
            id,
            host,
            port,
            os,
            gpu_backend,
            vram_total_gb,
            vram_free_gb,
            status: NodeStatus::Online,
            auth_token: None,
            loaded_models: Vec::new(),
        })
    }

    /// Probe a list of candidate socket addresses to see if they respond as RPC
    /// workers. Returns nodes for any host:port that opens a TCP connection.
    pub async fn probe_rpc_endpoints(&self, endpoints: &[SocketAddr]) -> Vec<ClusterNode> {
        let mut found = Vec::new();
        for addr in endpoints {
            // Enforced egress guard: skip targets the policy does not allow.
            if crate::egress::ensure_egress_allowed_for(None, &addr.to_string()).is_err() {
                tracing::warn!("[cluster] RPC endpoint probe blocked by egress policy");
                continue;
            }
            if tokio::net::TcpStream::connect(addr).await.is_ok() {
                found.push(ClusterNode {
                    id: format!("rpc-{}", addr),
                    host: addr.ip().to_string(),
                    port: addr.port(),
                    os: std::env::consts::OS.to_string(),
                    gpu_backend: GpuBackend::Nvidia,
                    vram_total_gb: 0.0,
                    vram_free_gb: 0.0,
                    status: NodeStatus::Online,
                    auth_token: None,
                    loaded_models: Vec::new(),
                });
            }
        }
        found
    }
}

/// Advertise this process as an OpenLLM RPC worker over mDNS.
///
/// The daemon keeps the service registration alive for as long as the returned
/// `MdnsAdvertiser` is held. Dropping it shuts the daemon down, removing the
/// advertisement.
pub struct MdnsAdvertiser {
    daemon: ServiceDaemon,
    #[allow(dead_code)]
    instance_name: String,
}

impl MdnsAdvertiser {
    /// Register an `_openllm-rpc._tcp` service for `node`.
    pub async fn advertise(node: &ClusterNode) -> Result<Self, AppError> {
        // Enforced egress guard: advertising is outbound multicast traffic.
        crate::egress::ensure_egress_allowed_for(None, "224.0.0.251:5353")?;
        let daemon = ServiceDaemon::new().map_err(|e| {
            AppError::NetworkError(format!("failed to create mDNS daemon: {e}"))
        })?;

        let instance_name = format!("{}-{}", node.id, uuid::Uuid::new_v4());
        let host_name = format!("{}.local.", node.host.trim_end_matches('.'));

        let ip: IpAddr = node.host.parse().unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));

        let properties: HashMap<String, String> = [
            ("node_id", node.id.clone()),
            ("host", node.host.clone()),
            ("port", node.port.to_string()),
            ("os", node.os.clone()),
            (
                "gpu_backend",
                format!("{:?}", node.gpu_backend).to_ascii_lowercase(),
            ),
            ("vram_total_gb", node.vram_total_gb.to_string()),
            ("vram_free_gb", node.vram_free_gb.to_string()),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();

        let service_info = ServiceInfo::new(
            MDNS_SERVICE_TYPE,
            &instance_name,
            &host_name,
            ip,
            node.port,
            Some(properties),
        )
        .map_err(|e| AppError::NetworkError(format!("invalid mDNS service info: {e}")))?;

        daemon
            .register(service_info)
            .map_err(|e| AppError::NetworkError(format!("failed to register mDNS service: {e}")))?;

        Ok(Self {
            daemon,
            instance_name,
        })
    }
}

impl Drop for MdnsAdvertiser {
    fn drop(&mut self) {
        let _ = self.daemon.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires a functional multicast/mDNS network; run manually on a LAN"]    async fn discover_mdns_workers() {
        let registry = ClusterRegistry::new();
        let discovery = ClusterDiscovery::new(registry.clone());

        // Advertise a local worker over mDNS.
        let advertised = ClusterNode {
            id: "test-worker-1".to_string(),
            host: "127.0.0.1".to_string(),
            port: 50052,
            os: "linux".to_string(),
            gpu_backend: GpuBackend::Amd,
            vram_total_gb: 16.0,
            vram_free_gb: 14.0,
            status: NodeStatus::Online,
            auth_token: None,
            loaded_models: Vec::new(),
        };
        let _advertiser = MdnsAdvertiser::advertise(&advertised)
            .await
            .expect("should advertise worker over mDNS");

        // Give the registration time to propagate before browsing.
        tokio::time::sleep(Duration::from_millis(500)).await;

        let workers = discovery.discover_mdns_workers().await;
        assert!(
            !workers.is_empty(),
            "expected to discover at least one advertised worker"
        );
        let found = workers
            .iter()
            .find(|w| w.id == advertised.id && w.port == advertised.port);
        assert!(found.is_some(), "expected to find the advertised worker");
    }

    #[tokio::test]
    async fn registry_replaces_duplicate_nodes() {
        let registry = ClusterRegistry::new();
        let node = ClusterNode {
            id: "node-a".to_string(),
            host: "10.0.0.1".to_string(),
            port: 50052,
            os: "windows".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_total_gb: 24.0,
            vram_free_gb: 20.0,
            status: NodeStatus::Online,
            auth_token: None,
            loaded_models: Vec::new(),
        };
        registry.add_node(node.clone()).await;
        registry.add_node(node).await;
        let nodes = registry.list_nodes().await;
        assert_eq!(nodes.len(), 1);
    }

    #[tokio::test]
    async fn cluster_registry_marks_dead_node_unhealthy() {
        let registry = ClusterRegistry::new();
        registry
            .add_node(ClusterNode {
                id: "dead-worker".to_string(),
                host: "127.0.0.1".to_string(),
                // Port 1 is reserved/invalid and should refuse connections.
                port: 1,
                os: "linux".to_string(),
                gpu_backend: GpuBackend::Nvidia,
                vram_total_gb: 24.0,
                vram_free_gb: 20.0,
                status: NodeStatus::Online,
                auth_token: None,
                loaded_models: Vec::new(),
            })
            .await;

        registry.run_health_checks(500).await;

        let nodes = registry.list_nodes().await;
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0].status, NodeStatus::Offline);
    }

    #[tokio::test]
    async fn router_prefers_node_with_model_loaded() {
        let registry = ClusterRegistry::new();
        let router = ClusterRouter::new(registry.clone());

        let model = "Llama-3.3-70B-Instruct-Q4_K_M.gguf".to_string();

        // Node without the model loaded but more free VRAM.
        registry
            .add_node(ClusterNode {
                id: "node-fast".to_string(),
                host: "192.168.1.10".to_string(),
                port: 50052,
                os: "linux".to_string(),
                gpu_backend: GpuBackend::Nvidia,
                vram_total_gb: 48.0,
                vram_free_gb: 40.0,
                status: NodeStatus::Online,
                auth_token: None,
                loaded_models: Vec::new(),
            })
            .await;

        // Node with the model already loaded but less free VRAM.
        registry
            .add_node(ClusterNode {
                id: "node-warm".to_string(),
                host: "192.168.1.11".to_string(),
                port: 50052,
                os: "linux".to_string(),
                gpu_backend: GpuBackend::Nvidia,
                vram_total_gb: 24.0,
                vram_free_gb: 8.0,
                status: NodeStatus::Online,
                auth_token: None,
                loaded_models: vec![model.clone()],
            })
            .await;

        let selected = router.select_node_for_model(&model).await;
        assert!(selected.is_some());
        assert_eq!(selected.unwrap().id, "node-warm");
    }

    #[test]
    fn worker_downloads_model_before_serving() {
        let node = ClusterNode {
            id: "worker-1".to_string(),
            host: "192.168.1.20".to_string(),
            port: 50052,
            os: "linux".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_total_gb: 24.0,
            vram_free_gb: 20.0,
            status: NodeStatus::Online,
            auth_token: None,
            loaded_models: Vec::new(),
        };

        let source = "http://head-node:12434/models/Llama-3.3-70B-Q4_K_M.gguf";
        let plan = ModelSync::sync_plan(&node, "Llama-3.3-70B-Q4_K_M.gguf", source);
        assert!(plan.is_some(), "model should need downloading before serving");
        let cmd = plan.unwrap();
        assert!(cmd.contains(source));
        assert!(cmd.contains("192.168.1.20:50052"));

        // If the model is already loaded, no download is needed.
        let warm_node = ClusterNode {
            loaded_models: vec!["Llama-3.3-70B-Q4_K_M.gguf".to_string()],
            ..node
        };
        let plan2 = ModelSync::sync_plan(&warm_node, "Llama-3.3-70B-Q4_K_M.gguf", source);
        assert!(plan2.is_none(), "already-loaded model should not be re-downloaded");
    }

    #[test]
    fn rpc_server_rejects_unauthenticated_client() {
        let node = ClusterNode {
            id: "secure-worker".to_string(),
            host: "192.168.1.50".to_string(),
            port: 50052,
            os: "linux".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_total_gb: 24.0,
            vram_free_gb: 20.0,
            status: NodeStatus::Online,
            auth_token: Some("a1b2c3d4e5f6".to_string()),
            loaded_models: Vec::new(),
        };

        // Valid token is accepted.
        assert!(node.authenticate("a1b2c3d4e5f6"));

        // Wrong or empty tokens are rejected.
        assert!(!node.authenticate("wrong-token"));
        assert!(!node.authenticate(""));

        // Auth token is included in the connection string.
        assert_eq!(
            node.rpc_addr_with_auth(),
            "a1b2c3d4e5f6@192.168.1.50:50052"
        );
    }

    #[test]
    fn registry_assigns_auth_tokens_to_nodes() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let registry = ClusterRegistry::new();
            registry
                .add_node(ClusterNode {
                    id: "node-1".to_string(),
                    host: "192.168.1.10".to_string(),
                    port: 50052,
                    os: "linux".to_string(),
                    gpu_backend: GpuBackend::Nvidia,
                    vram_total_gb: 24.0,
                    vram_free_gb: 20.0,
                    status: NodeStatus::Online,
                    auth_token: None,
                    loaded_models: Vec::new(),
                })
                .await;

            registry.ensure_auth_tokens().await;

            let nodes = registry.list_nodes().await;
            assert!(nodes[0].auth_token.is_some());
            assert_eq!(nodes[0].auth_token.as_ref().unwrap().len(), 64);
        });
    }

    /// End-to-end cluster flow: register a head node + remote worker, route a
    /// model load to the worker, and plan model sync. mDNS discovery is tested
    /// separately; this test only uses the registry directly.
    #[tokio::test]
    async fn cluster_e2e_routes_model_load_to_worker_and_plans_sync() {
        let registry = ClusterRegistry::new();
        let router = ClusterRouter::new(registry.clone());

        // Head node: local GPU, already has the model loaded.
        registry
            .add_node(ClusterNode {
                id: "head-node".to_string(),
                host: "127.0.0.1".to_string(),
                port: 50052,
                os: "linux".to_string(),
                gpu_backend: GpuBackend::Nvidia,
                vram_total_gb: 24.0,
                vram_free_gb: 4.0,
                status: NodeStatus::Online,
                auth_token: Some("head-secret".to_string()),
                loaded_models: vec!["Llama-3.3-70B-Q4_K_M.gguf".to_string()],
            })
            .await;

        // Remote worker: more free VRAM but the model is not loaded yet.
        registry
            .add_node(ClusterNode {
                id: "remote-worker".to_string(),
                host: "192.168.1.50".to_string(),
                port: 50052,
                os: "linux".to_string(),
                gpu_backend: GpuBackend::Nvidia,
                vram_total_gb: 48.0,
                vram_free_gb: 40.0,
                status: NodeStatus::Online,
                auth_token: Some("worker-secret".to_string()),
                loaded_models: Vec::new(),
            })
            .await;

        // Model-aware routing prefers the head node because the model is warm.
        let model = "Llama-3.3-70B-Q4_K_M.gguf";
        let selected = router.select_node_for_model(model).await;
        assert!(selected.is_some());
        assert_eq!(selected.unwrap().id, "head-node");

        // If the head node were offline, the worker would be chosen.
        registry.set_status("head-node", NodeStatus::Offline).await;
        let fallback = router.select_node_for_model(model).await;
        assert!(fallback.is_some());
        assert_eq!(fallback.unwrap().id, "remote-worker");

        // Model sync generates a download plan for the worker that does not
        // have the model loaded.
        let worker = registry
            .list_nodes()
            .await
            .into_iter()
            .find(|n| n.id == "remote-worker")
            .unwrap();
        let source = "http://head-node:12434/models/Llama-3.3-70B-Q4_K_M.gguf";
        let plan = ModelSync::sync_plan(&worker, model, source);
        assert!(plan.is_some());
        assert!(plan.unwrap().contains(source));
    }

    /// Ensure that generated auth tokens are persisted to secure storage and
    /// can be retrieved even if the in-memory token is cleared.
    #[tokio::test]
    async fn auth_tokens_are_persisted_to_secure_storage() {
        use crate::secure_key_storage::delete_key;

        let node_id = "persisted-worker";
        let _ = delete_key(&format!("rpc-worker-{}", node_id));

        let registry = ClusterRegistry::new();
        registry
            .add_node(ClusterNode {
                id: node_id.to_string(),
                host: "127.0.0.1".to_string(),
                port: 50052,
                os: "linux".to_string(),
                gpu_backend: GpuBackend::Nvidia,
                vram_total_gb: 24.0,
                vram_free_gb: 20.0,
                status: NodeStatus::Online,
                auth_token: None,
                loaded_models: Vec::new(),
            })
            .await;

        registry.ensure_auth_tokens().await;

        // Load the token directly from secure storage.
        let stored = crate::secure_key_storage::load_rpc_token(node_id)
            .expect("secure storage read should succeed");
        assert!(stored.is_some(), "token should have been persisted");
        let stored_token = stored.unwrap();
        assert_eq!(stored_token.len(), 64, "token should be 256-bit hex");

        // ClusterRegistry::auth_token should also return the persisted value.
        let loaded = registry.auth_token(node_id).await;
        assert_eq!(loaded, Some(stored_token));

        delete_key(&format!("rpc-worker-{}", node_id)).unwrap();
    }
}
