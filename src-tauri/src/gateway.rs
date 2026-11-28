//! Private OpenAI-compatible inference gateway support.
//!
//! This module owns the wire-level request/response types, per-client API key
//! authentication, rate limiting, model discovery and the inference backend
//! abstraction used by `team_host::chat_completions`.
//!
//! Backend selection:
//!   * `Auto` (default) resolves a configured shared inference endpoint from
//!     the DB, or an already-running local llama-server on port 12434, so the
//!     gateway is functional without any extra app wiring.
//!   * `Runtime(Arc<RuntimeManager>)` proxies into the app's real
//!     `RuntimeManager::stream_chat_completion` (attach it with
//!     `TeamHost::attach_runtime_manager`).
//!   * `Unavailable` returns a well-formed 501 JSON error.

use crate::local_runtime::{RuntimeManager, ToolCallDelta};
use crate::model_store;
use crate::models::{ChatCompletionResult, ChatMessage, ChatOptions, InferenceMetrics, ToolCallFunction, ToolCallResult};
use crate::team_host::open_native_connection;
use futures_util::StreamExt;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;
use tokio::sync::mpsc;

/// The deprecated shared team token is accepted by the gateway only when this
/// variable is explicitly set to `1`/`true`. Default: OFF.
const LEGACY_TOKEN_OPT_IN_VAR: &str = "OPENLLM_LEGACY_GATEWAY_TOKEN";

/// Whether backwards-compatible shared-token auth is enabled.
pub fn legacy_token_enabled() -> bool {
    std::env::var(LEGACY_TOKEN_OPT_IN_VAR)
        .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

/// Schema for per-client API keys. Kept here as the single source of truth so
/// both the SQL migration and the defensive startup schema use it.
pub const GATEWAY_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS gateway_client_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT '[\"inference:chat\",\"models:read\"]',
    token_budget INTEGER,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    rate_limit_per_min INTEGER,
    created_at TEXT NOT NULL,
    revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_hash ON gateway_client_keys(key_hash);
CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_active ON gateway_client_keys(revoked_at);
";

pub fn ensure_gateway_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(GATEWAY_SCHEMA_SQL)
        .map_err(|e| format!("Gateway schema error: {e}"))
}

/// A raw OpenAI-compatible chat completion request as accepted by the gateway.
#[derive(Debug, Clone, Deserialize)]
pub struct ChatCompletionRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub stream: bool,
    pub temperature: Option<f32>,
    pub max_tokens: Option<i64>,
    pub tools: Option<serde_json::Value>,
}

/// An internal, backend-agnostic representation of a completion request.
#[derive(Debug, Clone)]
pub struct GatewayRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub options: Option<ChatOptions>,
    pub tools: Option<serde_json::Value>,
    pub request_id: Option<String>,
    /// Authenticated per-client key id from the team-host auth middleware.
    /// `None` for the deprecated shared token (which is a principal, not a
    /// per-client key) and for callers that have no authenticated key. It is
    /// recorded on the signed routing receipt so an assessor can answer
    /// "which key made this call" without guessing.
    pub gateway_key_id: Option<String>,
}

/// Events emitted by an inference backend while a completion is in flight.
#[derive(Debug)]
pub enum GatewayEvent {
    Token(String),
    ToolDelta(ToolCallDelta),
    Done(Box<ChatCompletionResult>),
    Error(String),
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    Invalid,
    Revoked,
}

/// Authenticated principal derived from a per-client key (or the deprecated
/// shared team token). Inserted into request extensions by the auth middleware.
#[derive(Debug, Clone)]
pub struct GatewayAuth {
    pub id: String,
    pub name: String,
    pub scopes: Vec<String>,
    pub token_budget: Option<i64>,
    pub tokens_used: i64,
    pub rate_limit_per_min: Option<i64>,
    /// True when the legacy shared UUID token was used instead of a client key.
    pub via_legacy_token: bool,
}

