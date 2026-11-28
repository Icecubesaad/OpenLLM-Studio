use crate::cluster::{ClusterDiscovery, ClusterNode, ClusterRegistry, NodeStatus};
use crate::cluster_tls::{delete_cluster_tls_credentials, ensure_cluster_ca, ensure_worker_cert, tls_enabled_for_cluster};
use crate::license_manager::{Feature, LicenseManager};
use crate::local_runtime::RuntimeManager;
use crate::models::GpuBackend;
use crate::secure_key_storage::{delete_key, load_cluster_ca_cert, persist_rpc_token};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::sync::RwLock;

/// Serializable worker DTO exposed to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterWorkerDto {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub os: String,
    pub gpu_backend: GpuBackend,
    pub vram_total_gb: f64,
    pub vram_free_gb: f64,
    pub status: NodeStatus,
    pub loaded_models: Vec<String>,
}

impl From<ClusterNode> for ClusterWorkerDto {
    fn from(node: ClusterNode) -> Self {
        Self {
            id: node.id,
            host: node.host,
            port: node.port,
            os: node.os,
            gpu_backend: node.gpu_backend,
            vram_total_gb: node.vram_total_gb,
            vram_free_gb: node.vram_free_gb,
            status: node.status,
            loaded_models: node.loaded_models,
        }
    }
}

/// Request to manually add a worker by IP/host and port.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddWorkerRequest {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub os: String,
    pub gpu_backend: GpuBackend,
    pub vram_total_gb: f64,
    pub vram_free_gb: f64,
    #[serde(default)]
    pub loaded_models: Vec<String>,
}

/// Response returned after successfully adding a worker.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerAddResponse {
    pub worker: ClusterWorkerDto,
    pub auth_token: String,
}

/// Cluster status summary returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterStatusDto {
    pub enabled: bool,
    pub worker_count: usize,
}

/// Single cluster metrics sample returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterMetricsDto {
    pub timestamp: String,
    pub tokens_per_second: f64,
    pub vram_total_gb: f64,
    pub vram_free_gb: f64,
    pub queue_depth: u32,
    pub prefix_cache_hit_rate: f64,
}

/// Serializable TLS state returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterTlsStateDto {
    pub enabled: bool,
    pub cert_fingerprint: String,
    pub cert_expires_at: Option<String>,
    pub rotation_in_progress: bool,
}

/// Serializable cluster audit event returned to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterAuditEventDto {
    pub id: i64,
    pub timestamp: String,
    pub level: String,
    pub message: String,
    pub actor: Option<String>,
}

/// In-memory cluster state shared between Tauri commands and the runtime.
#[derive(Debug, Clone)]
pub struct ClusterState {
    registry: ClusterRegistry,
    enabled: Arc<RwLock<bool>>,
}

impl ClusterState {
    pub fn new() -> Self {
        Self {
            registry: ClusterRegistry::new(),
            enabled: Arc::new(RwLock::new(false)),
        }
    }

    pub fn registry(&self) -> ClusterRegistry {
        self.registry.clone()
    }

    pub async fn is_enabled(&self) -> bool {
        *self.enabled.read().await
    }

    pub async fn set_enabled(&self, enabled: bool) {
        *self.enabled.write().await = enabled;
    }
}

impl Default for ClusterState {
    fn default() -> Self {
        Self::new()
    }
}

/// Ensure the current license tier includes cluster mode.
fn require_team_or_enterprise(license_manager: &LicenseManager) -> Result<(), String> {
    license_manager.require_feature(Feature::ClusterMode)
}

fn validate_add_worker_request(req: &AddWorkerRequest) -> Result<(), String> {
    if req.id.trim().is_empty() {
        return Err("Worker id is required".to_string());
    }
    if req.host.trim().is_empty() {
        return Err("Worker host is required".to_string());
    }
    if req.port == 0 {
        return Err("Worker port must be greater than 0".to_string());
    }
    if req.os.trim().is_empty() {
        return Err("Worker OS is required".to_string());
    }
    Ok(())
}

