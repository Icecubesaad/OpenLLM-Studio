use crate::audit_logger::{log_audit_event_at_path, AuditSeverity};
use crate::cluster::ClusterRegistry;
use crate::error::AppError;
use crate::model_store;
use crate::models::{
    ChatMessage, ChatOptions, GpuBackend, GpuDevice, InferenceMetrics, LoadedModel, Model, OllamaVersion, RuntimeSpawnParams,
};
use crate::prefix_cache::PrefixCache;
use crate::team_client::TeamClient;
use crate::team_host::{SharedInferenceEndpoint, TeamEnforcementConfig};
use futures_util::StreamExt;
use regex::Regex;
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Command as StdCommand;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::io::AsyncBufReadExt;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

/// How many recent llama-server stderr lines to keep for startup diagnostics.
const STDERR_TAIL_CAP: usize = 40;

const DEFAULT_RUNTIME_PORT: u16 = 12434;
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct CancellationEntry {
    token: CancellationToken,
    model_name: String,
}

struct GenerationCancellation {
    request_id: String,
    entry: Arc<CancellationEntry>,
    registry: Arc<StdMutex<HashMap<String, Arc<CancellationEntry>>>>,
}

impl GenerationCancellation {
    fn token(&self) -> &CancellationToken {
        &self.entry.token
    }
}

impl Drop for GenerationCancellation {
    fn drop(&mut self) {
        let mut registry = self.registry.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if registry
            .get(&self.request_id)
            .is_some_and(|entry| Arc::ptr_eq(entry, &self.entry))
        {
            registry.remove(&self.request_id);
        }
    }
}

/// Result of a `llama-bench` run (plan Â§9). `prompt_tok_s` / `model_tok_s`
/// are parsed throughput figures; `raw` carries the full tool output.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct BenchResult {
    pub model: String,
    pub pp: u32,
    pub tg: u32,
    pub prompt_tok_s: Option<f64>,
    pub model_tok_s: Option<f64>,
    pub raw: String,
}

/// Best-effort parse of `prompt tok/s` and `model tok/s` from llama-bench
/// output. Lines look like: `... | pp 512 | tg 128 | ..., 123.4 t/s, 56.7 t/s`.
fn parse_bench_toks(output: &str) -> (Option<f64>, Option<f64>) {
    let mut prompt_tok_s: Option<f64> = None;
    let mut model_tok_s: Option<f64> = None;
    let re = Regex::new(r"([\d.]+)\s*t/s").unwrap();
    // The final summary line usually contains two rates (pp then tg).
    let last = output.lines().filter(|l| l.contains("t/s")).last().unwrap_or("");
    let mut rates = re
        .find_iter(last)
        .filter_map(|m| m.as_str().trim_end_matches(" t/s").parse::<f64>().ok());
    prompt_tok_s = rates.next();
    model_tok_s = rates.next();
    (prompt_tok_s, model_tok_s)
}

struct SpawnOptions {
    num_ctx: i32,
    num_gpu: i32,
    num_batch: i32,
    num_thread: i32,
}

struct ActiveRuntime {
    model_name: String,
    model_size: i64,
    port: u16,
    process: Child,
    spawn_opts: SpawnOptions,
    last_used: std::time::Instant,
}

pub struct RuntimeManager {
    model_root: PathBuf,
    runtime_root: PathBuf,
    db_path: PathBuf,
    client: reqwest::Client,
    state: Arc<Mutex<Option<ActiveRuntime>>>,
    active_chat_cancel: Arc<StdMutex<HashMap<String, Arc<CancellationEntry>>>>,
    /// Serializes ensure_model_loaded calls to prevent two concurrent
    /// callers from both kill+respawn-ing the runtime simultaneously.
    runtime_lock: Arc<Mutex<()>>,
    /// Latest inference metrics parsed from llama-server stderr.
    /// Updated after each generation completes.
    last_metrics: Arc<Mutex<Option<InferenceMetrics>>>,
    /// Canonical spawn params derived from hardware detection.
    /// Set once at startup. Both chat and coding agent use these
    /// so the runtime is never restarted when switching modes.
    cached_spawn_params: Mutex<Option<RuntimeSpawnParams>>,
    /// Remote team host URL (e.g. http://192.168.1.50:9876).
    /// When set, inference is routed to the team host instead of
    /// spawning a local llama-server.
    remote_host: Arc<Mutex<Option<String>>>,
    /// Auth token for the remote team host.
    remote_token: Arc<Mutex<Option<String>>>,
    /// Currently selected shared inference endpoint (vLLM/SGLang/llama.cpp RPC).
    /// When set alongside remote_host, it carries the model name and API key to use.
    inference_endpoint: Arc<Mutex<Option<SharedInferenceEndpoint>>>,
    /// Optional team client for enforcement config and shared model host routing.
    team_client: Option<std::sync::Arc<TeamClient>>,
    /// Optional cluster registry containing local and remote RPC workers.
    cluster_registry: Arc<Mutex<Option<ClusterRegistry>>>,
    /// Shared prefix cache for KV state reuse across agent/coding loops.
    prefix_cache: Arc<Mutex<PrefixCache>>,
}

/// Speculative decoding configuration for the new --spec-type API (llama.cpp b10098+).
///
/// Three tiers:
/// 1. EAGLE-3: best acceptance rate, requires a trained draft model on disk.
/// 2. MTP (Multi-Token Prediction): uses the model's built-in MTP heads, no
///    separate draft model needed, but costs VRAM. Mitigated with q4_0 draft KV.
/// 3. ngram-mod: zero VRAM, zero draft model, ~16MB shared hash pool.
///    Always used as the baseline (works on every model).
struct SpecEntry {
    /// Substring match against the main model filename (lowercase).
    matches: &'static str,
    /// EAGLE-3 draft GGUF filename (looked up next to model or under model_root).
    eagle3_draft: Option<&'static str>,
    /// Whether the model has built-in MTP heads.
    has_mtp: bool,
}

const SPEC_ALLOWLIST: &[SpecEntry] = &[
    // Qwen3-Coder family (2026 agentic workhorses)
    SpecEntry { matches: "qwen3-coder-30b", eagle3_draft: Some("qwen3-a3b-eagle3.gguf"), has_mtp: true },
    SpecEntry { matches: "qwen3-coder-next", eagle3_draft: None, has_mtp: true },
    SpecEntry { matches: "qwen3-coder-480b", eagle3_draft: None, has_mtp: true },
    // Qwen3 general family
    SpecEntry { matches: "qwen3-32b", eagle3_draft: Some("qwen3-32b-eagle3.gguf"), has_mtp: true },
    SpecEntry { matches: "qwen3-14b", eagle3_draft: Some("qwen3-14b-eagle3.gguf"), has_mtp: true },
    SpecEntry { matches: "qwen3-8b", eagle3_draft: Some("qwen3-8b-eagle3.gguf"), has_mtp: true },
    SpecEntry { matches: "qwen3-4b", eagle3_draft: Some("qwen3-4b-eagle3.gguf"), has_mtp: true },
    // Qwen2.5-Coder (legacy, draft model pairing)
    SpecEntry { matches: "qwen2.5-7b", eagle3_draft: None, has_mtp: false },
    SpecEntry { matches: "qwen2.5-14b", eagle3_draft: None, has_mtp: false },
    SpecEntry { matches: "qwen2.5-32b", eagle3_draft: None, has_mtp: false },
    // LLaMA family
    SpecEntry { matches: "llama-3.1-8b", eagle3_draft: Some("eagle3-llama3.1-instruct-8b.gguf"), has_mtp: false },
    SpecEntry { matches: "llama-3.2-3b", eagle3_draft: None, has_mtp: false },
];

/// Resolve speculative decoding config for a model.
/// Returns (eagle3_draft_path, has_mtp) if the model hits the allowlist.
fn resolve_spec_config(
    model_path: &Path,
    model_root: &Path,
) -> (Option<PathBuf>, bool) {
    let file_name = match model_path.file_name() {
        Some(n) => n.to_string_lossy().to_lowercase(),
        None => return (None, false),
    };
    for entry in SPEC_ALLOWLIST {
        if file_name.contains(entry.matches) {
            // Look for EAGLE-3 draft next to the model, then under model_root.
            let eagle3_path = entry.eagle3_draft.and_then(|draft_name| {
                for base in [model_path.parent(), Some(model_root)] {
                    if let Some(base) = base {
                        let candidate = base.join(draft_name);
                        if candidate.exists() {
                            return Some(candidate);
                        }
                    }
                }
                None
            });
            return (eagle3_path, entry.has_mtp);
        }
    }
    (None, false)
}

/// Gate every cloud-provider / remote-host request against the enforced egress
/// policy before opening a socket. Local llama-server traffic is intentionally
/// not gated here: it never leaves the device.
fn egress_gate(target: &str) -> Result<(), AppError> {
    crate::egress::ensure_egress_allowed(target)
}

/// L2.3: parse the `llama-server --version` output into a short version string.
/// Sample: "version: 1.2.3 (or equivalently commit 4f5e6d7)" or "build: b4567".
fn parse_runtime_version(stdout: &str) -> Option<String> {
    for line in stdout.lines() {
        let line = line.trim();
        if let Some(v) = line.strip_prefix("version:") {
            let v = v.trim();
            if !v.is_empty() {
                // Keep up to the first space (drop trailing commit note).
                return Some(v.split_whitespace().next().unwrap_or(v).to_string());
            }
        }
    }
    // Fallback: accept semantic versions and llama.cpp build identifiers such
    // as `b4567` when the runtime does not print a `version:` prefix.
    stdout
        .split(|c: char| c.is_whitespace() || c == '(')
        .find_map(|tok| {
            let t = tok.trim();
            let semantic = t.len() >= 3
                && t.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
                && t.contains('.');
            let build = t.len() >= 2
                && t.starts_with('b')
                && t[1..].chars().all(|c| c.is_ascii_digit());
            if semantic || build {
                Some(t.to_string())
            } else {
                None
            }
        })
}