impl GatewayAuth {
    pub fn has_scope(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == "*" || s == scope)
    }

    pub fn has_any_scope(&self, scopes: &[&str]) -> bool {
        scopes.iter().any(|s| self.has_scope(s))
    }

    fn legacy() -> Self {
        Self {
            id: "legacy-shared-token".to_string(),
            name: "legacy shared token".to_string(),
            // Least privilege: the fallback token may discover models, never
            // spend inference budget. Issue a per-client key for chat.
            scopes: vec!["models:read".to_string()],
            token_budget: None,
            tokens_used: 0,
            rate_limit_per_min: None,
            via_legacy_token: true,
        }
    }
}

/// Hash a raw API key. Raw keys are shown exactly once at creation time; only
/// this digest is persisted.
pub fn hash_api_key(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
}

/// Conservative token estimate used for budget reservation and for HTTP
/// backends that do not report their own usage (~4 characters per token).
pub fn estimate_tokens(text: &str) -> i64 {
    ((text.len() as f64) / 4.0).ceil() as i64
}

/// Constant-time comparison of two secrets. Hashing both inputs to a fixed
/// length first means neither the contents nor the length of the token affects
/// the number of compared bytes, and the XOR/OR loop has no early exit.
pub fn constant_time_secret_eq(a: &str, b: &str) -> bool {
    let left = Sha256::digest(a.as_bytes());
    let right = Sha256::digest(b.as_bytes());
    let mut diff = 0u8;
    for (x, y) in left.iter().zip(right.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Resolve a Bearer token against the gateway key table. The shared team token
/// remains accepted as a deprecated fallback.
pub fn authenticate_key(
    conn: &Connection,
    raw: &str,
    legacy_token: &str,
) -> Result<GatewayAuth, AuthError> {
    if raw.is_empty() {
        return Err(AuthError::Invalid);
    }

    let digest = hash_api_key(raw);
    let row = conn
        .query_row(
            "SELECT id, name, scopes, token_budget, tokens_used, rate_limit_per_min, revoked_at
             FROM gateway_client_keys WHERE key_hash = ?1",
            params![digest],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            },
        )
        .ok();

    if let Some((id, name, scopes, token_budget, tokens_used, rate_limit_per_min, revoked_at)) = row {
        if revoked_at.is_some() {
            return Err(AuthError::Revoked);
        }
        let scopes = serde_json::from_str::<Vec<String>>(&scopes).unwrap_or_default();
        return Ok(GatewayAuth {
            id,
            name,
            scopes,
            token_budget,
            tokens_used,
            rate_limit_per_min,
            via_legacy_token: false,
        });
    }

    // Deprecated shared token: opt-in only, never echoed to logs, and compared
    // in constant time so a timing probe cannot recover the token byte by byte.
    if legacy_token_enabled()
        && !legacy_token.is_empty()
        && constant_time_secret_eq(raw, legacy_token)
    {
        return Ok(GatewayAuth::legacy());
    }

    Err(AuthError::Invalid)
}

/// Atomically reserve `amount` tokens against a key's budget in a single
/// conditional UPDATE. The budget check and the increment happen in one SQL
/// statement, so concurrent requests cannot both pass using a stale
/// `tokens_used` value read during authentication.
pub fn reserve_gateway_tokens(
    db_path: &Path,
    key_id: &str,
    amount: i64,
) -> Result<(), String> {
    // The deprecated legacy token has no per-key budget row.
    if key_id == "legacy-shared-token" {
        return Ok(());
    }
    let reserve = amount.max(0);
    let conn = open_native_connection(db_path).map_err(|error| format!("DB error: {error}"))?;
    let changed = conn
        .execute(
            "UPDATE gateway_client_keys
                SET tokens_used = tokens_used + ?1
              WHERE id = ?2
                AND revoked_at IS NULL
                AND (token_budget IS NULL OR token_budget <= 0
                     OR tokens_used + ?1 <= token_budget)",
            params![reserve, key_id],
        )
        .map_err(|error| format!("DB error: {error}"))?;
    if changed == 1 {
        Ok(())
    } else {
        Err("budget_exceeded".to_string())
    }
}

/// Settle a reserved amount down to the actual token usage after inference.
/// The counter is clamped at zero, so releasing a reservation can never make
/// `tokens_used` negative.
pub fn settle_gateway_tokens(db_path: &Path, key_id: &str, reserved: i64, actual: i64) {
    if key_id == "legacy-shared-token" {
        return;
    }
    let delta = actual - reserved.max(0);
    if delta == 0 {
        return;
    }
    if let Ok(conn) = open_native_connection(db_path) {
        let _ = conn.execute(
            "UPDATE gateway_client_keys SET tokens_used = MAX(0, tokens_used + ?1) WHERE id = ?2",
            params![delta, key_id],
        );
    }
}

/// Simple per-key sliding-window limiter (one minute window). In-process by
/// design: the gateway itself is per-host, so no shared store is required.
#[derive(Debug, Clone, Default)]
pub struct RateLimiter {
    hits: Arc<Mutex<HashMap<String, Vec<Instant>>>>,
}

/// Upper bound on tracked keys. Without it, a client rotating keys could grow
/// the map without limit; idle entries are evicted eagerly below.
const MAX_TRACKED_RATE_KEYS: usize = 10_000;

impl RateLimiter {
    /// Returns `true` when the request is within the per-minute quota.
    pub fn check(&self, key: &str, limit: i64) -> bool {
        if limit <= 0 {
            return true;
        }
        let now = Instant::now();
        let cutoff = now - Duration::from_secs(60);
        let mut map = self.hits.lock().unwrap_or_else(|p| p.into_inner());

        // Idle-key eviction: drop keys with no hits left in the window, and cap
        // the map by evicting the stalest key when a new key arrives.
        map.retain(|_, hits| {
            hits.retain(|t| *t > cutoff);
            !hits.is_empty()
        });
        if map.len() >= MAX_TRACKED_RATE_KEYS && !map.contains_key(key) {
            if let Some(victim) = map
                .iter()
                .min_by_key(|(_, hits)| hits.last().copied().unwrap_or(now))
                .map(|(victim, _)| victim.clone())
            {
                map.remove(&victim);
            }
        }

        let entry = map.entry(key.to_string()).or_default();
        if entry.len() as i64 >= limit {
            return false;
        }
        entry.push(now);
        true
    }

    /// Number of keys currently retained (for idle-eviction tests/observability).
    pub fn tracked_keys(&self) -> usize {
        self.hits
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .len()
    }
}

// ---------------------------------------------------------------------------
// Model discovery
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct OpenAiModel {
    pub id: String,
    pub object: String,
    pub created: i64,
    pub owned_by: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenAiModelList {
    pub object: String,
    pub data: Vec<OpenAiModel>,
}

fn resolve_model_root(db_path: &Path) -> PathBuf {
    if let Ok(conn) = open_native_connection(db_path) {
        if let Ok(Some(path)) = conn.query_row(
            "SELECT model_download_path FROM optimization_settings WHERE id = 1",
            [],
            |r| r.get::<_, Option<String>>(0),
        ) {
            let p = PathBuf::from(path);
            if p.is_dir() {
                return p;
            }
        }
    }
    db_path
        .parent()
        .map(|p| p.join("models"))
        .unwrap_or_else(|| PathBuf::from("models"))
}

/// Installed local models plus the configured shared inference endpoint model.
pub fn list_gateway_models(db_path: &Path) -> Vec<OpenAiModel> {
    let created = chrono::Utc::now().timestamp();
    let mut models = Vec::new();
    let mut seen = HashSet::new();

    if let Ok(installed) = model_store::list_installed_models(&resolve_model_root(db_path)) {
        for m in installed {
            if seen.insert(m.name.clone()) {
                models.push(OpenAiModel {
                    id: m.name,
                    object: "model".to_string(),
                    created,
                    owned_by: m.source.unwrap_or_else(|| "local".to_string()),
                });
            }
        }
    }

    if let Ok(conn) = open_native_connection(db_path) {
        let configured_id: Option<String> = conn
            .query_row(
                "SELECT value FROM enterprise_config WHERE key = 'team_config' ORDER BY applied_at DESC LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok())
            .and_then(|v| {
                v.get("endpoint_id")
                    .and_then(|x| x.as_str())
                    .map(str::to_string)
            });

        let mut endpoints = Vec::new();
        if let Some(id) = configured_id {
            if let Ok(Some(ep)) = crate::team_host::get_shared_inference_endpoint(&conn, &id) {
                endpoints.push(ep);
            }
        }
        if let Ok(all) = crate::team_host::list_shared_inference_endpoints(&conn) {
            endpoints.extend(all);
        }

        for ep in endpoints {
            if seen.insert(ep.model.clone()) {
                models.push(OpenAiModel {
                    id: ep.model,
                    object: "model".to_string(),
                    created,
                    owned_by: match ep.backend {
                        crate::team_host::InferenceBackend::Vllm => "shared-vllm".to_string(),
                        crate::team_host::InferenceBackend::Sglang => "shared-sglang".to_string(),
                        crate::team_host::InferenceBackend::LlamaCpp => "shared-llamacpp".to_string(),
                    },
                });
            }
        }
    }

    models
}

// ---------------------------------------------------------------------------
// Inference backend abstraction
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub enum InferenceBackend {
    /// Resolve from DB configuration / an already-running local runtime.
    Auto,
    /// Explicitly unavailable — produces a well-formed 501 response.
    Unavailable,
    /// Proxy into the app's real RuntimeManager.
    Runtime(Arc<RuntimeManager>),
    /// Proxy via the managed `AppHandle`. Resolving `State<RuntimeManager>`
    /// per request means the gateway shares the exact runtime instance used
    /// by the rest of the app (no duplicate llama-server process), while
    /// avoiding a second managed `Arc<RuntimeManager>` that would break the
    /// existing `State<RuntimeManager>` command signatures.
    AppRuntime(tauri::AppHandle),
    /// Proxy straight to an OpenAI-compatible HTTP endpoint.
    Http {
        base_url: String,
        api_key: Option<String>,
    },
}

impl Default for InferenceBackend {
    fn default() -> Self {
        InferenceBackend::Auto
    }
}

/// Build a backend backed by the app's RuntimeManager (for coordinator wiring).
pub fn runtime_backend(manager: Arc<RuntimeManager>) -> InferenceBackend {
    InferenceBackend::Runtime(manager)
}

fn chat_url(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if base.ends_with("/v1/chat/completions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

/// Does this endpoint stay on the local machine? On-device inference is not
/// egress; everything else is gated by the egress policy.
fn is_loopback_endpoint(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_ascii_lowercase))
        .map(|host| matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0"))
        .unwrap_or(false)
}

/// Gate an upstream gateway call. Loopback endpoints are local by definition;
/// all other destinations must pass the enforced egress policy.
fn egress_gate(target: &str) -> Result<(), crate::error::AppError> {
    if is_loopback_endpoint(target) {
        return Ok(());
    }
    crate::egress::ensure_egress_allowed(target)
}

/// Classify + enforce the routing policy for a gateway chat request. The
/// decision (allow or deny) is recorded as a signed `routing_decision` receipt.
fn enforce_chat_routing(
    req: &GatewayRequest,
    db_path: &Path,
    provider_data_class: &str,
) -> Result<(), crate::error::AppError> {
    let text = req
        .messages
        .iter()
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    // `request_id` is minted server-side by the team host, so it is a valid
    // shared correlation id. `gateway_key_id` is supplied by the authenticated
    // principal in team_host.rs; when it is absent the receipt records it in
    // `identity_omitted` rather than guessing a key. Session/conversation ids
    // are not available at this layer and remain omitted truthfully.
    crate::classification::enforce_model_call_routing_with_identity(
        Some(db_path),
        &text,
        provider_data_class,
        "gateway",
        crate::classification::RoutingIdentity {
            model_id: Some(&req.model),
            correlation_id: req.request_id.as_deref(),
            gateway_key_id: req.gateway_key_id.as_deref(),
            ..Default::default()
        },
    )
    .map(|_| ())
}

impl InferenceBackend {
    /// Resolve `Auto` into a concrete backend for this request.
    async fn resolve(&self, db_path: &Path) -> InferenceBackend {
        match self {
            InferenceBackend::Auto => {
                if let Some(ep) = configured_endpoint(db_path) {
                    InferenceBackend::Http {
                        base_url: ep.base_url,
                        api_key: ep.api_key,
                    }
                } else if local_runtime_reachable().await {
                    InferenceBackend::Http {
                        base_url: "http://127.0.0.1:12434".to_string(),
                        api_key: None,
                    }
                } else {
                    InferenceBackend::Unavailable
                }
            }
            other => other.clone(),
        }
    }

    /// Start a completion. Emits token/tool events on the returned channel and
    /// finishes with exactly one `Done` or `Error` event.
    pub async fn start_completion(
        &self,
        req: GatewayRequest,
        db_path: PathBuf,
    ) -> mpsc::UnboundedReceiver<GatewayEvent> {
        let (tx, rx) = mpsc::unbounded_channel();
        let backend = self.resolve(&db_path).await;

        // Enforce "Data Never Crosses" before any backend call. The chosen
        // backend decides whether this request would leave the device.
        let provider_class = match &backend {
            InferenceBackend::Http { base_url, .. } => {
                if is_loopback_endpoint(base_url) { "local" } else { "cloud" }
            }
            // `Auto` is always resolved above; it stays local for the gate.
            InferenceBackend::Auto
            | InferenceBackend::Runtime(_)
            | InferenceBackend::AppRuntime(_)
            | InferenceBackend::Unavailable => "local",
        };
        if let Err(error) = enforce_chat_routing(&req, &db_path, provider_class) {
            let _ = tx.send(GatewayEvent::Error(error.to_string()));
            return rx;
        }

        match backend {
            InferenceBackend::Unavailable => {
                let _ = tx.send(GatewayEvent::Error(
                    "No inference backend is available. Configure a shared inference endpoint, \
                     load a local model, or attach the app RuntimeManager to the team host."
                        .to_string(),
                ));
            }
            InferenceBackend::Runtime(manager) => {
                tokio::spawn(async move {
                    stream_runtime_completion(&manager, req, tx).await;
                });
            }
            InferenceBackend::AppRuntime(app) => {
                tokio::spawn(async move {
                    let state = app.state::<RuntimeManager>();
                    stream_runtime_completion(state.inner(), req, tx).await;
                });
            }
            InferenceBackend::Http { base_url, api_key } => {
                tokio::spawn(async move {
                    if let Err(e) = proxy_openai_stream(&base_url, api_key.as_deref(), req, tx.clone()).await {
                        let _ = tx.send(GatewayEvent::Error(e));
                    }
                });
            }
            InferenceBackend::Auto => unreachable!("Auto is resolved above"),
        }

        rx
    }
}

/// Drive a completion through the supplied runtime, emitting exactly one final
/// `Done` or `Error` event. Shared by the `Runtime` and `AppRuntime` backends.
async fn stream_runtime_completion(
    manager: &RuntimeManager,
    req: GatewayRequest,
    tx: mpsc::UnboundedSender<GatewayEvent>,
) {
    let tx_tokens = tx.clone();
    let result = manager
        .stream_chat_completion(
            &req.model,
            &req.messages,
            req.options.as_ref(),
            req.tools.as_ref(),
            false,
            req.request_id,
            |token| {
                let _ = tx_tokens.send(GatewayEvent::Token(token));
                Ok(())
            },
            |delta| {
                let _ = tx_tokens.send(GatewayEvent::ToolDelta(delta));
                Ok(())
            },
        )
        .await;
    match result {
        Ok(completion) => {
            let _ = tx.send(GatewayEvent::Done(Box::new(completion)));
        }
        Err(e) => {
            let _ = tx.send(GatewayEvent::Error(e.to_string()));
        }
    }
}

fn configured_endpoint(db_path: &Path) -> Option<crate::team_host::SharedInferenceEndpoint> {
    let conn = open_native_connection(db_path).ok()?;
    let endpoint_id: String = conn
        .query_row(
            "SELECT value FROM enterprise_config WHERE key = 'team_config' ORDER BY applied_at DESC LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok())
        .and_then(|v| {
            v.get("endpoint_id")
                .and_then(|x| x.as_str())
                .map(str::to_string)
        })?;
    crate::team_host::get_shared_inference_endpoint(&conn, &endpoint_id).ok().flatten()
}

async fn local_runtime_reachable() -> bool {
    let probe_url = "http://127.0.0.1:12434/v1/models";
    if egress_gate(probe_url).is_err() {
        return false;
    }
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(400))
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    client
        .get(probe_url)
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

/// Proxy an OpenAI-compatible streaming completion into `GatewayEvent`s.
async fn proxy_openai_stream(
    base_url: &str,
    api_key: Option<&str>,
    req: GatewayRequest,
    tx: mpsc::UnboundedSender<GatewayEvent>,
) -> Result<(), String> {
    let prompt_estimate: i64 = req
        .messages
        .iter()
        .map(|message| estimate_tokens(&message.content))
        .sum();
    let mut body = serde_json::json!({
        "model": req.model,
        "messages": req.messages,
        "stream": true,
    });
    if let Some(temp) = req.options.as_ref().and_then(|o| o.temperature) {
        body["temperature"] = serde_json::json!(temp);
    }
    if let Some(max) = req.options.as_ref().and_then(|o| o.num_predict) {
        if max > 0 {
            body["max_tokens"] = serde_json::json!(max);
        }
    }
    if let Some(tools) = req.tools.as_ref() {
        body["tools"] = tools.clone();
        body["tool_choice"] = serde_json::json!("auto");
    }

    let upstream = chat_url(base_url);
    egress_gate(&upstream).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to build upstream HTTP client: {e}"))?;
    let mut builder = client.post(&upstream).json(&body);
    if let Some(key) = api_key {
        builder = builder.bearer_auth(key);
    }

    let response = builder
        .send()
        .await
        .map_err(|e| format!("Upstream request failed: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        return Err(format!("Upstream returned {status}: {text}"));
    }

    let mut pending = String::new();
    let mut content = String::new();
    let mut finish_reason: Option<String> = None;
    let mut tool_acc: HashMap<usize, (String, String, String)> = HashMap::new();
    // Some OpenAI-compatible backends emit a final usage chunk. Prefer those
    // exact counters; otherwise fall back to a conservative local estimate so
    // HTTP-backend completions still record usage against the key's budget.
    let mut reported_usage: Option<(u32, u32)> = None;
    let mut stream = response.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Upstream stream error: {e}"))?;
        pending.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(idx) = pending.find('\n') {
            let line = pending[..idx].trim().to_string();
            pending = pending[idx + 1..].to_string();
            if !line.starts_with("data:") {
                continue;
            }
            let payload = line.trim_start_matches("data:").trim();
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            let value: serde_json::Value = match serde_json::from_str(payload) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if let Some(usage) = value.get("usage") {
                let prompt = usage.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let completion = usage
                    .get("completion_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                reported_usage = Some((prompt as u32, completion as u32));
            }
            let Some(choice) = value.get("choices").and_then(|c| c.get(0)) else {
                continue;
            };
            if let Some(fr) = choice.get("finish_reason").and_then(|v| v.as_str()) {
                finish_reason = Some(fr.to_string());
            }
            let Some(delta) = choice.get("delta") else { continue };

            if let Some(text) = delta.get("content").and_then(|v| v.as_str()) {
                if !text.is_empty() {
                    content.push_str(text);
                    let _ = tx.send(GatewayEvent::Token(text.to_string()));
                }
            }
            if let Some(tool_deltas) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                for tc in tool_deltas {
                    let index = tc.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                    let id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let func = tc.get("function");
                    let name = func.and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                    let args = func
                        .and_then(|f| f.get("arguments"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let entry = tool_acc.entry(index).or_default();
                    if !id.is_empty() {
                        entry.0 = id.to_string();
                    }
                    if !name.is_empty() {
                        entry.1 = name.to_string();
                    }
                    entry.2.push_str(args);
                    let _ = tx.send(GatewayEvent::ToolDelta(ToolCallDelta {
                        index,
                        id: if id.is_empty() { None } else { Some(id.to_string()) },
                        name: if name.is_empty() { None } else { Some(name.to_string()) },
                        arguments_delta: if args.is_empty() {
                            None
                        } else {
                            Some(args.to_string())
                        },
                    }));
                }
            }
        }
    }

    let mut tool_calls = Vec::new();
    let mut indices: Vec<usize> = tool_acc.keys().copied().collect();
    indices.sort_unstable();
    for index in indices {
        let (id, name, arguments) = tool_acc.remove(&index).unwrap_or_default();
        if !name.is_empty() {
            tool_calls.push(ToolCallResult {
                id,
                call_type: "function".to_string(),
                function: ToolCallFunction { name, arguments },
            });
        }
    }

    let (prompt_tokens, eval_tokens) = reported_usage.unwrap_or_else(|| {
        (prompt_estimate.max(0) as u32, estimate_tokens(&content).max(0) as u32)
    });
    let _ = tx.send(GatewayEvent::Done(Box::new(ChatCompletionResult {
        content,
        tool_calls,
        finish_reason,
        metrics: Some(InferenceMetrics {
            prompt_tokens,
            eval_tokens,
            ..Default::default()
        }),
    })));
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests (backend-independent)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_is_stable_and_key_like() {
        let a = hash_api_key("ollm_live_abc123");
        let b = hash_api_key("ollm_live_abc123");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
        assert_ne!(a, hash_api_key("ollm_live_abc124"));
    }

    #[test]
    fn rate_limiter_enforces_window() {
        let limiter = RateLimiter::default();
        assert!(limiter.check("k", 2));
        assert!(limiter.check("k", 2));
        assert!(!limiter.check("k", 2));
        assert!(limiter.check("other", 2));
    }

    #[test]
    fn rate_limiter_evicts_idle_keys() {
        let limiter = RateLimiter::default();
        let stale = Instant::now() - Duration::from_secs(120);
        {
            let mut map = limiter.hits.lock().unwrap();
            map.insert("idle-key".to_string(), vec![stale]);
        }
        assert_eq!(limiter.tracked_keys(), 1);
        // A check on a different key prunes the expired/idle entry first.
        assert!(limiter.check("fresh-key", 2));
        assert_eq!(limiter.tracked_keys(), 1);
        assert!(!limiter
            .hits
            .lock()
            .unwrap()
            .contains_key("idle-key"));
    }

    #[test]
    fn constant_time_secret_comparison() {
        assert!(constant_time_secret_eq("s3cret-token", "s3cret-token"));
        assert!(!constant_time_secret_eq("s3cret-token", "s3cret-tokeN"));
        assert!(!constant_time_secret_eq("short", "a-much-longer-secret"));
    }

    #[test]
    fn chat_url_normalization() {
        assert_eq!(
            chat_url("http://gpu:8000"),
            "http://gpu:8000/v1/chat/completions"
        );
        assert_eq!(
            chat_url("http://gpu:8000/v1"),
            "http://gpu:8000/v1/chat/completions"
        );
        assert_eq!(
            chat_url("http://gpu:8000/v1/chat/completions"),
            "http://gpu:8000/v1/chat/completions"
        );
    }
}