/// List all registered cluster workers.
#[tauri::command]
pub async fn list_workers(
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<Vec<ClusterWorkerDto>, String> {
    require_team_or_enterprise(&license_manager)?;
    let nodes = state.registry().list_nodes().await;
    Ok(nodes.into_iter().map(ClusterWorkerDto::from).collect())
}

/// Manually add a worker by IP/host and port, generating and persisting an auth token.
#[tauri::command]
pub async fn add_worker_by_ip(
    request: AddWorkerRequest,
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
    runtime_manager: tauri::State<'_, RuntimeManager>,
) -> Result<WorkerAddResponse, String> {
    require_team_or_enterprise(&license_manager)?;
    validate_add_worker_request(&request)?;

    let token = crate::cluster::generate_rpc_auth_token();
    persist_rpc_token(&request.id, &token).map_err(|e| e.to_string())?;

    let node = ClusterNode {
        id: request.id.clone(),
        host: request.host,
        port: request.port,
        os: request.os,
        gpu_backend: request.gpu_backend,
        vram_total_gb: request.vram_total_gb,
        vram_free_gb: request.vram_free_gb,
        status: NodeStatus::Online,
        auth_token: Some(token.clone()),
        loaded_models: request.loaded_models,
    };

    let registry = state.registry();
    registry.add_node(node.clone()).await;

    // Attach the registry to the runtime manager so it can route to workers.
    let current = runtime_manager.set_cluster_registry(Some(registry.clone())).await;
    // Avoid the unused_must_use warning while keeping the fire-and-forget semantics.
    let _ = current;

    Ok(WorkerAddResponse {
        worker: ClusterWorkerDto::from(node),
        auth_token: token,
    })
}

/// Discover local cluster workers via mDNS without mutating the registry.
#[tauri::command]
pub async fn discover_workers(
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<Vec<ClusterWorkerDto>, String> {
    require_team_or_enterprise(&license_manager)?;
    let registry = state.registry();
    let discovery = ClusterDiscovery::new(registry);
    let nodes = discovery.discover_mdns_workers().await;
    Ok(nodes.into_iter().map(ClusterWorkerDto::from).collect())
}

/// Remove a worker from the cluster registry by id.
#[tauri::command]
pub async fn remove_worker(
    id: String,
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
    runtime_manager: tauri::State<'_, RuntimeManager>,
) -> Result<(), String> {
    require_team_or_enterprise(&license_manager)?;
    state.registry().remove_node(&id).await;

    // If the registry is now empty, detach it from the runtime manager.
    let registry = state.registry();
    let nodes = registry.list_nodes().await;
    if nodes.is_empty() {
        runtime_manager.set_cluster_registry(None).await;
    }

    Ok(())
}

/// Regenerate the RPC auth token for a worker and persist it.
#[tauri::command]
pub async fn regenerate_worker_token(
    id: String,
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<String, String> {
    require_team_or_enterprise(&license_manager)?;
    let token = crate::cluster::generate_rpc_auth_token();
    persist_rpc_token(&id, &token).map_err(|e| e.to_string())?;

    let registry = state.registry();
    let mut nodes = registry
        .list_nodes()
        .await
        .into_iter()
        .map(|mut n| {
            if n.id == id {
                n.auth_token = Some(token.clone());
            }
            n
        })
        .collect::<Vec<_>>();

    // Re-insert the updated nodes by clearing and re-adding. ClusterRegistry
    // replaces duplicates, so this is safe and preserves existing nodes.
    for node in nodes.drain(..) {
        registry.add_node(node).await;
    }

    Ok(token)
}

/// Return a summary of cluster mode status and registered worker count.
/// Requires a Team or Enterprise license.
#[tauri::command]
pub async fn get_cluster_status(
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<ClusterStatusDto, String> {
    require_team_or_enterprise(&license_manager)?;
    let worker_count = state.registry().list_nodes().await.len();
    Ok(ClusterStatusDto {
        enabled: state.is_enabled().await,
        worker_count,
    })
}

/// Enable or disable cluster mode. Requires a Team or Enterprise license.
#[tauri::command]
pub async fn set_cluster_mode_enabled(
    enabled: bool,
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<(), String> {
    require_team_or_enterprise(&license_manager)?;
    state.set_enabled(enabled).await;
    Ok(())
}

/// Return cluster metrics samples. Currently returns an empty vector until the
/// telemetry pipeline is wired to real worker metrics.
#[tauri::command]
pub async fn get_cluster_metrics(
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<Vec<ClusterMetricsDto>, String> {
    require_team_or_enterprise(&license_manager)?;
    Ok(vec![])
}

fn compute_cert_fingerprint(cert_pem: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(cert_pem.as_bytes());
    hex::encode(hasher.finalize())
}

fn build_tls_state(rotation_in_progress: bool) -> Result<ClusterTlsStateDto, String> {
    let enabled = tls_enabled_for_cluster();
    let cert_fingerprint = if enabled {
        load_cluster_ca_cert()
            .map_err(|e| e.to_string())?
            .map(|cert| compute_cert_fingerprint(&cert))
            .unwrap_or_default()
    } else {
        String::new()
    };
    Ok(ClusterTlsStateDto {
        enabled,
        cert_fingerprint,
        cert_expires_at: None,
        rotation_in_progress,
    })
}

/// Return the current cluster TLS state.
#[tauri::command]
pub async fn get_cluster_tls_state(
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<ClusterTlsStateDto, String> {
    require_team_or_enterprise(&license_manager)?;
    build_tls_state(false)
}

/// Rotate the cluster CA and reissue worker certificates. Requires a Team or
/// Enterprise license.
#[tauri::command]
pub async fn rotate_cluster_tls(
    state: tauri::State<'_, ClusterState>,
    license_manager: tauri::State<'_, LicenseManager>,
) -> Result<ClusterTlsStateDto, String> {
    require_team_or_enterprise(&license_manager)?;
    let nodes = state.registry().list_nodes().await;

    // Delete existing CA and worker credentials.
    for node in &nodes {
        let _ = delete_cluster_tls_credentials(&node.id);
    }
    let _ = delete_key("cluster-ca-cert");
    let _ = delete_key("cluster-ca-key");

    // Regenerate CA and reissue worker certificates.
    let _ = ensure_cluster_ca().map_err(|e| e.to_string())?;
    for node in &nodes {
        let _ = ensure_worker_cert(&node.id).map_err(|e| e.to_string())?;
    }

    build_tls_state(false)
}

/// Query the audit log for cluster-related events.
#[tauri::command]
pub async fn get_cluster_audit_log(
    db_path: tauri::State<'_, std::path::PathBuf>,
    license_manager: tauri::State<'_, LicenseManager>,
    limit: Option<u32>,
) -> Result<Vec<ClusterAuditEventDto>, String> {
    require_team_or_enterprise(&license_manager)?;
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    let events = crate::audit_logger::query_audit_events(
        &conn,
        Some(crate::audit_logger::AuditFilter {
            limit: Some(limit.unwrap_or(50)),
            ..Default::default()
        }),
    )
    .map_err(|e| format!("Audit query failed: {e}"))?;

    Ok(events
        .into_iter()
        .filter(|e| e.event_type.starts_with("cluster_"))
        .map(|e| ClusterAuditEventDto {
            id: e.id,
            timestamp: e.timestamp,
            level: e.severity.as_str().to_string(),
            message: e.details,
            actor: e.user_id,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::license_manager::{Feature, LicenseTier};

    #[test]
    fn cluster_mode_feature_available_to_team_and_enterprise() {
        assert!(LicenseTier::Team.features().contains(&Feature::ClusterMode));
        assert!(LicenseTier::Enterprise.features().contains(&Feature::ClusterMode));
        assert!(!LicenseTier::Free.features().contains(&Feature::ClusterMode));
        assert!(!LicenseTier::Pro.features().contains(&Feature::ClusterMode));
    }

    #[test]
    fn worker_dto_roundtrip_serializes_camel_case() {
        let dto = ClusterWorkerDto {
            id: "worker-1".to_string(),
            host: "192.168.1.10".to_string(),
            port: 50052,
            os: "linux".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_total_gb: 24.0,
            vram_free_gb: 20.0,
            status: NodeStatus::Online,
            loaded_models: vec!["model.gguf".to_string()],
        };

        let json = serde_json::to_string(&dto).expect("should serialize");
        assert!(json.contains("\"gpuBackend\""), "expected camelCase gpuBackend, got: {json}");
        assert!(json.contains("\"vramTotalGb\""), "expected camelCase vramTotalGb, got: {json}");
        assert!(json.contains("\"vramFreeGb\""), "expected camelCase vramFreeGb, got: {json}");
        assert!(json.contains("\"loadedModels\""), "expected camelCase loadedModels, got: {json}");

        let parsed: ClusterWorkerDto = serde_json::from_str(&json).expect("should deserialize");
        assert_eq!(parsed.id, dto.id);
        assert_eq!(parsed.gpu_backend, dto.gpu_backend);
        assert_eq!(parsed.loaded_models, dto.loaded_models);
    }

    #[test]
    fn generate_token_is_64_hex_chars() {
        let token = crate::cluster::generate_rpc_auth_token();
        assert_eq!(token.len(), 64);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
    }
}