impl RuntimeManager {
    pub fn new(
        model_root: PathBuf,
        runtime_root: PathBuf,
        db_path: PathBuf,
        team_client: Option<std::sync::Arc<TeamClient>>,
    ) -> Self {
        Self {
            model_root,
            runtime_root: runtime_root.clone(),
            db_path,
            // Every production client in this module must use the egress-checked
            // redirect policy: the remote-host health checks below gate the
            // initial URL, and the policy re-gates *each* redirect hop so a 302
            // to a denied host can never open a socket. Never fall back to a
            // bare `Client::new()` (its default redirect policy is ungated).
            client: reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(10))
                .redirect(crate::egress::egress_checked_redirect_policy())
                .build()
                .unwrap_or_else(|error| {
                    tracing::warn!("[local_runtime] timed client build failed ({error}); using egress-gated client");
                    crate::egress::gated_client().expect("egress-gated reqwest client must build")
                }),
            state: Arc::new(Mutex::new(None)),
            active_chat_cancel: Arc::new(StdMutex::new(HashMap::new())),
            runtime_lock: Arc::new(Mutex::new(())),
            last_metrics: Arc::new(Mutex::new(None)),
            cached_spawn_params: Mutex::new(None),
            remote_host: Arc::new(Mutex::new(None)),
            remote_token: Arc::new(Mutex::new(None)),
            inference_endpoint: Arc::new(Mutex::new(None)),
            team_client,
            cluster_registry: Arc::new(Mutex::new(None)),
            prefix_cache: Arc::new(Mutex::new(PrefixCache::new(
                runtime_root.join(".cache"),
            ))),
        }
    }

    /// Attach a cluster registry so the runtime can discover and use RPC workers.
    pub async fn set_cluster_registry(&self, registry: Option<ClusterRegistry>) {
        *self.cluster_registry.lock().await = registry;
    }

    /// Return the current shared prefix-cache hit/miss metrics.
    pub async fn prefix_cache_metrics(&self) -> crate::prefix_cache::PrefixCacheMetrics {
        self.prefix_cache.lock().await.metrics()
    }

    /// Gracefully shut down the active local llama-server process, if any.
    pub async fn shutdown(&self) -> Result<(), AppError> {
        let mut state = self.state.lock().await;
        if let Some(active) = state.take() {
            let mut process = active.process;
            let _ = process.start_kill();
            let _ = process.wait().await;
        }
        Ok(())
    }

    /// Apply a team enforcement config to routing decisions.
    pub async fn apply_team_enforcement(&self, config: TeamEnforcementConfig) -> Result<(), crate::error::AppError> {
        let mut host = self.remote_host.lock().await;
        let mut token = self.remote_token.lock().await;
        let mut endpoint = self.inference_endpoint.lock().await;
        if config.force_local_only {
            *host = None;
            *token = None;
            *endpoint = None;
        } else if config.enforce_shared_model_host {
            if let Some(ep) = config.endpoint {
                *host = Some(ep.base_url.clone());
                *token = ep.api_key.clone();
                *endpoint = Some(ep);
            } else if let Some(url) = config.shared_model_host_url {
                // Legacy/backward-compatible path: URL only, no endpoint metadata.
                *host = Some(url);
                *token = None;
                *endpoint = None;
            } else {
                return Err(crate::error::AppError::RuntimeError(
                    "Team policy enforces a shared model host but no host URL or endpoint was provided".to_string(),
                ));
            }
        } else {
            // No enforcement; keep existing manual remote_host settings.
            *endpoint = None;
        }
        Ok(())
    }

    /// Set the selected shared inference endpoint directly.
    pub async fn set_inference_endpoint(&self, endpoint: Option<SharedInferenceEndpoint>) {
        *self.inference_endpoint.lock().await = endpoint;
    }

    /// Read the currently selected shared inference endpoint, if any.
    pub async fn inference_endpoint(&self) -> Option<SharedInferenceEndpoint> {
        self.inference_endpoint.lock().await.clone()
    }

    /// Read the current team enforcement config and apply it.
    pub async fn apply_team_enforcement_from_client(&self) -> Result<(), crate::error::AppError> {
        if let Some(client) = self.team_client.as_ref() {
            if let Some(config) = client.enforcement_config() {
                return self.apply_team_enforcement(config).await;
            }
        }
        Ok(())
    }

    /// Set the remote team host for shared inference.
    /// When set, stream_chat_completion routes to the host instead of local.
    pub async fn set_remote_host(&self, host: Option<String>, token: Option<String>) {
        let mut h = self.remote_host.lock().await;
        let mut t = self.remote_token.lock().await;
        let mut ep = self.inference_endpoint.lock().await;
        *h = host;
        *t = token;
        *ep = None;
    }

    /// Check if a remote team host is configured.
    pub async fn has_remote_host(&self) -> bool {
        self.remote_host.lock().await.is_some()
    }

    /// Check whether the currently configured remote host or shared inference
    /// endpoint is reachable. Uses the endpoint's custom health URL if set,
    /// otherwise falls back to `<base_url>/models`.
    pub async fn is_remote_host_healthy(&self) -> bool {
        let (url, api_key) = {
            let endpoint = self.inference_endpoint.lock().await;
            if let Some(ep) = endpoint.as_ref() {
                (ep.health_check_url(), ep.api_key.clone())
            } else {
                let host = self.remote_host.lock().await;
                match host.as_ref() {
                    Some(h) => (format!("{}/models", h.trim_end_matches('/')), None),
                    None => return false,
                }
            }
        };

        if egress_gate(&url).is_err() {
            return false;
        }
        // `self.client` carries egress_checked_redirect_policy(), so every
        // redirect hop is re-gated by ensure_egress_allowed before it is
        // followed. The initial URL gate above covers the first hop.
        let timeout = std::time::Duration::from_secs(5);
        let mut request = self.client.get(&url);
        if let Some(key) = api_key {
            request = request.header("Authorization", format!("Bearer {key}"));
        }

        match tokio::time::timeout(timeout, request.send()).await {
            Ok(Ok(response)) => response.status().is_success(),
            _ => false,
        }
    }

    /// Same as is_remote_host_healthy but returns an error describing why the
    /// endpoint is unhealthy.
    pub async fn check_remote_host_health(&self) -> Result<(), crate::error::AppError> {
        let (url, api_key) = {
            let endpoint = self.inference_endpoint.lock().await;
            if let Some(ep) = endpoint.as_ref() {
                (ep.health_check_url(), ep.api_key.clone())
            } else {
                let host = self.remote_host.lock().await;
                match host.as_ref() {
                    Some(h) => (format!("{}/models", h.trim_end_matches('/')), None),
                    None => return Err(crate::error::AppError::RuntimeError(
                        "No remote host or shared inference endpoint is configured".to_string(),
                    )),
                }
            }
        };

        egress_gate(&url)?;
        // `self.client` carries egress_checked_redirect_policy(), so each
        // redirect hop is re-gated by ensure_egress_allowed. A blocked hop
        // surfaces as a reqwest error whose source chain names the decision â€”
        // describe_reqwest_error keeps that detail in the user-facing message.
        let timeout = std::time::Duration::from_secs(5);
        let mut request = self.client.get(&url);
        if let Some(key) = api_key {
            request = request.header("Authorization", format!("Bearer {key}"));
        }

        let response = tokio::time::timeout(timeout, request.send())
            .await
            .map_err(|_| crate::error::AppError::RuntimeError(
                format!("Health check timed out after 5s: {url}")
            ))?
            .map_err(|e| crate::error::AppError::RuntimeError(
                format!("Health check request failed for {url}: {}", crate::egress::describe_reqwest_error(&e))
            ))?;

        if response.status().is_success() {
            Ok(())
        } else {
            Err(crate::error::AppError::RuntimeError(
                format!("Health check returned {} for {url}", response.status())
            ))
        }
    }

    fn begin_generation(
        &self,
        model_name: &str,
        request_id: Option<String>,
    ) -> Result<GenerationCancellation, AppError> {
        let request_id = request_id
            .filter(|id| !id.trim().is_empty())
            .unwrap_or_else(|| format!("runtime-{}", uuid::Uuid::new_v4()));
        let entry = Arc::new(CancellationEntry {
            token: CancellationToken::new(),
            model_name: model_name.to_string(),
        });
        let mut registry = self
            .active_chat_cancel
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if registry.contains_key(&request_id) {
            return Err(AppError::RuntimeError(format!(
                "A model generation is already active for request '{}'.",
                request_id
            )));
        }
        if registry
            .values()
            .any(|active| active.model_name != model_name)
        {
            return Err(AppError::RuntimeError(
                "A different model generation is active; wait for it to finish before switching models."
                    .to_string(),
            ));
        }
        registry.insert(request_id.clone(), entry.clone());
        Ok(GenerationCancellation {
            request_id,
            entry,
            registry: self.active_chat_cancel.clone(),
        })
    }

    /// Set the canonical spawn params derived from hardware detection.
    /// Called once at startup. These params are used by all inference
    /// callers so the llama-server is never restarted when switching
    /// between chat and coding agent.
    pub async fn set_spawn_params(&self, params: RuntimeSpawnParams) {
        *self.cached_spawn_params.lock().await = Some(params);
    }

    pub async fn health_check(&self) -> Result<OllamaVersion, AppError> {
        let state = self.state.lock().await;
        if let Some(active) = state.as_ref() {
            let url = format!("http://127.0.0.1:{}/v1/models", active.port);
            match tokio::time::timeout(
                std::time::Duration::from_secs(5),
                self.client.get(&url).send(),
            )
            .await
            {
                Ok(Ok(response)) if response.status().is_success() => {
                    return Ok(OllamaVersion {
                        version: format!("embedded-llama.cpp (model: {})", active.model_name),
                    });
                }
                Ok(Ok(response)) => {
                    return Err(AppError::RuntimeError(format!(
                        "Health check returned status {} on port {}",
                        response.status(), active.port
                    )));
                }
                Ok(Err(e)) => {
                    return Err(AppError::RuntimeError(format!(
                        "Health check request failed for port {}: {}",
                        active.port, e
                    )));
                }
                Err(_) => {
                    return Err(AppError::RuntimeError(format!(
                        "Health check timed out for port {}",
                        active.port
                    )));
                }
            }
        }
        Err(AppError::RuntimeError(
            "No embedded runtime is currently loaded".to_string(),
        ))
    }

    pub async fn list_models(&self) -> Result<Vec<Model>, AppError> {
        model_store::list_installed_models(&self.model_root)
    }

    pub async fn get_loaded_model(&self) -> Result<Option<LoadedModel>, AppError> {
        let state = self.state.lock().await;
        Ok(state.as_ref().map(|runtime| LoadedModel {
            name: runtime.model_name.clone(),
            size: runtime.model_size,
        }))
    }

    pub async fn delete_model(&self, model_name: String) -> Result<(), AppError> {
        self.unload_if_active(&model_name).await?;
        model_store::delete_model(&self.model_root, &model_name)
    }

    pub async fn ensure_model_loaded(
        &self,
        model_name: &str,
    ) -> Result<String, AppError> {
        // If a shared endpoint is configured and healthy, skip local loading.
        // The actual routing decision is made in stream_chat_completion; this
        // helper is only used when we need a local llama-server.
        let endpoint_healthy = self.is_remote_host_healthy().await;
        if let Some(client) = self.team_client.as_ref() {
            if let Some(config) = client.enforcement_config() {
                if config.enforce_shared_model_host && endpoint_healthy {
                    return Ok(model_name.to_string());
                }
            }
        }
        if let Some(ep) = self.inference_endpoint.lock().await.as_ref() {
            if endpoint_healthy {
                return Ok(ep.model.clone());
            }
        }

        // Audit log for Team/Enterprise tiers.
        let spawn = self.cached_spawn_params.lock().await;
        let spawn_params = spawn.clone();
        drop(spawn);
        let details = serde_json::json!({
            "model": model_name,
            "num_ctx": spawn_params.as_ref().map(|s| s.num_ctx).unwrap_or(200000),
            "num_gpu": spawn_params.as_ref().map(|s| s.num_gpu).unwrap_or(0),
            "num_batch": spawn_params.as_ref().map(|s| s.num_batch).unwrap_or(512),
            "num_thread": spawn_params.as_ref().map(|s| s.num_thread).unwrap_or_else(default_thread_count),
            "flash_attention": spawn_params.as_ref().map(|s| s.use_flash_attention).unwrap_or(false),
        })
        .to_string();
        log_audit_event_at_path(
            &self.db_path,
            "model_load",
            AuditSeverity::Info,
            None,
            None,
            None,
            &details,
        );

        // Serialize model load/unload to prevent two concurrent callers from
        // both killing and respawning the runtime simultaneously.
        let _lock = self.runtime_lock.lock().await;

        // Search both the configured model_root and the default app_data_dir/models
        // so models in either location can be loaded.
        let manifest = model_store::get_manifest(&self.model_root, model_name)?;
        let manifest = if manifest.is_some() {
            manifest
        } else {
            // Fallback: try the default models directory (app_data_dir/models)
            let parent = self.model_root.parent().map(|p| p.to_path_buf());
            if let Some(parent) = parent {
                let default_models = parent.join("models");
                if default_models != self.model_root {
                    model_store::get_manifest(&default_models, model_name).ok().flatten()
                } else {
                    None
                }
            } else {
                None
            }
        };

        let (model_path, model_size) = if let Some(manifest) = manifest {
            (PathBuf::from(&manifest.file_path), manifest.size)
        } else {
            // Fallback 2: search external model paths for a bare GGUF file
            eprintln!("[RuntimeManager] model '{}' not found via manifest, searching external paths", model_name);
            match model_store::find_external_gguf_path(&self.db_path, model_name) {
                Ok(Some(path)) => {
                    eprintln!("[RuntimeManager] found external GGUF at: {}", path.display());
                    let size = std::fs::metadata(&path)
                        .map(|m| m.len() as i64)
                        .unwrap_or(0);
                    (path, size)
                }
                Ok(None) => {
                    eprintln!("[RuntimeManager] model '{}' not found in any external path", model_name);
                    return Err(AppError::RuntimeError(format!("Model '{}' is not installed", model_name)));
                }
                Err(e) => {
                    eprintln!("[RuntimeManager] error searching external paths for '{}': {}", model_name, e);
                    return Err(AppError::RuntimeError(format!("Failed to search external paths for '{}': {}", model_name, e)));
                }
            }
        };

        // P3 â€” Model & Runtime Notary: verify the artifact before spawning
        // llama-server. A signed record that fails verification is a hard stop;
        // an unsigned artifact only warns so existing downloads/dev flow work.
        match crate::notary::verify_before_load(&model_path, None) {
            Ok(crate::notary::NotaryDecision::Deny { reason }) => {
                return Err(AppError::RuntimeError(format!(
                    "Refusing to load '{}': supply-chain verification failed: {reason}",
                    model_name
                )));
            }
            Ok(crate::notary::NotaryDecision::Warn { reason }) => {
                eprintln!("[NOTARY] WARN loading '{}' without a verified signed record: {reason}", model_name);
            }
            Ok(crate::notary::NotaryDecision::Allow { trust, .. }) => {
                eprintln!("[NOTARY] '{}' verified (trust: {trust})", model_name);
            }
            Err(error) => {
                // Verification is best-effort when the artifact cannot be read
                // at all; the existing spawn path will produce the real error.
                eprintln!("[NOTARY] pre-load verification unavailable for '{}': {error}", model_name);
            }
        }

        // Use canonical spawn params derived from hardware detection.
        // Both chat and coding agent share these so the runtime is never
        // restarted when switching between modes.
        let spawn = self.cached_spawn_params.lock().await;
        let spawn_params = spawn.clone();
        let requested = SpawnOptions {
            num_ctx: spawn_params.as_ref().map(|s| s.num_ctx).unwrap_or(200000),
            num_gpu: spawn_params.as_ref().map(|s| s.num_gpu).unwrap_or(0),
            num_batch: spawn_params.as_ref().map(|s| s.num_batch).unwrap_or(512),
            num_thread: spawn_params.as_ref().map(|s| s.num_thread).unwrap_or_else(default_thread_count),
        };
        drop(spawn);

        // Check if the running model can be reused.
        {
            let mut state = self.state.lock().await;
            if let Some(active) = state.as_mut() {
                if active.model_name == model_name && active.process.try_wait()?.is_none() {
                    // Reuse if the running server has >= context and same GPU commitment.
                    // num_gpu is binary (0 = CPU, -1 = GPU) and must match exactly.
                    if active.spawn_opts.num_ctx >= requested.num_ctx
                        && active.spawn_opts.num_gpu == requested.num_gpu
                        && active.spawn_opts.num_batch >= requested.num_batch
                        && active.spawn_opts.num_thread == requested.num_thread
                    {
                        // Idle timeout: if model sat unused for 10 minutes, kill it
                        // to free GPU/CPU resources. The next call will respawn it.
                        if active.last_used.elapsed() > std::time::Duration::from_secs(600) {
                            eprintln!("[RuntimeManager] Model '{}' idle >10min, restarting", model_name);
                            // fall through to stop_runtime below
                        } else {
                            active.last_used = std::time::Instant::now();
                            return Ok(format!("http://127.0.0.1:{}", active.port));
                        }
                    }
                    // Params differ or idle timeout â€” restart.
                }
            }
        }

        {
            let registry = self
                .active_chat_cancel
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if registry
                .values()
                .any(|active| active.model_name != model_name)
            {
                return Err(AppError::RuntimeError(
                    "Cannot switch models while another generation is active. Stop it and try again."
                        .to_string(),
                ));
            }
        }
        self.stop_runtime().await?;
        let port = DEFAULT_RUNTIME_PORT;

        // Build ChatOptions from the canonical spawn params for spawning.
        let spawn_opts = ChatOptions {
            num_ctx: Some(requested.num_ctx),
            num_gpu: Some(requested.num_gpu),
            num_batch: Some(requested.num_batch),
            num_thread: Some(requested.num_thread),
            flash_attention: spawn_params.as_ref().map(|s| s.use_flash_attention),
            speculative_decoding: spawn_params.as_ref().map(|s| s.use_speculative_decoding),
            prompt_caching: spawn_params.as_ref().map(|s| s.use_prompt_caching),
            use_no_mmap: spawn_params.as_ref().map(|s| s.use_no_mmap),
            parallel_slots: spawn_params.as_ref().map(|s| s.parallel_slots),
            cache_type_k: spawn_params.as_ref().map(|s| s.cache_type_k.clone()),
            cache_type_v: spawn_params.as_ref().map(|s| s.cache_type_v.clone()),
            use_fit: spawn_params.as_ref().map(|s| s.use_fit),
            n_cpu_moe: spawn_params.as_ref().and_then(|s| s.n_cpu_moe),
            ubatch_size: spawn_params.as_ref().and_then(|s| s.ubatch_size),
            ..Default::default()
        };

        eprintln!("[RuntimeManager] ensure_model_loaded for '{}' with params ctx={} gpu={} batch={} threads={}",
            model_name, requested.num_ctx, requested.num_gpu, requested.num_batch, requested.num_thread);

        let process = self
            .try_spawn(&model_path, Some(&spawn_opts), port, 180)
            .await
            .map_err(|err| {
                AppError::RuntimeError(format!(
                    "Failed to start llama-server for '{}': {}",
                    model_name, err
                ))
            })?;

        eprintln!("[RuntimeManager] Spawn succeeded for '{}'", model_name);

        let mut state = self.state.lock().await;
        *state = Some(ActiveRuntime {
            model_name: model_name.to_string(),
            model_size: model_size,
            port,
            process,
            spawn_opts: requested,
            last_used: std::time::Instant::now(),
        });

        Ok(format!("http://127.0.0.1:{}", port))
    }

    /// Stream a chat completion from an OpenAI-compatible endpoint.
    /// This is the core reusable logic used by both local llama.cpp and OpenRouter.
    async fn stream_openai_compatible(
        &self,
        base_url: &str,
        api_key: Option<&str>,
        model_name: &str,
        messages: &[ChatMessage],
        options: Option<&ChatOptions>,
        tools: Option<&serde_json::Value>,
        force_grammar: bool,
        is_local: bool,
        omit_max_tokens: bool,
        cancel_token: &CancellationToken,
        mut on_token: impl FnMut(String) -> Result<(), AppError>,
        mut on_tool_delta: impl FnMut(ToolCallDelta) -> Result<(), AppError>,
    ) -> Result<crate::models::ChatCompletionResult, AppError> {
        // Clear stale metrics before this generation
        *self.last_metrics.lock().await = None;
        // Cloud / remote-provider traffic must pass the enforced egress gate.
        // The local llama-server endpoint (is_local) stays on this device.
        if !is_local {
            egress_gate(&format!("{}/v1/chat/completions", base_url.trim_end_matches('/')))?;
        }
        // Build the request body, conditionally including tools.
        // GLM-style providers (e.g. the Console backend behind 9router) reject
        // temperatures with more than 2 decimal places ([1210]). Quantize to 2
        // decimals at this single choke point so every provider path is safe.
        let raw_temperature = options.and_then(|o| o.temperature).unwrap_or(0.7);
        let temperature = (raw_temperature * 100.0).round() / 100.0;
        let mut body = serde_json::json!({
            "model": model_name,
            "messages": messages,
            "stream": true,
            "temperature": temperature,
        });
        // 9router muse-spark quirk (live QA Sep 2026): ANY explicit max_tokens
        // starves the completion â€” max_tokens=20 yields zero content, and even
        // max_tokens=131072 degrades a sentence to a fragment. Omitting the
        // field entirely returns full replies. This MUST stay scoped to the
        // 9router caller â€” OpenAI/OpenRouter without max_tokens generate until
        // STALL_TIMEOUT (180s), which looks like "no output on any cloud model".
        if omit_max_tokens {
            if let Some(obj) = body.as_object_mut() {
                obj.remove("max_tokens");
            }
        } else if let Some(max_tokens) = options.and_then(|o| o.num_predict) {
            if max_tokens > 0 {
                body["max_tokens"] = serde_json::json!(max_tokens);
            }
        }
        if let Some(tools_value) = tools {
            body["tools"] = tools_value.clone();
            body["tool_choice"] = serde_json::json!("auto");
        }
        // For local llama.cpp: neutralize template stop tokens that can fire
        // mid-JSON-string (e.g. Qwen3's EOS inside long content values).
        // OpenRouter ignores this field. Only set for local requests.
        if is_local {
            body["stop"] = serde_json::json!([]);
        }
        // 4.1: Anthropic prompt caching for cloud Claude models.
        // Automatic caching: a single top-level cache_control tells Anthropic
        // to cache everything up to the last cacheable block and move the
        // breakpoint forward as the conversation grows. Cache reads cost 0.1x
        // base input price (90% discount).
        // NOTE: Only sent for direct Anthropic API calls (model starts with
        // "claude" or "anthropic/"). OpenRouter may not pass this field through
        // correctly â€” if using OpenRouter, the field is harmlessly ignored.
        if !is_local && (model_name.starts_with("claude") || model_name.starts_with("anthropic/")) {
            body["cache_control"] = serde_json::json!({"type": "ephemeral"});
        }
        // NOTE: Grammar-constrained mode was previously always-on for local
        // models to force structured JSON tool-call output. However, this caused
        // llama-server to stall on large outputs (e.g. write_file with 192 lines)
        // because the SSE stream would never close after the grammar was
        // satisfied. Native llama.cpp function-calling (via the tools field)
        // emits structured tool_calls chunks in SSE and terminates cleanly, so
        // we now prefer that approach. The frontend has robust text-recovery
        // parsers (parseToolCallsFromResponse) for models that don't emit
        // native tool_calls, making grammar mode unnecessary.
        //
        // Grammar is now only used when explicitly requested (force_grammar
        // && is_local), which is never triggered from the current frontend.
        if force_grammar && is_local {
            body["grammar"] = serde_json::json!(
                r#"root ::= "{" ws "\"name\"" ws ":" ws "\"" tool-name "\"" ws "," ws "\"arguments\"" ws ":" ws "{" args "}" ws "}"
tool-name ::= "read_file" | "write_file" | "edit_file" | "search_code" | "list_directory" | "run_command" | "delete_path" | "rename_path" | "attempt_completion"
args ::= (arg ("," ws arg)*)?
arg ::= "\"" [a-zA-Z_][a-zA-Z0-9_]* "\"" ws ":" ws value
value ::= string | number | "true" | "false" | "null" | object | array
string ::= "\"" ([^"\\] | "\\" .)* "\""
number ::= "-"? [0-9]+ ("." [0-9]+)?
object ::= "{" ws (arg ("," ws arg)*)? "}"
array ::= "[" ws (value ("," ws value)*)? "]"
ws ::= [ \t\n]*"#
            );
            // Grammar mode works best without tools metadata
            body.as_object_mut().map(|o| o.remove("tools"));
            body.as_object_mut().map(|o| o.remove("tool_choice"));
        }

        let mut request_builder = self
            .client
            .post(format!("{}/v1/chat/completions", base_url))
            .json(&body);

        if let Some(key) = api_key {
            request_builder = request_builder.header("Authorization", format!("Bearer {}", key));
            request_builder = request_builder.header("HTTP-Referer", "https://openllm.studio");
            request_builder = request_builder.header("X-Title", "OpenLLM Studio");
        }

        let mut response = tokio::select! {
            _ = cancel_token.cancelled() => {
                return Ok(crate::models::ChatCompletionResult {
                    content: String::new(),
                    tool_calls: Vec::new(),
                    finish_reason: None,
                    metrics: None,
                });
            }
            result = request_builder.send() => result?,
        };

        if !response.status().is_success() {
            let status = response.status();
            let body_text = response.text().await.unwrap_or_default();

            // llama-server returns 500 when it truncates a tool-call mid-JSON
            // and can't parse the incomplete arguments. Instead of crashing,
            // return the error as content so the frontend's text-recovery
            // parsers and truncation handler can deal with it gracefully.
            if status.as_u16() == 500 && body_text.contains("parse tool call") {
                eprintln!("[RuntimeManager] llama-server 500: truncated tool call detected, returning as content for recovery");
                return Ok(crate::models::ChatCompletionResult {
                    content: String::new(),
                    tool_calls: Vec::new(),
                    finish_reason: Some("length".to_string()),
                    metrics: None,
                });
            }

            // GLM-style backends ([1210] "temperature parameter is illegal")
            // reject requests whose temperature has >2 decimal places (and
            // occasionally the field outright). Retry ONCE without it â€” their
            // default is fine. Any other failure returns immediately.
            let has_temperature = body
                .as_object()
                .map(|o| o.contains_key("temperature"))
                .unwrap_or(false);
            let is_temperature_rejection =
                status.as_u16() == 400 && body_text.contains("temperature") && has_temperature;
            if !is_temperature_rejection {
                return Err(AppError::RuntimeError(format!(
                    "API request failed: {} {}",
                    status, body_text
                )));
            }

            eprintln!(
                "[RuntimeManager] 400 rejected temperature â€” retrying once without the field"
            );
            if let Some(obj) = body.as_object_mut() {
                obj.remove("temperature");
            }
            let mut retry_builder = self
                .client
                .post(format!("{}/v1/chat/completions", base_url))
                .json(&body);
            if let Some(key) = api_key {
                retry_builder = retry_builder
                    .header("Authorization", format!("Bearer {}", key))
                    .header("HTTP-Referer", "https://openllm.studio")
                    .header("X-Title", "OpenLLM Studio");
            }
            let retry_response = tokio::select! {
                _ = cancel_token.cancelled() => {
                    return Ok(crate::models::ChatCompletionResult {
                        content: String::new(),
                        tool_calls: Vec::new(),
                        finish_reason: None,
                        metrics: None,
                    });
                }
                result = retry_builder.send() => result?,
            };
            if !retry_response.status().is_success() {
                let r_status = retry_response.status();
                let r_text = retry_response.text().await.unwrap_or_default();
                return Err(AppError::RuntimeError(format!(
                    "API request failed: {} {}",
                    r_status, r_text
                )));
            }
            // Success: consume the retried response via the normal SSE loop.
            response = retry_response;
        }

        let mut full_response = String::new();
        // Reasoning-only models (muse-spark via 9router, deepseek-r1 style)
        // put their thinking in `delta.reasoning_content` / `message.reasoning`
        // while `content` stays empty. Capture it so the agent loop sees text.
        let mut reasoning_response = String::new();
        let mut pending = String::new();
        let mut finish_reason: Option<String> = None;
        let mut stream = response.bytes_stream();

        // Accumulate tool call chunks by index
        let mut tool_call_accumulator: std::collections::HashMap<usize, ToolCallAccumulated> =
            std::collections::HashMap::new();

        // Safety timeout: if no new chunk arrives within this window,
        // force-close the stream. llama-server in grammar mode can stall
        // after emitting the final chunk without closing the connection.
        // Set generously so slow CPU-only inference (large prompts on a
        // 7B model) doesn't get cut off before its first token arrives.
        // Must be >= MODEL_TURN_TIMEOUT_MS (180s) from agentConstants.ts
        // so slow cloud models (free-tier OpenRouter, large context) don't
        // get their stream force-closed before the first token arrives.
        const STALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

        loop {
            // Read next chunk with a stall timeout to prevent infinite hangs.
            // Race the stream chunk with the cancellation token to allow instant aborts
            // even if the stream is stalled or taking a long time to return the next token.
            let chunk_result = tokio::select! {
                _ = cancel_token.cancelled() => {
                    return Ok(crate::models::ChatCompletionResult {
                        content: full_response,
                        tool_calls: Vec::new(),
                        finish_reason: None,
                        metrics: None,
                    });
                }
                res = tokio::time::timeout(STALL_TIMEOUT, stream.next()) => res,
            };

            let chunk = match chunk_result {
                Ok(Some(Ok(chunk))) => chunk,
                Ok(Some(Err(error))) => {
                    if cancel_token.is_cancelled() {
                        return Ok(crate::models::ChatCompletionResult {
                            content: full_response,
                            tool_calls: Vec::new(),
                            finish_reason: None,
                            metrics: None,
                        });
                    }
                    return Err(error.into());
                }
                Ok(None) => {
                    // Stream ended naturally
                    break;
                }
                Err(_) => {
                    // Timeout â€” no chunk received within STALL_TIMEOUT.
                    // The stream is stalled. Return what we have so far.
                    eprintln!("[RuntimeManager] SSE stream stalled (no data for {:?}), returning accumulated response", STALL_TIMEOUT);
                    break;
                }
            };

            pending.push_str(&String::from_utf8_lossy(&chunk));

            while let Some(line_end) = pending.find('\n') {
                let line = pending[..line_end].trim().to_string();
                pending = pending[line_end + 1..].to_string();

                if line.is_empty() || !line.starts_with("data: ") {
                    continue;
                }

                let payload = line.trim_start_matches("data: ").trim();
                if payload == "[DONE]" {
                    continue;
                }

                // A single malformed SSE payload should not kill the entire
                // stream â€” log and skip so the remaining chunks can still be
                // processed. This is especially important for local llama-server
                // which occasionally emits non-JSON keepalive comments.
                let parsed: OpenAiStreamChunk = match serde_json::from_str(payload) {
                    Ok(p) => p,
                    Err(err) => {
                        eprintln!(
                            "[RuntimeManager] Skipping malformed SSE payload ({}): {}",
                            err,
                            payload.chars().take(200).collect::<String>()
                        );
                        continue;
                    }
                };
                for choice in parsed.choices.into_iter() {
                    // Capture finish_reason (e.g. "length" = truncated, "stop" = normal)
                    if let Some(ref fr) = choice.finish_reason {
                        finish_reason = Some(fr.clone());
                    }
                    if let Some(delta) = choice.delta {
                        // Handle text content
                        if let Some(token) = delta.content {
                            full_response.push_str(&token);
                            on_token(token)?;
                        }
                        // Reasoning-only deltas: some proxy models stream
                        // `reasoning_content` (or `reasoning`) instead of
                        // `content`. Surface as tokens so the UI shows liveness,
                        // and keep a copy for the content fallback below.
                        if let Some(reasoning) = delta.reasoning_content {
                            if !reasoning.is_empty() {
                                reasoning_response.push_str(&reasoning);
                                on_token(reasoning)?;
                            }
                        }
                        if let Some(reasoning) = delta.reasoning {
                            if !reasoning.is_empty() {
                                reasoning_response.push_str(&reasoning);
                                on_token(reasoning)?;
                            }
                        }

                        // Handle tool call chunks â€” accumulate by index and emit live deltas
                        if let Some(tc_chunks) = delta.tool_calls {
                            for tc in tc_chunks {
                                let idx = tc.index.unwrap_or(0);
                                let entry = tool_call_accumulator.entry(idx).or_insert_with(|| {
                                    ToolCallAccumulated {
                                        id: String::new(),
                                        name: String::new(),
                                        arguments: String::new(),
                                    }
                                });
                                let mut delta_event = ToolCallDelta {
                                    index: idx,
                                    id: None,
                                    name: None,
                                    arguments_delta: None,
                                };
                                if let Some(id) = tc.id {
                                    entry.id = id.clone();
                                    delta_event.id = Some(id);
                                }
                                if let Some(func) = tc.function {
                                    if let Some(name) = func.name {
                                        entry.name = name.clone();
                                        delta_event.name = Some(name);
                                    }
                                    if let Some(args) = func.arguments {
                                        entry.arguments.push_str(&args);
                                        delta_event.arguments_delta = Some(args);
                                    }
                                }
                                on_tool_delta(delta_event)?;
                            }
                        }
                    }
                }

                // If we received a finish_reason, no more meaningful data
                // will arrive. Break immediately to avoid hanging on a
                // stalled SSE connection (common with llama-server grammar mode).
                if finish_reason.is_some() {
                    break;
                }
            }

            // Also break the outer loop if finish_reason was received
            if finish_reason.is_some() {
                break;
            }
        }

        // Reconstruct tool calls from accumulated chunks
        let mut tool_calls: Vec<crate::models::ToolCallResult> = Vec::new();
        let mut indices: Vec<usize> = tool_call_accumulator.keys().copied().collect();
        indices.sort();
        for idx in indices {
            let tc = &tool_call_accumulator[&idx];
            if !tc.name.is_empty() {
                tool_calls.push(crate::models::ToolCallResult {
                    id: tc.id.clone(),
                    call_type: "function".to_string(),
                    function: crate::models::ToolCallFunction {
                        name: tc.name.clone(),
                        arguments: tc.arguments.clone(),
                    },
                });
            }
        }

        let metrics = {
            let m = self.last_metrics.lock().await;
            m.clone()
        };
        // Content fallback: if the model only emitted reasoning (no content,
        // no tool calls), promote the reasoning text so the agent loop and UI
        // see a real reply instead of an "empty response".
        let content = if full_response.trim().is_empty() && !reasoning_response.trim().is_empty() {
            reasoning_response
        } else {
            full_response
        };
        Ok(crate::models::ChatCompletionResult {
            content,
            tool_calls,
            finish_reason,
            metrics,
        })
    }

    pub async fn stream_chat_completion(
        &self,
        model_name: &str,
        messages: &[ChatMessage],
        options: Option<&ChatOptions>,
        tools: Option<&serde_json::Value>,
        force_grammar: bool,
        request_id: Option<String>,
        on_token: impl FnMut(String) -> Result<(), AppError>,
        on_tool_delta: impl FnMut(ToolCallDelta) -> Result<(), AppError>,
    ) -> Result<crate::models::ChatCompletionResult, AppError> {
        let cancellation = self.begin_generation(model_name, request_id)?;

        // Decide whether to route to a shared inference endpoint / remote host or
        // load a local model. If an enforced shared endpoint is configured but
        // unhealthy, fall back to local with a logged warning.
        let (base_url, remote_token, effective_model, is_local) = {
            let enforced = self.team_client.as_ref().and_then(|c| c.enforcement_config());
            let endpoint = self.inference_endpoint.lock().await.clone();
            let manual_host = self.remote_host.lock().await.clone();
            let manual_token = self.remote_token.lock().await.clone();

            let mut chosen_url: Option<String> = None;
            let mut chosen_token: Option<String> = None;
            let mut chosen_model: Option<String> = None;
            let mut chosen_local = true;

            if let Some(config) = enforced {
                if config.force_local_only {
                    // local-only enforcement: ignore any shared endpoint.
                } else if let Some(ep) = config.endpoint.or(endpoint.clone()) {
                    if self.is_remote_host_healthy().await {
                        chosen_url = Some(ep.base_url.clone());
                        chosen_token = ep.api_key.clone();
                        chosen_model = Some(ep.model.clone());
                        chosen_local = false;
                    } else {
                        eprintln!("[RUNTIME] Shared inference endpoint {} is unhealthy; fallback to local model", ep.base_url);
                    }
                } else if let Some(url) = config.shared_model_host_url.clone().or(manual_host.clone()) {
                    if self.is_remote_host_healthy().await {
                        chosen_url = Some(url);
                        chosen_token = None;
                        chosen_local = false;
                    } else {
                        eprintln!("[RUNTIME] Shared model host {} is unhealthy; fallback to local model", url);
                    }
                }
            } else if let Some(ep) = endpoint {
                if self.is_remote_host_healthy().await {
                    chosen_url = Some(ep.base_url.clone());
                    chosen_token = ep.api_key.clone();
                    chosen_model = Some(ep.model.clone());
                    chosen_local = false;
                } else {
                    eprintln!("[RUNTIME] Shared inference endpoint {} is unhealthy; fallback to local model", ep.base_url);
                }
            } else if let Some(host) = manual_host {
                if self.is_remote_host_healthy().await {
                    chosen_url = Some(host);
                    chosen_token = manual_token;
                    chosen_local = false;
                } else {
                    eprintln!("[RUNTIME] Remote host unhealthy; fallback to local model");
                }
            }

            if let Some(url) = chosen_url {
                (url, chosen_token, chosen_model.unwrap_or_else(|| model_name.to_string()), chosen_local)
            } else {
                let local_url = self.ensure_model_loaded(model_name).await?;
                (local_url, None, model_name.to_string(), true)
            }
        };

        // Prepend a system prompt if one isn't already present
        let messages_with_system: Vec<ChatMessage>;
        let effective_messages: &[ChatMessage] = if messages.first().map(|m| m.role.as_str()) == Some("system") {
            messages
        } else {
            messages_with_system = std::iter::once(ChatMessage {
                role: "system".to_string(),
                content: "You are a helpful assistant. Format your responses using proper Markdown:\n- Use **bold** and *italic* for emphasis\n- Use # ## ### for headings, always preceded and followed by a blank line\n- Use fenced code blocks with a language tag on their own line, e.g.:\n  ```python\n  code here\n  ```\n- Use - or 1. for lists\n- Separate paragraphs with a blank line\n- Never run headings, code fences, or list items together on the same line as other text".to_string(),
                tool_call_id: None,
                tool_calls: None,
            })
            .chain(messages.iter().cloned())
            .collect();
            &messages_with_system
        };

        self.stream_openai_compatible(
            &base_url,
            remote_token.as_deref(),
            &effective_model,
            effective_messages,
            options,
            tools,
            force_grammar,
            is_local,
            false, // omit_max_tokens
            cancellation.token(),
            on_token,
            on_tool_delta,
        )
        .await
    }

    /// Stream a chat completion from the OpenRouter API.
    /// OpenRouter model IDs always contain a `/` (e.g. `google/gemma-3-27b-it:free`).
    pub async fn stream_openrouter_chat_completion(
        &self,
        model_name: &str,
        api_key: &str,
        messages: &[ChatMessage],
        options: Option<&ChatOptions>,
        tools: Option<&serde_json::Value>,
        request_id: Option<String>,
        on_token: impl FnMut(String) -> Result<(), AppError>,
        on_tool_delta: impl FnMut(ToolCallDelta) -> Result<(), AppError>,
    ) -> Result<crate::models::ChatCompletionResult, AppError> {
        let cancellation = self.begin_generation(model_name, request_id)?;

        // OpenAI-compatible proxies (e.g. local routers) can override the
        // endpoint via env: set OPENLLM_OPENROUTER_BASE_URL to the host root
        // WITHOUT /v1 (e.g. http://localhost:20128) â€” "/v1/chat/completions"
        // is appended here, matching the default openrouter.ai/api behavior.
        let base_url = std::env::var("OPENLLM_OPENROUTER_BASE_URL")
            .unwrap_or_else(|_| "https://openrouter.ai/api".to_string());

        self.stream_openai_compatible(
            &base_url,
            Some(api_key),
            model_name,
            messages,
            options,
            tools,
            false, // force_grammar â€” not used for OpenRouter
            false, // is_local
            false, // omit_max_tokens â€” OpenRouter needs a bound or it streams until stall
            cancellation.token(),
            on_token,
            on_tool_delta,
        )
        .await
    }

    /// Stream a chat completion from the 9router local proxy
    /// (OpenAI-compatible, default http://localhost:20128/v1).
    pub async fn stream_ninerouter_chat_completion(
        &self,
        model_name: &str,
        api_key: &str,
        messages: &[ChatMessage],
        options: Option<&ChatOptions>,
        tools: Option<&serde_json::Value>,
        request_id: Option<String>,
        on_token: impl FnMut(String) -> Result<(), AppError>,
        on_tool_delta: impl FnMut(ToolCallDelta) -> Result<(), AppError>,
    ) -> Result<crate::models::ChatCompletionResult, AppError> {
        let cancellation = self.begin_generation(model_name, request_id)?;

        // stream_openai_compatible appends "/v1/chat/completions", so accept
        // either form of the override and normalize: strip a trailing "/v1".
        let raw_base = std::env::var("OPENLLM_NINEROUTER_BASE_URL")
            .unwrap_or_else(|_| "http://localhost:20128/v1".to_string());
        let base_url = raw_base
            .trim_end_matches('/')
            .strip_suffix("/v1")
            .map(|s| s.to_string())
            .unwrap_or(raw_base);

        self.stream_openai_compatible(
            &base_url,
            Some(api_key),
            model_name,
            messages,
            options,
            tools,
            false, // force_grammar â€” not used for 9router
            false, // is_local
            true,  // omit_max_tokens â€” muse-spark / 9router starve on any max_tokens
            cancellation.token(),
            on_token,
            on_tool_delta,
        )
        .await
    }

    /// Stream a chat completion from the OpenAI API directly.
    pub async fn stream_openai_chat_completion(
        &self,
        model_name: &str,
        api_key: &str,
        messages: &[ChatMessage],
        options: Option<&ChatOptions>,
        tools: Option<&serde_json::Value>,
        request_id: Option<String>,
        on_token: impl FnMut(String) -> Result<(), AppError>,
        on_tool_delta: impl FnMut(ToolCallDelta) -> Result<(), AppError>,
    ) -> Result<crate::models::ChatCompletionResult, AppError> {
        let cancellation = self.begin_generation(model_name, request_id)?;

        self.stream_openai_compatible(
            "https://api.openai.com/v1",
            Some(api_key),
            model_name,
            messages,
            options,
            tools,
            false,
            false,
            false, // omit_max_tokens â€” OpenAI requires a bound
            cancellation.token(),
            on_token,
            on_tool_delta,
        )
        .await
    }

    /// Stream a chat completion from the Anthropic Claude API (Messages API).
    pub async fn stream_claude_chat_completion(
        &self,
        model_name: &str,
        api_key: &str,
        messages: &[ChatMessage],
        options: Option<&ChatOptions>,
        tools: Option<&serde_json::Value>,
        request_id: Option<String>,
        mut on_token: impl FnMut(String) -> Result<(), AppError>,
        mut on_tool_delta: impl FnMut(ToolCallDelta) -> Result<(), AppError>,
    ) -> Result<crate::models::ChatCompletionResult, AppError> {
        let cancellation = self.begin_generation(model_name, request_id)?;

        let max_tokens = options.and_then(|o| o.num_predict).unwrap_or(8192);

        // Anthropic Messages API does not accept role: "system" inside the
        // messages array. Extract any system message into the top-level
        // "system" field and filter it from the conversation history.
        // Concatenate every system message. The agent loop injects several
        // (main prompt, memory, orchestrator nudge, working memory) as
        // separate role:system entries â€” keeping only the last one dropped
        // the real instructions and left Claude with a working-memory stub.
        let mut system_chunks: Vec<String> = Vec::new();
        let filtered_messages: Vec<serde_json::Value> = messages
            .iter()
            .filter_map(|m| {
                let v = serde_json::to_value(m).ok()?;
                if v.get("role").and_then(|r| r.as_str()) == Some("system") {
                    if let Some(text) = v.get("content").and_then(|c| c.as_str()) {
                        if !text.is_empty() {
                            system_chunks.push(text.to_string());
                        }
                    }
                    None
                } else {
                    Some(v)
                }
            })
            .collect();
        let system_prompt: Option<String> = if system_chunks.is_empty() {
            None
        } else {
            Some(system_chunks.join("\n\n"))
        };

        let mut body = serde_json::json!({
            "model": model_name,
            "max_tokens": max_tokens,
            "stream": true,
            "messages": filtered_messages,
        });

        if let Some(system) = system_prompt {
            // Use cached system prompt format for Anthropic
            body["system"] = serde_json::json!([
                {
                    "type": "text",
                    "text": system,
                    "cache_control": { "type": "ephemeral" }
                }
            ]);
        }

        if let Some(tools_value) = tools {
            body["tools"] = tools_value.clone();
            // Mark tools as cacheable (Anthropic prompt caching)
            if let Some(tools_arr) = body["tools"].as_array_mut() {
                if let Some(first_tool) = tools_arr.first_mut() {
                    if let Some(obj) = first_tool.as_object_mut() {
                        obj.insert("cache_control".to_string(), serde_json::json!({"type": "ephemeral"}));
                    }
                }
            }
        }

        let claude_url = "https://api.anthropic.com/v1/messages";
        egress_gate(claude_url)?;
        let request_builder = self
            .client
            .post(claude_url)
            .json(&body)
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json");

        let response = tokio::select! {
            _ = cancellation.token().cancelled() => {
                return Ok(crate::models::ChatCompletionResult {
                    content: String::new(),
                    tool_calls: Vec::new(),
                    finish_reason: None,
                    metrics: None,
                });
            }
            result = request_builder.send() => result?,
        };

        if !response.status().is_success() {
            let status = response.status();
            let body_text = response.text().await.unwrap_or_default();
            return Err(AppError::RuntimeError(format!(
                "Claude API request failed: {} {}",
                status, body_text
            )));
        }

        let mut full_content = String::new();
        let mut tool_calls: Vec<crate::models::ToolCallResult> = Vec::new();
        let mut finish_reason: Option<String> = None;
        let mut stream = response.bytes_stream();
        // Track tool calls across content blocks: maps block_index -> (tool_id, name, accumulated_args)
        let mut pending_tool_calls: std::collections::HashMap<usize, (String, String, String)> = std::collections::HashMap::new();
        // Track current text content block index for content_block_stop
        let mut text_block_active: Option<usize> = None;

        use futures_util::StreamExt;
        loop {
            let chunk_opt = tokio::select! {
                _ = cancellation.token().cancelled() => {
                    break;
                }
                res = stream.next() => res,
            };

            let Some(chunk) = chunk_opt else {
                break;
            };

            let chunk = match chunk {
                Ok(c) => c,
                Err(_) => break,
            };
            let text = String::from_utf8_lossy(&chunk);
            for line in text.lines() {
                if let Some(event_data) = line.strip_prefix("data: ") {
                    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(event_data) {
                        match parsed["type"].as_str() {
                            Some("content_block_delta") => {
                                let index = parsed["index"].as_u64().unwrap_or(0) as usize;
                                if let Some(delta) = parsed["delta"].as_object() {
                                    if delta.get("type").and_then(|t| t.as_str()) == Some("text_delta") {
                                        if let Some(text) = delta.get("text").and_then(|t| t.as_str()) {
                                            full_content.push_str(text);
                                            on_token(text.to_string())?;
                                        }
                                    }
                                    if delta.get("type").and_then(|t| t.as_str()) == Some("input_json_delta") {
                                        if let Some(partial) = delta.get("partial_json").and_then(|t| t.as_str()) {
                                            // Accumulate partial JSON into the pending tool call buffer
                                            if let Some((_, _, ref mut args)) = pending_tool_calls.get_mut(&index) {
                                                args.push_str(partial);
                                            }
                                            on_tool_delta(ToolCallDelta {
                                                index,
                                                id: None,
                                                name: None,
                                                arguments_delta: Some(partial.to_string()),
                                            })?;
                                        }
                                    }
                                }
                            }
                            Some("content_block_start") => {
                                let index = parsed["index"].as_u64().unwrap_or(0) as usize;
                                if let Some(block) = parsed["content_block"].as_object() {
                                    match block.get("type").and_then(|t| t.as_str()) {
                                        Some("tool_use") => {
                                            let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                                            let tool_id = block.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
                                            pending_tool_calls.insert(index, (tool_id.clone(), name.clone(), String::new()));
                                            on_tool_delta(ToolCallDelta {
                                                index,
                                                id: Some(tool_id),
                                                name: Some(name),
                                                arguments_delta: None,
                                            })?;
                                        }
                                        Some("text") => {
                                            text_block_active = Some(index);
                                        }
                                        _ => {}
                                    }
                                }
                            }
                            Some("content_block_stop") => {
                                let index = parsed["index"].as_u64().unwrap_or(0) as usize;
                                // If this was a tool_use block, finalize the tool call
                                if let Some((tool_id, name, args)) = pending_tool_calls.remove(&index) {
                                    tool_calls.push(crate::models::ToolCallResult {
                                        id: tool_id,
                                        call_type: "function".to_string(),
                                        function: crate::models::ToolCallFunction {
                                            name,
                                            arguments: args,
                                        },
                                    });
                                }
                                if text_block_active == Some(index) {
                                    text_block_active = None;
                                }
                            }
                            Some("message_delta") => {
                                if let Some(delta) = parsed["delta"].as_object() {
                                    if let Some(reason) = delta.get("stop_reason").and_then(|r| r.as_str()) {
                                        finish_reason = Some(reason.to_string());
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }

        Ok(crate::models::ChatCompletionResult {
            content: full_content,
            tool_calls,
            finish_reason,
            metrics: None,
        })
    }

    pub async fn stop_generation(&self, request_id: Option<String>) -> Result<(), AppError> {
        // An identified stop only cancels that request. Legacy callers without
        // an ID retain the old stop-all behavior for compatibility.
        let entries = {
            let mut registry = self
                .active_chat_cancel
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(request_id) = request_id.filter(|id| !id.trim().is_empty()) {
                registry.remove(&request_id).into_iter().collect::<Vec<_>>()
            } else {
                registry.drain().map(|(_, entry)| entry).collect::<Vec<_>>()
            }
        };
        for entry in entries {
            entry.token.cancel();
        }
        Ok(())
    }

    pub async fn stop_runtime(&self) -> Result<(), AppError> {
        // A runtime restart invalidates every in-flight request. Cancel those
        // requests before killing the server so they cannot keep streaming
        // against a newly loaded model.
        self.stop_generation(None).await?;
        let mut state = self.state.lock().await;
        if let Some(mut active) = state.take() {
            if active.process.try_wait()?.is_none() {
                let _ = active.process.kill().await;
                let _ = active.process.wait().await;
                // Give the OS a moment to release the port before we re-bind.
                tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
            }
            // Production fix: clear slot-cache on model change/shutdown to prevent
            // unbounded disk growth. Each model's KV cache can be 400MB+ per slot.
            let slot_cache_dir = self.model_root.join(".slot-cache");
            if slot_cache_dir.exists() {
                let _ = std::fs::remove_dir_all(&slot_cache_dir);
            }
        }
        Ok(())
    }

    pub async fn unload_if_active(&self, model_name: &str) -> Result<(), AppError> {
        let should_stop = {
            let state = self.state.lock().await;
            state
                .as_ref()
                .map(|runtime| runtime.model_name == model_name)
                .unwrap_or(false)
        };

        if should_stop {
            self.stop_runtime().await?;
        }

        Ok(())
    }

    /// Build llama-server multi-GPU split arguments when more than one GPU is
    /// available. Ratios are proportional to each GPU's total VRAM and
    /// normalized so the largest GPU is 1.0. The GPU with the most VRAM is
    /// selected as the main GPU. Returns an empty vector for a single GPU or
    /// CPU-only inference.
    // pub(crate): the flag builders are also asserted by b2b_tests and the
    // integration test module (cluster RPC wiring contracts).
    pub(crate) fn build_gpu_split_flags(gpus: &[GpuDevice]) -> Vec<String> {
        if gpus.len() <= 1 {
            return Vec::new();
        }

        let max_vram = gpus
            .iter()
            .map(|g| g.vram_total_gb)
            .fold(0.0, f64::max);
        if max_vram <= 0.0 {
            return Vec::new();
        }

        let ratios: Vec<String> = gpus
            .iter()
            .map(|g| format!("{:.6}", g.vram_total_gb / max_vram))
            .collect();
        let tensor_split = ratios.join(",");

        // Split mode: llama.cpp's real tensor parallelism (`--split-mode tensor`,
        // PR #19378, in our pinned b9551 builds) scales compute across GPUs but
        // requires synchronized ops between them â€” best on homogeneous NVIDIA
        // setups (fast interconnect). Layer (pipeline) split only fits bigger
        // models: one GPU computes at a time. Mixed-vendor or non-NVIDIA
        // multi-GPU keeps `layer` so the slowest card doesn't gate every step.
        let homogeneous_nvidia = gpus
            .iter()
            .all(|g| g.backend == GpuBackend::Nvidia);
        let split_mode = if homogeneous_nvidia { "tensor" } else { "layer" };

        let main_gpu = gpus
            .iter()
            .enumerate()
            .max_by(|(_, a), (_, b)| {
                a.vram_total_gb
                    .partial_cmp(&b.vram_total_gb)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|(idx, _)| idx)
            .unwrap_or(0);

        vec![
            "--split-mode".to_string(),
            split_mode.to_string(),
            "--tensor-split".to_string(),
            tensor_split,
            "--main-gpu".to_string(),
            main_gpu.to_string(),
        ]
    }

    /// Build llama-server arguments for a cluster of distributed backends.
    ///
    /// llama.cpp's `--rpc` flag takes a SINGLE comma-separated list of
    /// `host:port` endpoints (e.g. `--rpc 192.168.1.10:50052,192.168.1.11:50052`).
    /// Passing multiple `--rpc` flags is incorrect â€” only the last one is
    /// honoured. There is no `token@host:port` auth syntax in llama.cpp RPC;
    /// auth is enforced at the network/TLS layer instead (see cluster_tls.rs).
    pub(crate) fn build_cluster_flags(cluster_urls: &[String]) -> Vec<String> {
        if cluster_urls.is_empty() {
            return Vec::new();
        }

        // Strip any `token@` prefix that rpc_addr_with_auth may have added â€”
        // llama.cpp RPC has no URL-embedded auth. The token is validated by
        // the application's cluster discovery layer, not by llama-server.
        let clean_urls: Vec<String> = cluster_urls
            .iter()
            .map(|url| {
                // `token@host:port` â†’ `host:port`
                if let Some(idx) = url.rfind('@') {
                    url[idx + 1..].to_string()
                } else {
                    url.clone()
                }
            })
            .collect();

        // Filter out local pseudo-URLs (local://, http://localhost:*) â€” the
        // main host uses its own local devices; only remote workers go in --rpc.
        let remote_urls: Vec<String> = clean_urls
            .into_iter()
            .filter(|u| !u.starts_with("local://") && !u.starts_with("http://localhost:"))
            .collect();

        if remote_urls.is_empty() {
            return Vec::new();
        }

        vec!["--rpc".to_string(), remote_urls.join(",")]
    }

    async fn spawn_runtime_process(
        &self,
        model_path: &Path,
        options: Option<&ChatOptions>,
        port: u16,
    ) -> Result<(Child, Arc<Mutex<VecDeque<String>>>), AppError> {
        let server_binary = self.resolve_server_binary()?;
        let num_ctx = options.and_then(|opts| opts.num_ctx).unwrap_or(8192);
        let num_gpu_layers = options.and_then(|opts| opts.num_gpu).unwrap_or(-1);
        // 512 sits in the measured flat region (ubatch/batch 512â€“2048 are
        // within noise; 4096 collapses long-context prefill by ~42%), so the
        // default matches llama-server's safe zone. Do not raise this to
        // "improve" throughput without an llama-bench sweep at your context
        // lengths.
        let batch_size = options.and_then(|opts| opts.num_batch).unwrap_or(512);
        let num_threads = options
            .and_then(|opts| opts.num_thread)
            .unwrap_or_else(default_thread_count);
        let flash_attention = options
            .and_then(|opts| opts.flash_attention)
            .unwrap_or(false);
        let speculative_decoding = options
            .and_then(|opts| opts.speculative_decoding)
            .unwrap_or(false);
        let prompt_caching = options
            .and_then(|opts| opts.prompt_caching)
            .unwrap_or(false);
        let parallel_slots = options
            .and_then(|opts| opts.parallel_slots)
            .unwrap_or(1);
        let use_no_mmap = options
            .and_then(|opts| opts.use_no_mmap)
            .unwrap_or(false);
        let cache_type_k = options
            .and_then(|opts| opts.cache_type_k.clone())
            .unwrap_or_else(|| "auto".to_string());
        let cache_type_v = options
            .and_then(|opts| opts.cache_type_v.clone())
            .unwrap_or_else(|| "auto".to_string());
        let use_fit = options
            .and_then(|opts| opts.use_fit)
            .unwrap_or(false);
        let n_cpu_moe = options
            .and_then(|opts| opts.n_cpu_moe);
        let ubatch_size = options
            .and_then(|opts| opts.ubatch_size);

        // Adaptive KV cache: f16 for high VRAM (>12GB), q8_0 for mid-range, q4_0 for low VRAM.
        // f16 is fastest but uses more VRAM. q4_0 saves the most VRAM with minor quality loss.
        // L1.2: if the user explicitly selected a KV type (not "auto"), honor it.
        let adaptive_kv = if num_gpu_layers == -1 {
            match num_ctx {
                c if c > 65536 => ("q4_0", "q4_0"),       // large context: prioritize memory
                c if c > 16384 => ("q8_0", "q8_0"),       // mid context: balanced
                _ => ("f16", "f16"),                       // small context: prioritize speed
            }
        } else {
            ("q8_0", "q8_0") // CPU-only: q8_0 is good enough
        };
        let cache_type_k = if cache_type_k == "auto" { adaptive_kv.0.to_string() } else { cache_type_k };
        let cache_type_v = if cache_type_v == "auto" { adaptive_kv.1.to_string() } else { cache_type_v };

        // mlock: locks model in physical RAM. Good for GPU, bad on low-RAM CPU systems.
        // Only mlock when on GPU with >8GB VRAM.
        let use_mlock = num_gpu_layers == -1 && num_ctx <= 32768;

        eprintln!(
            "[RuntimeManager] Spawning llama-server: ctx={}, ngl={}, batch={}, threads={}, flash-attn={}, parallel={}, no-mmap={}, fit={}, n-cpu-moe={:?}, ub={:?}, kv={}/{}, model={}",
            num_ctx, num_gpu_layers, batch_size, num_threads, flash_attention, parallel_slots, use_no_mmap, use_fit, n_cpu_moe, ubatch_size, cache_type_k, cache_type_v, model_path.display()
        );

        let mut command = Command::new(server_binary);
        command
            .arg("-m")
            .arg(model_path)
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .arg("-c")
            .arg(num_ctx.to_string())
            .arg("-ngl")
            .arg(num_gpu_layers.to_string())
            .arg("-b")
            .arg(batch_size.to_string())
            .arg("-t")
            .arg(num_threads.to_string())
            .arg("--jinja")
            .arg("--no-warmup")
            // Prefer modern --reasoning off over deprecated chat-template-kwargs
            // {"enable_thinking": false} (removed/renamed on recent llama-server builds).
            .arg("--reasoning")
            .arg("off")
            .arg("--reasoning-format")
            .arg("none")
            // KV cache type adapts to hardware: f16 for high VRAM, q8_0 balanced, q4_0 for low RAM.
            // L1.2: honors user-selected KV type when not "auto".
            .arg("--cache-type-k")
            .arg(&cache_type_k)
            .arg("--cache-type-v")
            .arg(&cache_type_v);

        if use_fit {
            // L1.1: automatic VRAM layer placement â€” beats naive full offload
            // when KV + weights fight for VRAM. Experimental; opt-in in Settings.
            command.arg("--fit").arg("on");
        }
        if let Some(n) = n_cpu_moe {
            // L1.3: keep MoE experts on CPU (bad placement kills TG on large MoEs).
            command.arg("--n-cpu-moe").arg(n.to_string());
        }
        if let Some(ub) = ubatch_size {
            // L1.5: micro-batch size.
            command.arg("-ub").arg(ub.to_string());
        }

        if use_mlock {
            command
                .arg("--mlock")
                .arg("--prio")
                .arg("2");
        }
        if flash_attention {
            command.arg("--flash-attn").arg("on");
        }
        if speculative_decoding {
            // New --spec-type API (llama.cpp b10098+). Three tiers:
            // 1. EAGLE-3 draft model (best acceptance, requires draft GGUF on disk)
            // 2. MTP (built-in heads, no draft model, costs VRAM â†’ mitigate with q4_0 KV)
            // 3. ngram-mod (always-on baseline: ~16MB, shared pool, zero VRAM)
            let (eagle3_path, has_mtp) = resolve_spec_config(&model_path, &self.model_root);

            // llama-server's --spec-type takes ONE comma-separated list; a second
            // --spec-type occurrence REPLACES the first. Emit a single flag with
            // the chosen strategy. Upstream (#23184) also confirms combined
            // strategies do NOT pipeline â€” they run independently â€” so we pick
            // the single best strategy instead of stacking ngram-mod underneath.
            let (spec_types, extra_args): (&str, Vec<&str>) = if eagle3_path.is_some() {
                // EAGLE-3: highest acceptance rate for supported models.
                eprintln!(
                    "[RuntimeManager] Speculative decoding: EAGLE-3 draft: {}",
                    eagle3_path.as_ref().unwrap().display()
                );
                ("draft-eagle3", vec!["-md"])
            } else if has_mtp {
                // MTP: use the model's built-in prediction heads.
                // Conserve VRAM: n-max 1 + q4_0 draft KV (discussion #23751:
                // n-max 2 dropped context from 137kâ†’14k on Qwen3.6-27B Q4).
                eprintln!("[RuntimeManager] Speculative decoding: MTP (q4_0 draft KV)");
                (
                    "draft-mtp",
                    vec![
                        "--spec-draft-type-k",
                        "q4_0",
                        "--spec-draft-type-v",
                        "q4_0",
                    ],
                )
            } else {
                // ngram-mod baseline: ~16MB, works on every model, best on
                // repetitive/code output. n-max 64 matches upstream's
                // long-server recommendations.
                eprintln!("[RuntimeManager] Speculative decoding: ngram-mod (baseline)");
                ("ngram-mod", vec![])
            };

            command.arg("--spec-type").arg(spec_types);
            if spec_types == "ngram-mod" {
                command.arg("--spec-draft-n-max").arg("64");
            } else if spec_types == "draft-mtp" {
                command.arg("--spec-draft-n-max").arg("1");
            }
            if let Some(draft_path) = eagle3_path {
                command.arg("-md").arg(&draft_path);
            }
            for a in extra_args {
                command.arg(a);
            }

            // Spec decoding requires single-batch mode in llama-server: with
            // --parallel > 1 it is SILENTLY IGNORED (glukhov.org spec-decoding
            // guide; llama.cpp discussions). If subagent concurrency slots were
            // requested, concurrency wins â€” spec decoding would be a no-op
            // anyway, so skip it rather than spawn a misleading config.
            if parallel_slots > 1 {
                eprintln!(
                    "[RuntimeManager] Speculative decoding disabled: --parallel={} active (llama-server requires --parallel 1 for spec decoding)",
                    parallel_slots
                );
            }
        }
        // Prompt-cache CLI changed in recent llama.cpp server builds:
        // --prompt-cache / --prompt-cache-all / --cache-idle-slots were removed.
        // Current flags: --cache-prompt / --no-cache-prompt and -cram/--cache-ram.
        // Passing the old flags makes llama-server exit immediately with code 1.
        if prompt_caching {
            command
                .arg("--cache-prompt")
                // Soft cap on in-memory prompt cache (MiB). Default in server is 8192.
                .arg("--cache-ram")
                .arg("8192")
                // Reuse KV cache across requests when the prompt prefix matches.
                // Min chunk size of 256 tokens â€” the agent's system prompt + tool
                // schemas are ~11k tokens, so steps 2-N skip re-encoding the prefix.
                .arg("--cache-reuse")
                .arg("256");

            // Persist slot KV to disk for warm restarts across app sessions.
            // Next launch: system prompt KV restored in ~37ms instead of full
            // re-encode (4185-token prompt â†’ 415MB cache, 37ms restore).
            let slot_cache_dir = self.model_root.join(".slot-cache");
            if let Err(e) = std::fs::create_dir_all(&slot_cache_dir) {
                eprintln!("[RuntimeManager] Warning: could not create slot cache dir: {}", e);
            } else {
                command.arg("--slot-save-path").arg(&slot_cache_dir);
            }
        } else {
            command
                .arg("--no-cache-prompt")
                .arg("--cache-ram")
                .arg("0");
        }

        // L0.2: single parallel slot â€” coding agent is one user; reserving KV
        // for concurrency only wastes memory and can hurt TTFT.
        command.arg("--parallel").arg(parallel_slots.to_string());
        if use_no_mmap {
            // L0.3: disable mmap on dedicated GPU to avoid page-fault jitter
            // during generation (notable on many CUDA setups).
            command.arg("--no-mmap");
        }

        if num_gpu_layers != 0 {
            let params = self.cached_spawn_params.lock().await;
            if let Some(spawn) = params.as_ref() {
                if let Some(ref gpus) = spawn.available_gpus {
                    for flag in Self::build_gpu_split_flags(gpus) {
                        command.arg(flag);
                    }
                }
                // Clone the registry (it is Arc-based) and release the runtime
                // manager lock before any await calls.
                let maybe_registry = self.cluster_registry.lock().await.clone();
                if let Some(registry) = maybe_registry {
                    let nodes = registry.list_nodes().await;
                    let urls: Vec<String> = nodes.iter().map(|n| n.rpc_addr_with_auth()).collect();
                    for flag in Self::build_cluster_flags(&urls) {
                        command.arg(flag);
                    }
                }
            }
        }

        command
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            command.creation_flags(CREATE_NO_WINDOW);
        }

        // Ensure the llama-server process is terminated if the RuntimeManager
        // is dropped or shut down, so we don't leak GPU memory.
        command.kill_on_drop(true);

        let mut child = command.spawn().map_err(|e| {
            AppError::RuntimeError(format!(
                "Failed to start embedded llama.cpp runtime. Expected binary near '{}': {}",
                self.runtime_root.display(),
                e
            ))
        })?;

        let stderr_tail: Arc<Mutex<VecDeque<String>>> =
            Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL_CAP)));

        if let Some(stderr) = child.stderr.take() {
            let metrics = self.last_metrics.clone();
            let stderr_tail = stderr_tail.clone();
            tokio::spawn(async move {
                let mut reader = tokio::io::BufReader::new(stderr).lines();
                let re_prompt = Regex::new(r"prompt eval time\s*=\s*([\d.]+)\s*ms\s*/\s*(\d+)\s*tokens").unwrap();
                let re_eval = Regex::new(r"eval time\s*=\s*([\d.]+)\s*ms\s*/\s*(\d+)\s*(?:tokens|runs)").unwrap();
                let re_total = Regex::new(r"total time\s*=\s*([\d.]+)\s*ms\s*/\s*(\d+)\s*tokens").unwrap();

                let mut last_prompt: Option<(f64, u32)> = None;
                let mut last_eval: Option<(f64, u32)> = None;

                while let Ok(Some(line)) = reader.next_line().await {
                    {
                        let mut buf = stderr_tail.lock().await;
                        if buf.len() >= STDERR_TAIL_CAP {
                            buf.pop_front();
                        }
                        buf.push_back(line.clone());
                    }
                    if line.contains("Chat format:") {
                        println!("[llama-server] [INFO] {}", line);
                    }
                    eprintln!("[llama-server] {}", line);

                    if let Some(caps) = re_prompt.captures(&line) {
                        let time: f64 = caps[1].parse().unwrap_or(0.0);
                        let tokens: u32 = caps[2].parse().unwrap_or(0);
                        last_prompt = Some((time, tokens));
                    }
                    if let Some(caps) = re_eval.captures(&line) {
                        let time: f64 = caps[1].parse().unwrap_or(0.0);
                        let tokens: u32 = caps[2].parse().unwrap_or(0);
                        last_eval = Some((time, tokens));
                    }
                    if let Some(caps) = re_total.captures(&line) {
                        let total_time: f64 = caps[1].parse().unwrap_or(0.0);
                        let total_tokens: u32 = caps[2].parse().unwrap_or(0);
                        let prompt_ts = last_prompt
                            .filter(|(_, pk)| *pk > 0)
                            .map(|(pt, pk)| pt / pk as f64 * 1000.0)
                            .unwrap_or(0.0);
                        let eval_duration = last_eval.map(|(t, _)| t).unwrap_or(0.0);
                        *metrics.lock().await = Some(InferenceMetrics {
                            prompt_tokens: last_prompt.map(|(_, t)| t).unwrap_or(0),
                            eval_tokens: last_eval.map(|(_, t)| t).unwrap_or(0),
                            total_duration_ms: total_time,
                            tokens_per_second: if total_time > 0.0 { total_tokens as f64 / total_time * 1000.0 } else { 0.0 },
                            prompt_tokens_per_second: prompt_ts,
                            eval_duration_ms: eval_duration,
                        });
                    }
                }
            });
        }

        Ok((child, stderr_tail))
    }

    async fn wait_for_runtime(
        &self,
        child: &mut Child,
        port: u16,
        max_iterations: u32,
        stderr_tail: &Arc<Mutex<VecDeque<String>>>,
    ) -> Result<(), AppError> {
        let url = format!("http://127.0.0.1:{}/v1/models", port);
        let start = std::time::Instant::now();

        for i in 0..max_iterations {
            // Process died during startup â€” surface immediately instead of waiting full timeout
            if let Ok(Some(status)) = child.try_wait() {
                // Give the stderr reader a moment to flush the exit reason.
                tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
                let detail = Self::format_startup_stderr(stderr_tail).await;
                let hint = if detail.to_lowercase().contains("invalid argument") {
                    "The llama-server binary rejected a CLI flag (binary may be newer/older than this app expects)."
                } else if detail.to_lowercase().contains("out of memory")
                    || detail.to_lowercase().contains("failed to allocate")
                    || detail.to_lowercase().contains("insufficient")
                {
                    "Likely cause: insufficient VRAM/RAM for the requested context size or batch."
                } else {
                    "Check llama-server logs above for the exact failure."
                };
                return Err(AppError::RuntimeError(if detail.is_empty() {
                    format!(
                        "llama-server exited during startup (code {:?}). {}",
                        status.code(),
                        hint
                    )
                } else {
                    format!(
                        "llama-server exited during startup (code {:?}). {}: {}",
                        status.code(),
                        hint,
                        detail
                    )
                }));
            }
            match self.client.get(&url).send().await {
                Ok(response) if response.status().is_success() => {
                    eprintln!(
                        "[RuntimeManager] Runtime ready after {} ms",
                        start.elapsed().as_millis()
                    );
                    return Ok(());
                }
                _ => tokio::time::sleep(tokio::time::Duration::from_millis(500)).await,
            }
            // Log progress every ~5 s so users (and we) can see it isn't frozen
            if i > 0 && i % 10 == 0 {
                eprintln!("[RuntimeManager] Still waiting for runtime... ({} ms)", start.elapsed().as_millis());
            }
        }

        Err(AppError::RuntimeError(
            "Embedded llama.cpp runtime did not become ready in time".to_string(),
        ))
    }

    async fn format_startup_stderr(stderr_tail: &Arc<Mutex<VecDeque<String>>>) -> String {
        let buf = stderr_tail.lock().await;
        // Prefer the most relevant error line; fall back to the last few lines.
        let interesting: Vec<&String> = buf
            .iter()
            .filter(|l| {
                let lower = l.to_lowercase();
                lower.contains("error")
                    || lower.contains("invalid argument")
                    || lower.contains("failed")
                    || lower.contains("fatal")
            })
            .collect();
        if let Some(line) = interesting.last() {
            return line.trim().to_string();
        }
        buf.iter()
            .rev()
            .take(3)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ")
    }

    /// Spawn the runtime and wait for it to become ready.
    /// `max_wait_ms` caps how long we poll (e.g. shorter for CPU fallback).
    /// Returns the Child process on success.
    async fn try_spawn(
        &self,
        model_path: &Path,
        options: Option<&ChatOptions>,
        port: u16,
        max_wait_iters: u32,
    ) -> Result<Child, AppError> {
        let (mut child, stderr_tail) =
            self.spawn_runtime_process(model_path, options, port).await?;
        self.wait_for_runtime(&mut child, port, max_wait_iters, &stderr_tail)
            .await?;
        Ok(child)
    }

    fn resolve_server_binary(&self) -> Result<PathBuf, AppError> {
        if let Ok(path) = std::env::var("OPENLLM_LLAMA_SERVER_PATH") {
            let binary = PathBuf::from(path);
            if binary.exists() {
                return Ok(binary);
            }
        }

        let binary_name = if cfg!(target_os = "windows") {
            "llama-server.exe"
        } else {
            "llama-server"
        };

        let candidates = if cfg!(target_os = "windows") {
            self.windows_binary_candidates(binary_name)
        } else {
            self.unix_binary_candidates(binary_name)
        };

        for candidate in &candidates {
            println!("[RuntimeManager] Checking binary candidate: {} -> exists: {}", candidate.display(), candidate.exists());
            if candidate.exists() {
                println!("[RuntimeManager] Found binary at: {}", candidate.display());
                return Ok(candidate.clone());
            }
        }

        Err(AppError::RuntimeError(format!(
            "Could not find a usable llama.cpp server binary. Checked: {}. Put your binaries under '{}'",
            candidates
                .iter()
                .map(|path| format!("'{}'", path.display()))
                .collect::<Vec<_>>()
                .join(", "),
            self.runtime_root.display()
        )))
    }

    /// L2.3: report the llama.cpp server binary version for diagnostics.
    /// Returns the parsed version string, or an error if the binary is missing
    /// or does not report a version.
    pub fn runtime_version(&self) -> Result<String, AppError> {
        let binary = self.resolve_server_binary()?;
        let output = std::process::Command::new(&binary)
            .arg("--version")
            .output()
            .map_err(|e| AppError::RuntimeError(format!("Failed to run {} --version: {e}", binary.display())))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        parse_runtime_version(&stdout)
            .ok_or_else(|| AppError::RuntimeError(format!("Could not parse version from `{} --version`", binary.display())))
    }

    /// Build candidate paths for macOS/Linux. Mirrors the layout used by
    /// `LlamaBinaryManager` (`app_data_dir/llama-binaries/{variant}/llama-server`)
    /// plus the resource and runtime roots so dev mode and production builds
    /// both work. Without this, Mac/Linux installs would download the binary
    /// successfully and then fail to launch it.
    fn unix_binary_candidates(&self, binary_name: &str) -> Vec<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();

        let is_macos = cfg!(target_os = "macos");
        let has_nvidia = Self::has_command("nvidia-smi");
        let has_amd = Self::has_command("rocm-smi");

        // Variant subdirs in priority order based on host hardware.
        let mut variant_dirs: Vec<&'static str> = Vec::new();
        if is_macos {
            variant_dirs.push("metal");
        }
        if has_nvidia {
            variant_dirs.push("cuda-13.1");
            variant_dirs.push("cuda-12.4");
        }
        if has_amd && !is_macos {
            variant_dirs.push("vulkan");
        }
        variant_dirs.push("cpu");

        // 1. app_data_dir/llama-binaries/<variant>/llama-server
        //    (model_root is app_data_dir/models, parent is app_data_dir)
        if let Some(app_dir) = self.model_root.parent().map(PathBuf::from) {
            let binaries_dir = app_dir.join("llama-binaries");
            for variant in &variant_dirs {
                let variant_root = binaries_dir.join(variant);
                candidates.push(variant_root.join(binary_name));
                // Release archives often nest the binary a level or two deeper.
                candidates.extend(Self::find_named_files(&variant_root, binary_name));
            }
            // Flat path for older / manual installs
            candidates.push(binaries_dir.join(binary_name));
        }

        // 2. Runtime root (resource_dir/llama/...)
        let os_dir = if is_macos { "macos" } else { "linux" };
        for variant in &variant_dirs {
            candidates.push(
                self.runtime_root
                    .join(os_dir)
                    .join(variant)
                    .join(binary_name),
            );
            candidates.push(self.runtime_root.join(variant).join(binary_name));
        }
        candidates.push(self.runtime_root.join(binary_name));

        // 3. Source resources (dev mode)
        let source_resource_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("llama");
        for variant in &variant_dirs {
            candidates.push(
                source_resource_root
                    .join(os_dir)
                    .join(variant)
                    .join(binary_name),
            );
        }
        candidates.push(source_resource_root.join(binary_name));

        candidates
    }

    fn windows_binary_candidates(&self, binary_name: &str) -> Vec<PathBuf> {
        let has_nvidia = Self::has_command("nvidia-smi");
        let has_amd = Self::has_windows_amd_gpu();
        let mut candidates = Vec::new();

        // ---- 1. Downloaded binaries directory (app_data_dir/llama-binaries/) ----
        // This is where LlamaBinaryManager downloads binaries to.
        // The model_root is app_data_dir/models, so go up to get app_data_dir.
        let app_data_dir = self.model_root.parent().map(PathBuf::from);
        if let Some(ref app_dir) = app_data_dir {
            let binaries_dir = app_dir.join("llama-binaries");
            if has_nvidia {
                candidates.push(binaries_dir.join("cuda-13.1").join(binary_name));
                candidates.push(binaries_dir.join("cuda-12.4").join(binary_name));
            }
            if has_amd {
                candidates.push(binaries_dir.join("vulkan").join(binary_name));
            }
            candidates.push(binaries_dir.join("cpu").join(binary_name));
            candidates.push(binaries_dir.join("metal").join(binary_name));
            // Fallback: flat path for previously-downloaded binaries
            candidates.push(binaries_dir.join(binary_name));
        }

        // ---- 2. Runtime root (resource_dir/llama/) ----
        if has_nvidia {
            candidates.push(self.runtime_root.join("windows").join("cuda-13.1").join(binary_name));
            candidates.push(self.runtime_root.join("windows").join("cuda-12.4").join(binary_name));
        }
        if has_amd {
            candidates.push(self.runtime_root.join("windows").join("vulkan").join(binary_name));
        }

        candidates.push(self.runtime_root.join("windows").join("cpu").join(binary_name));
        candidates.push(self.runtime_root.join(binary_name));
        candidates.push(self.runtime_root.join("cpu").join(binary_name));

        if has_nvidia {
            candidates.push(self.runtime_root.join("cuda-13.1").join(binary_name));
            candidates.push(self.runtime_root.join("cuda-12.4").join(binary_name));
        }
        if has_amd {
            candidates.push(self.runtime_root.join("vulkan").join(binary_name));
        }

        // ---- 3. Source resources (for dev mode) ----
        let source_resource_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("llama");

        if has_nvidia {
            candidates.push(source_resource_root.join("windows").join("cuda-13.1").join(binary_name));
            candidates.push(source_resource_root.join("windows").join("cuda-12.4").join(binary_name));
        }
        if has_amd {
            candidates.push(source_resource_root.join("windows").join("vulkan").join(binary_name));
        }
        candidates.push(source_resource_root.join("windows").join("cpu").join(binary_name));
        candidates.push(source_resource_root.join(binary_name));

        candidates
    }
}

impl Drop for RuntimeManager {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.try_lock() {
            if let Some(active) = state.as_mut() {
                let _ = active.process.start_kill();
            }
            *state = None;
        }
    }
}

#[derive(Debug, Deserialize)]
struct OpenAiStreamChunk {
    choices: Vec<OpenAiStreamChoice>,
}

#[derive(Debug, Deserialize)]
struct OpenAiStreamChoice {
    delta: Option<OpenAiStreamDelta>,
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAiStreamDelta {
    content: Option<String>,
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default)]
    reasoning: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<ToolCallChunk>>,
}

#[derive(Debug, Deserialize)]
struct ToolCallChunk {
    index: Option<usize>,
    id: Option<String>,
    function: Option<FunctionChunk>,
}

#[derive(Debug, Deserialize)]
struct FunctionChunk {
    name: Option<String>,
    arguments: Option<String>,
}

/// Helper to accumulate streaming tool call chunks into a complete tool call
struct ToolCallAccumulated {
    id: String,
    name: String,
    arguments: String,
}

/// Live tool-call delta emitted to callers as the model streams a tool call.
/// Each field is `Some` only when a new value arrived in that chunk.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolCallDelta {
    pub index: usize,
    pub id: Option<String>,
    pub name: Option<String>,
    pub arguments_delta: Option<String>,
}

fn default_thread_count() -> i32 {
    std::thread::available_parallelism()
        .map(|parallelism| parallelism.get() as i32)
        .unwrap_or(4)
}

impl RuntimeManager {
    /// Resolve `llama-bench` (next to the llama-server binary), honoring
    /// `OPENLLM_LLAMA_BENCH_PATH` and falling back to the same candidate
    /// layout as the server binary.
    fn resolve_bench_binary(&self) -> Result<PathBuf, AppError> {
        if let Ok(path) = std::env::var("OPENLLM_LLAMA_BENCH_PATH") {
            let binary = PathBuf::from(path);
            if binary.exists() {
                return Ok(binary);
            }
        }
        let bench_name = if cfg!(target_os = "windows") {
            "llama-bench.exe"
        } else {
            "llama-bench"
        };
        let candidates = if cfg!(target_os = "windows") {
            self.windows_binary_candidates(bench_name)
        } else {
            self.unix_binary_candidates(bench_name)
        };
        for candidate in &candidates {
            if candidate.exists() {
                return Ok(candidate.clone());
            }
        }
        Err(AppError::RuntimeError(format!(
            "llama-bench not found. Checked candidates under '{}'. Download llama.cpp tools to enable benchmarking.",
            self.runtime_root.display()
        )))
    }

    /// Built-in bench (plan Â§9): run `llama-bench` for prompt-processing and
    /// text-generation throughput on a given model. Returns parsed tok/s plus
    /// the raw output for display.
    pub async fn run_bench(
        &self,
        model: String,
        pp: u32,
        tg: u32,
    ) -> Result<BenchResult, String> {
        if model.trim().is_empty() {
            return Err("model path required for bench".to_string());
        }
        let binary = self
            .resolve_bench_binary()
            .map_err(|e| e.to_string())?;
        let mut cmd = StdCommand::new(&binary);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.args(["-m", &model, "-p", &pp.to_string(), "-n", &tg.to_string()]);
        let output = cmd
            .output()
            .map_err(|e| format!("Failed to run llama-bench: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("llama-bench exited non-zero: {}", stderr.trim()));
        }
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        // llama-bench prints a final summary line; extract tok/s figures.
        let (prompt_tok_s, model_tok_s) = parse_bench_toks(&stdout);
        Ok(BenchResult {
            model,
            pp,
            tg,
            prompt_tok_s,
            model_tok_s,
            raw: stdout,
        })
    }

    /// Recursively collect files named `binary_name` under `root`.
    fn find_named_files(root: &Path, binary_name: &str) -> Vec<PathBuf> {
        let mut found = Vec::new();
        Self::collect_named_files(root, binary_name, &mut found);
        found
    }

    fn collect_named_files(root: &Path, binary_name: &str, found: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(root) else {
            return;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if path.file_name().and_then(|name| name.to_str()) == Some(binary_name) && path.is_file() {
                found.push(path);
                continue;
            }
            if path.is_dir() {
                Self::collect_named_files(&path, binary_name, found);
            }
        }
    }

    fn has_command(command: &str) -> bool {
        let mut cmd = StdCommand::new(command);
        cmd.arg("--version");
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn has_windows_amd_gpu() -> bool {
        if !cfg!(target_os = "windows") {
            return false;
        }

        let mut cmd = StdCommand::new("wmic");
        cmd.args(["path", "win32_VideoController", "get", "name"]);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let output = cmd.output();

        match output {
            Ok(output) if output.status.success() => {
                let text = String::from_utf8_lossy(&output.stdout).to_lowercase();
                text.contains("amd") || text.contains("radeon")
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{GpuBackend, HardwareInfo};
    use crate::team_host::{InferenceBackend, SharedInferenceEndpoint};
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn sample_endpoint() -> SharedInferenceEndpoint {
        SharedInferenceEndpoint {
            id: "ep-1".to_string(),
            backend: InferenceBackend::Vllm,
            name: "shared-vllm".to_string(),
            base_url: "http://vllm-host:8000".to_string(),
            model: "meta-llama/Llama-3.1-8B-Instruct".to_string(),
            api_key: Some("secret-key".to_string()),
            health_url: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[tokio::test]
    async fn enforce_model_host_routes_to_shared_host() {
        let dir = tempdir().unwrap();
        let manager = RuntimeManager::new(
            dir.path().join("models"),
            dir.path().join("runtime"),
            dir.path().join("db"),
            None,
        );
        assert!(!manager.has_remote_host().await);
        manager.apply_team_enforcement(TeamEnforcementConfig {
            force_local_only: false,
            enforce_shared_model_host: true,
            shared_model_host_url: Some("http://shared-host:9876".to_string()),
            allowed_models: None,
            blocked_cloud_providers: None,
            endpoint_id: None,
            endpoint: None,
            updated_at: 0,
        }).await.unwrap();
        assert!(manager.has_remote_host().await);
    }

    #[tokio::test]
    async fn enforce_model_host_local_only_clears_host() {
        let dir = tempdir().unwrap();
        let manager = RuntimeManager::new(
            dir.path().join("models"),
            dir.path().join("runtime"),
            dir.path().join("db"),
            None,
        );
        manager.set_remote_host(Some("http://old-host:1234".to_string()), None).await;
        assert!(manager.has_remote_host().await);
        manager.apply_team_enforcement(TeamEnforcementConfig {
            force_local_only: true,
            enforce_shared_model_host: false,
            shared_model_host_url: None,
            allowed_models: None,
            blocked_cloud_providers: None,
            endpoint_id: None,
            endpoint: None,
            updated_at: 0,
        }).await.unwrap();
        assert!(!manager.has_remote_host().await);
    }

    #[tokio::test]
    async fn enforce_model_host_prefers_embedded_endpoint() {
        let dir = tempdir().unwrap();
        let manager = RuntimeManager::new(
            dir.path().join("models"),
            dir.path().join("runtime"),
            dir.path().join("db"),
            None,
        );
        let ep = sample_endpoint();
        manager.apply_team_enforcement(TeamEnforcementConfig {
            force_local_only: false,
            enforce_shared_model_host: true,
            shared_model_host_url: Some("http://legacy-host:9876".to_string()),
            allowed_models: None,
            blocked_cloud_providers: None,
            endpoint_id: None,
            endpoint: Some(ep.clone()),
            updated_at: 0,
        }).await.unwrap();
        assert!(manager.has_remote_host().await);
        let stored = manager.inference_endpoint().await.unwrap();
        assert_eq!(stored.base_url, ep.base_url);
        assert_eq!(stored.model, ep.model);
        assert_eq!(stored.api_key, ep.api_key);
    }

    #[tokio::test]
    async fn set_remote_host_clears_inference_endpoint() {
        let dir = tempdir().unwrap();
        let manager = RuntimeManager::new(
            dir.path().join("models"),
            dir.path().join("runtime"),
            dir.path().join("db"),
            None,
        );
        manager.set_inference_endpoint(Some(sample_endpoint())).await;
        assert!(manager.inference_endpoint().await.is_some());
        manager.set_remote_host(Some("http://manual-host:1234".to_string()), Some("tok".to_string())).await;
        assert!(manager.inference_endpoint().await.is_none());
    }

    #[tokio::test]
    async fn shared_endpoint_routing_sets_model_and_key() {
        let dir = tempfile::tempdir().unwrap();
        let manager = RuntimeManager::new(
            dir.path().join("models"),
            dir.path().join("runtime"),
            dir.path().join("db"),
            None,
        );

        let ep = crate::team_host::SharedInferenceEndpoint {
            id: "ep-1".to_string(),
            backend: crate::team_host::InferenceBackend::Vllm,
            name: "vLLM".to_string(),
            base_url: "http://localhost:8000/v1".to_string(),
            model: "team-model".to_string(),
            api_key: Some("sk-secret".to_string()),
            health_url: None,
            created_at: 1,
            updated_at: 2,
        };

        manager.set_inference_endpoint(Some(ep.clone())).await;
        let fetched = manager.inference_endpoint().await.unwrap();
        assert_eq!(fetched.model, "team-model");
        assert_eq!(fetched.api_key, Some("sk-secret".to_string()));

        manager.apply_team_enforcement(crate::team_host::TeamEnforcementConfig {
            force_local_only: false,
            enforce_shared_model_host: true,
            shared_model_host_url: None,
            allowed_models: None,
            blocked_cloud_providers: None,
            endpoint_id: Some("ep-1".to_string()),
            endpoint: Some(ep),
            updated_at: 3,
        }).await.unwrap();

        assert!(manager.has_remote_host().await);
        let endpoint = manager.inference_endpoint().await.unwrap();
        assert_eq!(endpoint.base_url, "http://localhost:8000/v1");
    }

    #[tokio::test]
    async fn shared_endpoint_cleared_by_force_local_only() {
        let dir = tempfile::tempdir().unwrap();
        let manager = RuntimeManager::new(
            dir.path().join("models"),
            dir.path().join("runtime"),
            dir.path().join("db"),
            None,
        );

        manager.apply_team_enforcement(crate::team_host::TeamEnforcementConfig {
            force_local_only: false,
            enforce_shared_model_host: true,
            shared_model_host_url: Some("http://host:1234".to_string()),
            allowed_models: None,
            blocked_cloud_providers: None,
            endpoint_id: None,
            endpoint: None,
            updated_at: 1,
        }).await.unwrap();
        assert!(manager.has_remote_host().await);

        manager.apply_team_enforcement(crate::team_host::TeamEnforcementConfig {
            force_local_only: true,
            enforce_shared_model_host: false,
            shared_model_host_url: None,
            allowed_models: None,
            blocked_cloud_providers: None,
            endpoint_id: None,
            endpoint: None,
            updated_at: 2,
        }).await.unwrap();
        assert!(!manager.has_remote_host().await);
        assert!(manager.inference_endpoint().await.is_none());
    }

    #[test]
    fn spawn_runtime_uses_tensor_split_for_multiple_gpus() {
        let gpus = vec![
            GpuDevice {
                name: "NVIDIA GeForce RTX 4090".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 24.0,
                vram_total_gb: 24.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: "GPU-0".to_string(),
            },
            GpuDevice {
                name: "NVIDIA GeForce RTX 3090".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 12.0,
                vram_total_gb: 12.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: "GPU-1".to_string(),
            },
        ];

        let hardware = HardwareInfo {
            gpu_name: "NVIDIA GeForce RTX 4090".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 24.0,
            ram_gb: 64.0,
            cpu_cores: 16,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: Some(false),
            selected_gpu_name: Some("NVIDIA GeForce RTX 4090".to_string()),
            available_gpus: Some(gpus),
        };

        let flags = RuntimeManager::build_gpu_split_flags(hardware.available_gpus.as_deref().unwrap());

        // Homogeneous NVIDIA multi-GPU gets real tensor parallelism (compute scales).
        let mode_idx = flags.iter().position(|a| a == "--split-mode").unwrap();
        assert_eq!(flags[mode_idx + 1], "tensor");
        assert!(flags.contains(&"--tensor-split".to_string()));
        assert!(flags.contains(&"--main-gpu".to_string()));

        let split_idx = flags.iter().position(|a| a == "--tensor-split").unwrap();
        assert_eq!(flags[split_idx + 1], "1.000000,0.500000");

        let main_idx = flags.iter().position(|a| a == "--main-gpu").unwrap();
        assert_eq!(flags[main_idx + 1], "0");
    }

    #[test]
    fn spawn_runtime_keeps_layer_split_for_mixed_vendors() {
        let gpus = vec![
            GpuDevice {
                name: "NVIDIA GeForce RTX 4090".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 24.0,
                vram_total_gb: 24.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: "GPU-0".to_string(),
            },
            GpuDevice {
                name: "AMD Radeon RX 7900 XTX".to_string(),
                backend: GpuBackend::Amd,
                vram_gb: 24.0,
                vram_total_gb: 24.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: "GPU-1".to_string(),
            },
        ];

        let flags = RuntimeManager::build_gpu_split_flags(&gpus);
        let mode_idx = flags.iter().position(|a| a == "--split-mode").unwrap();
        // Mixed vendors: pipeline split isolates the cards instead of forcing
        // synchronized tensor ops across drivers.
        assert_eq!(flags[mode_idx + 1], "layer");
    }

    #[test]
    fn runtime_includes_rpc_endpoints_when_workers_present() {
        let urls = vec![
            "192.168.1.10:50052".to_string(),
            "192.168.1.11:50052".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        // llama.cpp expects a single `--rpc` flag with comma-separated endpoints.
        assert_eq!(
            flags,
            vec![
                "--rpc".to_string(),
                "192.168.1.10:50052,192.168.1.11:50052".to_string(),
            ]
        );
    }

    #[test]
    fn build_cluster_flags_strips_token_prefix() {
        let urls = vec![
            "abc123@192.168.1.10:50052".to_string(),
            "def456@192.168.1.11:50052".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert_eq!(
            flags,
            vec![
                "--rpc".to_string(),
                "192.168.1.10:50052,192.168.1.11:50052".to_string(),
            ]
        );
    }

    #[test]
    fn build_cluster_flags_filters_local_urls() {
        let urls = vec![
            "local://gpu0".to_string(),
            "192.168.1.11:50052".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert_eq!(
            flags,
            vec!["--rpc".to_string(), "192.168.1.11:50052".to_string()]
        );
    }

    #[test]
    fn parses_version_from_prefix() {
        assert_eq!(
            parse_runtime_version("version: 1.2.3 (or equivalently commit abc123)"),
            Some("1.2.3".to_string())
        );
    }

    #[test]
    fn parses_version_fallback_token() {
        assert_eq!(
            parse_runtime_version("build: b4567 llama.cpp"),
            Some("b4567".to_string())
        );
    }

    #[test]
    fn returns_none_when_unknown() {
        assert_eq!(parse_runtime_version("no version here"), None);
    }

    #[tokio::test]
    async fn stopping_one_request_does_not_cancel_another() {
        let manager = RuntimeManager::new(
            PathBuf::new(),
            PathBuf::new(),
            PathBuf::new(),
            None,
        );
        let first = manager
            .begin_generation("model", Some("first".to_string()))
            .unwrap();
        let second = manager
            .begin_generation("model", Some("second".to_string()))
            .unwrap();

        manager
            .stop_generation(Some("first".to_string()))
            .await
            .unwrap();

        assert!(first.token().is_cancelled());
        assert!(!second.token().is_cancelled());
    }

    #[tokio::test]
    async fn an_old_request_cannot_remove_a_new_request_with_the_same_id() {
        let manager = RuntimeManager::new(
            PathBuf::new(),
            PathBuf::new(),
            PathBuf::new(),
            None,
        );
        let old = manager
            .begin_generation("model", Some("reused".to_string()))
            .unwrap();
        manager
            .stop_generation(Some("reused".to_string()))
            .await
            .unwrap();
        let current = manager
            .begin_generation("model", Some("reused".to_string()))
            .unwrap();

        drop(old);
        manager
            .stop_generation(Some("reused".to_string()))
            .await
            .unwrap();

        assert!(current.token().is_cancelled());
    }
}
