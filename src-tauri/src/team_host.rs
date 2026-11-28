use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{
        header::{AUTHORIZATION, CONTENT_TYPE},
        HeaderValue, Method, StatusCode,
    },
    middleware,
    response::{
        sse::{Event, Sse},
        IntoResponse, Response,
    },
    routing::{delete, get, post},
    Extension, Json, Router,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use tokio::sync::mpsc;
use tower_http::cors::{AllowOrigin, CorsLayer};
use uuid::Uuid;

pub(crate) use crate::db::open_native_connection;

// Governance modules are declared here (rather than in lib.rs) so they are
// compiled automatically with the existing `pub mod team_host;` declaration.
// The coordinator only needs to register the commands in generate_handler!.
#[path = "gateway.rs"]
pub mod gateway;
#[path = "rbac.rs"]
pub mod rbac;

// ---------------------------------------------------------------------------
// Shared state for axum handlers
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct AppState {
    pub db_path: PathBuf,
    pub auth_token: Arc<String>,
    /// Inference backend used by /v1/chat/completions.
    pub backend: gateway::InferenceBackend,
    /// Per-key sliding-window rate limiter.
    pub rate_limiter: gateway::RateLimiter,
}

impl AppState {
    pub fn new(db_path: PathBuf, auth_token: Arc<String>) -> Self {
        Self {
            db_path,
            auth_token,
            backend: gateway::InferenceBackend::default(),
            rate_limiter: gateway::RateLimiter::default(),
        }
    }
}

fn open_team_database(path: &std::path::Path) -> Result<Connection, String> {
    let conn = open_native_connection(path).map_err(|e| format!("DB error: {e}"))?;
    ensure_team_schema(&conn)?;
    Ok(conn)
}

// ---------------------------------------------------------------------------
// TeamHost — manages the axum server lifecycle inside the Tauri process
// ---------------------------------------------------------------------------

/// A single connected team client tracked by the host for push broadcasts.
#[derive(Clone)]
pub struct ClientConnection {
    pub id: String,
    pub tx: mpsc::UnboundedSender<HostMessage>,
}

/// Messages the host can push to connected team clients.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", content = "payload")]
pub enum HostMessage {
    EnforcementConfigUpdate(TeamEnforcementConfig),
}

pub struct TeamHost {
    shutdown_tx: Option<tokio::sync::oneshot::Sender<()>>,
    pub addr: Option<String>,
    pub token: String,
    port: u16,
    db_path: PathBuf,
    clients: Arc<RwLock<HashMap<String, ClientConnection>>>,
    backend: gateway::InferenceBackend,
}

impl TeamHost {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            shutdown_tx: None,
            addr: None,
            token: String::new(),
            port: 9876,
            db_path,
            clients: Arc::new(RwLock::new(HashMap::new())),
            backend: gateway::InferenceBackend::default(),
        }
    }

    /// Attach the app's real RuntimeManager so gateway requests are served by
    /// the same inference engine as the rest of the application.
    ///
    /// Coordinator integration line (in `start_team_host` / lib.rs setup):
    /// `new_host.attach_runtime_manager(app.state::<local_runtime::RuntimeManager>().inner().clone());`
    /// (obtain an `Arc<RuntimeManager>` — register one with `app.manage(Arc::new(...))`
    /// or clone from the existing managed state).
    pub fn attach_runtime_manager(&mut self, manager: Arc<crate::local_runtime::RuntimeManager>) {
        self.backend = gateway::runtime_backend(manager);
    }

    /// Attach the app handle so gateway requests are served by the exact same
    /// managed `RuntimeManager` the rest of the app uses. This is preferred in
    /// the real app: adding a second managed `Arc<RuntimeManager>` would break
    /// every `State<RuntimeManager>` command signature.
    pub fn attach_app_handle(&mut self, app: tauri::AppHandle) {
        self.backend = gateway::InferenceBackend::AppRuntime(app);
    }

    /// Advanced: replace the inference backend entirely (e.g. for tests).
    pub fn set_inference_backend(&mut self, backend: gateway::InferenceBackend) {
        self.backend = backend;
    }

    /// Register a connected client so it can receive push messages from the host.
    pub fn register_client(&self, id: String, tx: mpsc::UnboundedSender<HostMessage>) {
        if let Ok(mut clients) = self.clients.write() {
            clients.insert(id.clone(), ClientConnection { id, tx });
        }
    }

    /// Remove a previously registered client.
    pub fn unregister_client(&self, id: &str) {
        if let Ok(mut clients) = self.clients.write() {
            clients.remove(id);
        }
    }

    /// Broadcast a message to every currently connected client.
    pub fn broadcast_message(&self, message: HostMessage) -> usize {
        let clients = match self.clients.read() {
            Ok(guard) => guard.clone(),
            Err(_) => return 0,
        };

        let mut delivered = 0;
        for client in clients.values() {
            if client.tx.send(message.clone()).is_ok() {
                delivered += 1;
            }
        }
        delivered
    }

    /// Start the axum server on the given port.
    /// Returns the auth token that clients need to connect.
    pub async fn start(&mut self, port: u16) -> Result<String, String> {
        ensure_tables(&self.db_path)?;

        let token = Uuid::new_v4().to_string();
        self.port = port;
        self.token = token.clone();

        let app_state = AppState {
            db_path: self.db_path.clone(),
            auth_token: Arc::new(token.clone()),
            backend: self.backend.clone(),
            rate_limiter: gateway::RateLimiter::default(),
        };

        let app = create_router(app_state);

        // CONNECT hardening: bind loopback by default. Public binding is an
        // explicit, auditable opt-in via OPENLLM_TEAM_HOST_PUBLIC=1.
        let public = std::env::var("OPENLLM_TEAM_HOST_PUBLIC")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let bind_ip = if public { "0.0.0.0" } else { "127.0.0.1" };
        if public {
            eprintln!(
                "[TeamHost][SECURITY] OPENLLM_TEAM_HOST_PUBLIC=1 — binding 0.0.0.0:{port}. \
                 Ensure per-client gateway keys and a firewall policy are in place."
            );
        }

        let addr: std::net::SocketAddr = format!("{bind_ip}:{port}")
            .parse()
            .map_err(|e| format!("Invalid address: {e}"))?;

        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        self.shutdown_tx = Some(shutdown_tx);

        let listener = tokio::net::TcpListener::bind(addr)
            .await
            .map_err(|e| format!("Failed to bind to port {port}: {e}"))?;

        let bound_addr = listener.local_addr().ok();
        if let Some(a) = bound_addr {
            self.addr = Some(a.to_string());
        }

        // Never log the bearer token — it is returned once to the caller only.
        println!("[TeamHost] Starting on {bind_ip}:{port}");

        tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    shutdown_rx.await.ok();
                })
                .await
                .ok();
            println!("[TeamHost] Server stopped");
        });

        Ok(token)
    }

    /// Stop the axum server.
    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        self.addr = None;
        self.token.clear();
        println!("[TeamHost] Shutdown signal sent");
    }

    pub fn is_running(&self) -> bool {
        self.shutdown_tx.is_some()
    }

    pub fn status(&self) -> TeamHostStatus {
        TeamHostStatus {
            running: self.is_running(),
            addr: self.addr.clone(),
            port: self.port,
        }
    }
}

// ---------------------------------------------------------------------------
// Router construction
// ---------------------------------------------------------------------------

/// Default origins allowed to call the host. Tauri app origins are always
/// included; `OPENLLM_TEAM_HOST_ORIGINS` can extend the list.
fn default_origins() -> Vec<String> {
    vec![
        "http://localhost".to_string(),
        "http://127.0.0.1".to_string(),
        "tauri://localhost".to_string(),
        "http://tauri.localhost".to_string(),
        "https://tauri.localhost".to_string(),
    ]
}

fn build_cors_layer() -> CorsLayer {
    let mut origins = default_origins();
    if let Ok(extra) = std::env::var("OPENLLM_TEAM_HOST_ORIGINS") {
        origins.extend(
            extra
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        );
    }
    let allow = origins
        .into_iter()
        .filter_map(|s| HeaderValue::from_str(&s).ok())
        .collect::<Vec<_>>();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(allow))
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE, Method::OPTIONS])
        .allow_headers([AUTHORIZATION, CONTENT_TYPE])
}

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/v1/health", get(health_check))
        .route("/v1/models", get(list_models))
        .route("/v1/chat/completions", post(chat_completions))
        .route("/v1/models/publish", post(publish_model))
        .route("/v1/sessions", get(list_shared_sessions))
        .route("/v1/sessions/share", post(share_session))
        .route("/v1/prompts", get(list_prompts))
        .route("/v1/validate_token", post(validate_token))
        .route("/v1/config", get(get_team_config))
        .route("/v1/config/push", post(push_team_config))
        .route("/v1/usage", get(get_usage_report))
        // SCIM 2.0 provisioning. Bearer-gated by the shared middleware; every
        // handler additionally checks the persisted `scim_enabled` flag and
        // returns 404 when the integration is switched off.
        .route(
            "/scim/v2/Users",
            get(scim_list_users).post(scim_create_user),
        )
        .route(
            "/scim/v2/Users/:id",
            get(scim_get_user)
                .delete(scim_delete_user)
                .patch(scim_patch_user),
        )
        .route("/scim/v2/Groups", get(scim_list_groups))
        .route("/scim/v2/Groups/:id", get(scim_get_group))
        .route("/scim/v2/ServiceProviderConfig", get(scim_service_provider_config))
        .route("/scim/v2/ResourceTypes", get(scim_resource_types))
        .route("/scim/v2/Schemas", get(scim_schemas))
        // O2 — fleet background tasks over HTTP. Every route is bearer-gated by
        // the shared middleware above and delegates to the pure `fleet_tasks`
        // queue logic against the team host's shared database path.
        .route(
            "/fleet/tasks",
            get(fleet_list_tasks_handler).post(fleet_create_task_handler),
        )
        .route("/fleet/tasks/:id/claim", post(fleet_claim_task_handler))
        .route("/fleet/tasks/:id/complete", post(fleet_complete_task_handler))
        .layer(build_cors_layer())
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ))
        .with_state(state)
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

async fn auth_middleware(
    State(state): State<AppState>,
    mut req: axum::http::Request<Body>,
    next: middleware::Next,
) -> Result<Response, StatusCode> {
    let path = req.uri().path().to_string();
    // Keep /v1/health public (and validate_token for backwards compatibility).
    let public_paths = ["/v1/health", "/v1/validate_token"];
    if public_paths.contains(&path.as_str()) {
        return Ok(next.run(req).await);
    }

    let auth_header = req
        .headers()
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let token = auth_header.strip_prefix("Bearer ").unwrap_or("");

    // Gateway endpoints accept per-client keys; the legacy shared UUID token
    // still works but emits a deprecation warning.
    let gateway_path = path == "/v1/chat/completions" || path == "/v1/models";
    if gateway_path {
        // Tables are ensured at startup; avoid re-running DDL on every request.
        let conn = open_native_connection(&state.db_path)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let auth = match gateway::authenticate_key(&conn, token, &state.auth_token) {
            Ok(auth) => auth,
            Err(gateway::AuthError::Revoked) | Err(gateway::AuthError::Invalid) => {
                return Err(StatusCode::UNAUTHORIZED);
            }
        };
        if auth.via_legacy_token {
            eprintln!(
                "[TeamHost][DEPRECATION] Shared team token used on {path}. \
                 Issue a per-client gateway key via gateway_create_client_key instead."
            );
        }
        if let Some(limit) = auth.rate_limit_per_min {
            if !state.rate_limiter.check(&auth.id, limit) {
                return Err(StatusCode::TOO_MANY_REQUESTS);
            }
        }
        req.extensions_mut().insert(auth);
        return Ok(next.run(req).await);
    }

    if gateway::constant_time_secret_eq(token, &state.auth_token) {
        Ok(next.run(req).await)
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

fn gateway_error(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({
            "error": {
                "message": message,
                "type": "invalid_request_error",
                "code": code
            }
        })),
    )
        .into_response()
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// Host-side enforcement policy pushed to all connected team clients.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct TeamEnforcementConfig {
    pub force_local_only: bool,
    pub enforce_shared_model_host: bool,
    pub shared_model_host_url: Option<String>,
    pub allowed_models: Option<Vec<String>>,
    pub blocked_cloud_providers: Option<Vec<String>>,
    pub endpoint_id: Option<String>,
    pub endpoint: Option<SharedInferenceEndpoint>,
    pub updated_at: i64,
}

#[derive(Debug, Serialize)]
pub struct TeamHostStatus {
    pub running: bool,
    pub addr: Option<String>,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedModel {
    pub id: String,
    pub name: String,
    pub path: String,
    pub published_by: Option<String>,
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedSession {
    pub id: String,
    pub session_id: String,
    pub owner_id: String,
    pub title: String,
    pub permission: String,
    pub shared_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromptTemplate {
    pub id: i64,
    pub name: String,
    pub content: String,
    pub category: String,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct PublishModelRequest {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct ShareSessionRequest {
    pub session_id: String,
    pub title: String,
}

#[derive(Debug, Deserialize)]
pub struct ValidateTokenRequest {
    pub token: String,
}

#[derive(Debug, Serialize)]
pub struct ValidateTokenResponse {
    pub valid: bool,
    pub team_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PushConfigRequest {
    pub disabled_features: Vec<String>,
    pub model_host: Option<String>,
    pub force_local_only: bool,
    pub endpoint_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamConfigResponse {
    pub disabled_features: Vec<String>,
    pub model_host: Option<String>,
    pub force_local_only: bool,
    pub endpoint_id: Option<String>,
    pub endpoint: Option<SharedInferenceEndpoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageReport {
    pub total_sessions: u64,
    pub active_users: u64,
    pub by_model: Vec<ModelUsage>,
    pub compliance_export_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelUsage {
    pub model: String,
    pub sessions: u64,
}

/// Supported shared inference backends.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InferenceBackend {
    LlamaCpp,
    Vllm,
    Sglang,
}

impl Default for InferenceBackend {
    fn default() -> Self {
        InferenceBackend::LlamaCpp
    }
}

/// A shared inference endpoint that a Team host can push to clients.
/// vLLM and SGLang expose OpenAI-compatible APIs, so the client only
/// needs the base URL, the model name to request, and an optional API key.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct SharedInferenceEndpoint {
    pub id: String,
    pub backend: InferenceBackend,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub health_url: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl SharedInferenceEndpoint {
    /// Return the URL used for health checks.
    /// If a custom health_url is set, use it; otherwise fall back to
    /// `<base_url>/models` (OpenAI-compatible model list endpoint).
    pub fn health_check_url(&self) -> String {
        self.health_url
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("{}/models", self.base_url.trim_end_matches('/')))
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async fn health_check() -> &'static str {
    "OK"
}

/// OpenAI-compatible model list: installed models plus the configured shared
/// inference endpoint model.
async fn list_models(
    State(state): State<AppState>,
    Extension(auth): Extension<gateway::GatewayAuth>,
) -> Response {
    if !auth.has_any_scope(&["models:read", "inference:chat"]) {
        return gateway_error(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Gateway key lacks models:read scope",
        );
    }
    Json(gateway::OpenAiModelList {
        object: "list".to_string(),
        data: gateway::list_gateway_models(&state.db_path),
    })
    .into_response()
}

/// OpenAI-compatible chat completions endpoint. Authenticated per-client keys
/// (or the deprecated shared token) are injected by `auth_middleware`.
async fn chat_completions(
    State(state): State<AppState>,
    Extension(auth): Extension<gateway::GatewayAuth>,
    Json(req): Json<gateway::ChatCompletionRequest>,
) -> Response {
    if !auth.has_scope("inference:chat") {
        return gateway_error(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Gateway key lacks inference:chat scope",
        );
    }
    // Atomic budget admission. The stale `auth.tokens_used` value read during
    // authentication is NOT used for the decision: the reservation is a single
    // conditional UPDATE, so concurrent requests cannot both slip past a
    // budget. It is settled to the real usage once the backend reports Done.
    let prompt_estimate: i64 = req
        .messages
        .iter()
        .map(|message| gateway::estimate_tokens(&message.content))
        .sum();
    let reserved_tokens = (prompt_estimate + req.max_tokens.unwrap_or(1024).max(0)).max(0);
    if let Err(error) = gateway::reserve_gateway_tokens(&state.db_path, &auth.id, reserved_tokens) {
        return gateway_error(
            StatusCode::TOO_MANY_REQUESTS,
            "budget_exceeded",
            &format!("Gateway key token budget exhausted: {error}"),
        );
    }

    let id = format!("chatcmpl-{}", Uuid::new_v4().simple());
    let model = req.model.clone();
    let created = chrono::Utc::now().timestamp();
    let options = crate::models::ChatOptions {
        temperature: req.temperature,
        num_predict: req.max_tokens.and_then(|v| i32::try_from(v).ok()).filter(|v| *v > 0),
        ..Default::default()
    };
    // Thread the authenticated principal into the signed routing receipt.
    // The deprecated shared token is a principal but not a per-client key, so
    // it is deliberately not reported as a gateway key id.
    let gateway_key_id = if auth.via_legacy_token {
        None
    } else {
        Some(auth.id.clone())
    };
    let gateway_req = gateway::GatewayRequest {
        model: model.clone(),
        messages: req.messages,
        options: Some(options),
        tools: req.tools,
        request_id: Some(id.clone()),
        gateway_key_id,
    };
    let mut rx = state
        .backend
        .start_completion(gateway_req, state.db_path.clone())
        .await;

    if !req.stream {
        let mut content = String::new();
        let mut tool_calls: Vec<crate::models::ToolCallResult> = Vec::new();
        let mut finish_reason: Option<String> = None;
        let mut metrics: Option<crate::models::InferenceMetrics> = None;
        let mut error: Option<String> = None;

        while let Some(event) = rx.recv().await {
            match event {
                gateway::GatewayEvent::Token(token) => content.push_str(&token),
                gateway::GatewayEvent::ToolDelta(_) => {}
                gateway::GatewayEvent::Done(result) => {
                    finish_reason = result.finish_reason;
                    tool_calls = result.tool_calls;
                    metrics = result.metrics;
                }
                gateway::GatewayEvent::Error(message) => error = Some(message),
            }
        }

        // Settle exactly once, whether or not a Done event arrived. When no
        // metrics were produced this releases the whole reservation.
        let total_tokens = metrics
            .as_ref()
            .map(|m| m.prompt_tokens as i64 + m.eval_tokens as i64)
            .unwrap_or(0);
        gateway::settle_gateway_tokens(&state.db_path, &auth.id, reserved_tokens, total_tokens);
        // Real gateway outcome for the metrics dashboard: authenticated key id
        // and the token count already settled against that key's budget.
        crate::ai_metrics::record_gateway_request(
            &auth.id,
            total_tokens.max(0) as u64,
            error.is_none(),
        );

        if let Some(message) = error {
            return gateway_error(StatusCode::NOT_IMPLEMENTED, "not_implemented", &message);
        }

        return Json(json!({
            "id": id,
            "object": "chat.completion",
            "created": created,
            "model": model,
            "choices": [{
                "index": 0,
                "message": {
                    "role": "assistant",
                    "content": content,
                    "tool_calls": tool_calls
                },
                "finish_reason": finish_reason.unwrap_or_else(|| "stop".to_string())
            }],
            "usage": {
                "prompt_tokens": metrics.as_ref().map(|m| m.prompt_tokens).unwrap_or(0),
                "completion_tokens": metrics.as_ref().map(|m| m.eval_tokens).unwrap_or(0),
                "total_tokens": total_tokens
            }
        }))
        .into_response();
    }

    // Streaming response: emit OpenAI-compatible SSE frames terminated by
    // `data: [DONE]\n\n`.
    enum Phase {
        Streaming,
        DonePending,
        Finished,
    }
    struct StreamState {
        rx: mpsc::UnboundedReceiver<gateway::GatewayEvent>,
        db_path: PathBuf,
        key_id: String,
        reserved: i64,
        id: String,
        model: String,
        created: i64,
        phase: Phase,
    }
    let initial = StreamState {
        rx,
        db_path: state.db_path.clone(),
        key_id: auth.id.clone(),
        reserved: reserved_tokens,
        id: id.clone(),
        model: model.clone(),
        created,
        phase: Phase::Streaming,
    };

    let stream = futures_util::stream::unfold(initial, |mut s| async move {
        loop {
            if matches!(s.phase, Phase::Finished) {
                return None;
            }
            if matches!(s.phase, Phase::DonePending) {
                s.phase = Phase::Finished;
                return Some((
                    Ok::<Event, Infallible>(Event::default().data("[DONE]")),
                    s,
                ));
            }

            match s.rx.recv().await {
                Some(gateway::GatewayEvent::Token(token)) => {
                    let payload = json!({
                        "id": s.id,
                        "object": "chat.completion.chunk",
                        "created": s.created,
                        "model": s.model,
                        "choices": [{
                            "index": 0,
                            "delta": { "content": token },
                            "finish_reason": null
                        }]
                    });
                    return Some((Ok(Event::default().data(payload.to_string())), s));
                }
                Some(gateway::GatewayEvent::ToolDelta(delta)) => {
                    let payload = json!({
                        "id": s.id,
                        "object": "chat.completion.chunk",
                        "created": s.created,
                        "model": s.model,
                        "choices": [{
                            "index": delta.index,
                            "delta": {
                                "tool_calls": [{
                                    "index": delta.index,
                                    "id": delta.id,
                                    "type": "function",
                                    "function": {
                                        "name": delta.name,
                                        "arguments": delta.arguments_delta
                                    }
                                }]
                            },
                            "finish_reason": null
                        }]
                    });
                    return Some((Ok(Event::default().data(payload.to_string())), s));
                }
                Some(gateway::GatewayEvent::Done(result)) => {
                    let total_tokens = result
                        .metrics
                        .as_ref()
                        .map(|m| m.prompt_tokens as i64 + m.eval_tokens as i64)
                        .unwrap_or(0);
                    gateway::settle_gateway_tokens(&s.db_path, &s.key_id, s.reserved, total_tokens);
                    crate::ai_metrics::record_gateway_request(
                        &s.key_id,
                        total_tokens.max(0) as u64,
                        true,
                    );
                    let payload = json!({
                        "id": s.id,
                        "object": "chat.completion.chunk",
                        "created": s.created,
                        "model": s.model,
                        "choices": [{
                            "index": 0,
                            "delta": {},
                            "finish_reason": result.finish_reason.unwrap_or_else(|| "stop".to_string())
                        }],
                        "usage": {
                            "prompt_tokens": result.metrics.as_ref().map(|m| m.prompt_tokens).unwrap_or(0),
                            "completion_tokens": result.metrics.as_ref().map(|m| m.eval_tokens).unwrap_or(0),
                            "total_tokens": total_tokens
                        }
                    });
                    s.phase = Phase::DonePending;
                    return Some((Ok(Event::default().data(payload.to_string())), s));
                }
                Some(gateway::GatewayEvent::Error(message)) => {
                    gateway::settle_gateway_tokens(&s.db_path, &s.key_id, s.reserved, 0);
                    crate::ai_metrics::record_gateway_request(&s.key_id, 0, false);
                    let payload = json!({
                        "id": s.id,
                        "object": "chat.completion.chunk",
                        "created": s.created,
                        "model": s.model,
                        "choices": [{
                            "index": 0,
                            "delta": { "content": format!("[gateway error] {message}") },
                            "finish_reason": "error"
                        }]
                    });
                    s.phase = Phase::DonePending;
                    return Some((Ok(Event::default().data(payload.to_string())), s));
                }
                None => {
                    // The stream closed without a Done event; release any
                    // reservation that was never settled.
                    gateway::settle_gateway_tokens(&s.db_path, &s.key_id, s.reserved, 0);
                    s.phase = Phase::Finished;
                    return Some((Ok(Event::default().data("[DONE]")), s));
                }
            }
        }
    });

    Sse::new(stream).into_response()
}

async fn publish_model(
    State(state): State<AppState>,
    Json(req): Json<PublishModelRequest>,
) -> Result<Json<SharedModel>, StatusCode> {
    let conn = open_team_database(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO shared_models (id, name, path, published_by, published_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![id, req.name, req.path, "admin", now],
    )
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(SharedModel {
        id,
        name: req.name,
        path: req.path,
        published_by: Some("admin".to_string()),
        published_at: now,
    }))
}

async fn list_shared_sessions(State(state): State<AppState>) -> Json<Vec<SharedSession>> {
    let conn = match open_team_database(&state.db_path) {
        Ok(c) => c,
        Err(_) => return Json(vec![]),
    };

    let mut stmt = match conn.prepare(
        "SELECT id, session_id, owner_id, title, permission, CAST(shared_at AS TEXT)
         FROM shared_sessions ORDER BY shared_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Json(vec![]),
    };

    let sessions: Vec<SharedSession> = stmt
        .query_map([], |row| {
            Ok(SharedSession {
                id: row.get(0)?,
                session_id: row.get(1)?,
                owner_id: row.get(2)?,
                title: row.get(3)?,
                permission: row.get(4)?,
                shared_at: row.get(5)?,
            })
        })
        .ok()
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();

    Json(sessions)
}

async fn share_session(
    State(state): State<AppState>,
    Json(req): Json<ShareSessionRequest>,
) -> Result<Json<SharedSession>, StatusCode> {
    let conn = open_team_database(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO shared_sessions (id, session_id, owner_id, title, permission, shared_at)
         VALUES (?1, ?2, 'admin', ?3, 'view', ?4)",
        rusqlite::params![id, req.session_id, req.title, now],
    )
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(Json(SharedSession {
        id,
        session_id: req.session_id,
        owner_id: "admin".to_string(),
        title: req.title,
        permission: "view".to_string(),
        shared_at: now,
    }))
}

async fn list_prompts(State(state): State<AppState>) -> Json<Vec<PromptTemplate>> {
    let conn = match open_team_database(&state.db_path) {
        Ok(c) => c,
        Err(_) => return Json(vec![]),
    };

    let mut stmt = match conn.prepare(
        "SELECT id, name, content, category, version FROM prompt_library ORDER BY name ASC",
    ) {
        Ok(s) => s,
        Err(_) => return Json(vec![]),
    };

    let prompts: Vec<PromptTemplate> = stmt
        .query_map([], |row| {
            Ok(PromptTemplate {
                id: row.get(0)?,
                name: row.get(1)?,
                content: row.get(2)?,
                category: row.get(3)?,
                version: row.get(4)?,
            })
        })
        .ok()
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();

    Json(prompts)
}

async fn validate_token(
    State(state): State<AppState>,
    Json(req): Json<ValidateTokenRequest>,
) -> Json<ValidateTokenResponse> {
    let valid = req.token == *state.auth_token;
    Json(ValidateTokenResponse {
        valid,
        team_id: if valid {
            Some("default-team".to_string())
        } else {
            None
        },
    })
}

async fn get_team_config(State(state): State<AppState>) -> Json<TeamConfigResponse> {
    let conn = match open_team_database(&state.db_path) {
        Ok(c) => c,
        Err(_) => {
            return Json(TeamConfigResponse {
                disabled_features: vec![],
                model_host: None,
                force_local_only: false,
                endpoint_id: None,
                endpoint: None,
            });
        }
    };

    let config_json: Option<String> = conn
        .query_row(
            "SELECT value FROM enterprise_config WHERE key = 'team_config' ORDER BY applied_at DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok();

    match config_json {
        Some(json) => {
            let mut config: TeamConfigResponse =
                serde_json::from_str(&json).unwrap_or(TeamConfigResponse {
                    disabled_features: vec![],
                    model_host: None,
                    force_local_only: false,
                    endpoint_id: None,
                    endpoint: None,
                });
            if let Some(ref endpoint_id) = config.endpoint_id {
                if let Ok(Some(endpoint)) = get_shared_inference_endpoint(&conn, endpoint_id) {
                    config.endpoint = Some(endpoint);
                }
            }
            Json(config)
        }
        None => Json(TeamConfigResponse {
            disabled_features: vec![],
            model_host: None,
            force_local_only: false,
            endpoint_id: None,
            endpoint: None,
        }),
    }
}

async fn push_team_config(
    State(state): State<AppState>,
    Json(req): Json<PushConfigRequest>,
) -> StatusCode {
    let conn = match open_team_database(&state.db_path) {
        Ok(c) => c,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR,
    };

    let mut config = TeamConfigResponse {
        disabled_features: req.disabled_features,
        model_host: req.model_host,
        force_local_only: req.force_local_only,
        endpoint_id: req.endpoint_id.clone(),
        endpoint: None,
    };

    if let Some(ref endpoint_id) = req.endpoint_id {
        if let Ok(Some(endpoint)) = get_shared_inference_endpoint(&conn, endpoint_id) {
            config.endpoint = Some(endpoint);
        }
    }

    let json = match serde_json::to_string(&config) {
        Ok(j) => j,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR,
    };

    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES ('team_config', ?1, ?2)",
        rusqlite::params![json, chrono::Utc::now().timestamp()],
    )
    .map_err(|_| ())
    .ok();

    StatusCode::OK
}

async fn get_usage_report(State(state): State<AppState>) -> Json<UsageReport> {
    let conn = match open_team_database(&state.db_path) {
        Ok(c) => c,
        Err(_) => {
            return Json(UsageReport {
                total_sessions: 0,
                active_users: 0,
                by_model: vec![],
                compliance_export_available: false,
            });
        }
    };

    let total_sessions: u64 = conn
        .query_row("SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0))
        .unwrap_or(0);

    let active_users: u64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT workspace_root) FROM agent_sessions",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    let mut stmt = match conn.prepare(
        "SELECT model_name, COUNT(*) as cnt FROM agent_sessions GROUP BY model_name ORDER BY cnt DESC",
    ) {
        Ok(s) => s,
        Err(_) => {
            return Json(UsageReport {
                total_sessions,
                active_users,
                by_model: vec![],
                compliance_export_available: true,
            });
        }
    };

    let by_model: Vec<ModelUsage> = stmt
        .query_map([], |row| {
            Ok(ModelUsage {
                model: row.get(0)?,
                sessions: row.get(1)?,
            })
        })
        .ok()
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();

    Json(UsageReport {
        total_sessions,
        active_users,
        by_model,
        compliance_export_available: true,
    })
}

// ---------------------------------------------------------------------------
// Enforcement config persistence
// ---------------------------------------------------------------------------

pub fn get_team_enforcement_config(conn: &Connection) -> Result<TeamEnforcementConfig, String> {
    let sql = "SELECT config FROM team_enforcement_config WHERE team_id = 'default'";
    let json: String = conn
        .query_row(sql, [], |row| row.get(0))
        .unwrap_or_else(|_| "{}".to_string());
    serde_json::from_str(&json).map_err(|e| format!("Deserialize error: {e}"))
}

pub fn set_team_enforcement_config(
    conn: &Connection,
    config: &TeamEnforcementConfig,
) -> Result<(), String> {
    let json = serde_json::to_string(config).map_err(|e| format!("Serialize error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO team_enforcement_config (team_id, config, updated_at) VALUES ('default', ?1, ?2)",
        rusqlite::params![json, config.updated_at],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Persist the team enforcement config, log the change, and push it to every
/// connected team client. This is the host-side implementation used by the
/// Tauri command and by tests.
pub fn update_team_enforcement_config(
    db_path: &std::path::Path,
    config: TeamEnforcementConfig,
    host: Option<&TeamHost>,
    actor: Option<&str>,
) -> Result<TeamEnforcementConfig, String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;

    // Ensure table exists for call sites that bypass the migration path.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_enforcement_config (
            team_id TEXT PRIMARY KEY,
            config TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );",
    )
    .map_err(|e| format!("Migration error: {e}"))?;

    let previous = get_team_enforcement_config(&conn).unwrap_or_default();

    let mut config = config;
    if let Some(ref endpoint_id) = config.endpoint_id {
        match get_shared_inference_endpoint(&conn, endpoint_id)? {
            Some(endpoint) => {
                config.endpoint = Some(endpoint);
            }
            None => {
                return Err(format!("Shared inference endpoint '{endpoint_id}' not found"));
            }
        }
    }

    set_team_enforcement_config(&conn, &config)?;

    let changes = compute_config_changes(&previous, &config);
    let audit_details = serde_json::json!({
        "actor": actor.unwrap_or("unknown"),
        "changed_fields": changes,
        "updated_at": config.updated_at,
    })
    .to_string();

    crate::audit_logger::log_audit_event(
        &conn,
        "team_policy_change",
        crate::audit_logger::AuditSeverity::Info,
        actor,
        None,
        None,
        &audit_details,
    );

    if let Some(h) = host {
        h.broadcast_message(HostMessage::EnforcementConfigUpdate(config.clone()));
    }

    Ok(config)
}

fn compute_config_changes(
    previous: &TeamEnforcementConfig,
    current: &TeamEnforcementConfig,
) -> Vec<String> {
    let mut changes = Vec::new();
    if previous.force_local_only != current.force_local_only {
        changes.push("force_local_only".to_string());
    }
    if previous.enforce_shared_model_host != current.enforce_shared_model_host {
        changes.push("enforce_shared_model_host".to_string());
    }
    if previous.shared_model_host_url != current.shared_model_host_url {
        changes.push("shared_model_host_url".to_string());
    }
    if previous.allowed_models != current.allowed_models {
        changes.push("allowed_models".to_string());
    }
    if previous.blocked_cloud_providers != current.blocked_cloud_providers {
        changes.push("blocked_cloud_providers".to_string());
    }
    if previous.endpoint_id != current.endpoint_id {
        changes.push("endpoint_id".to_string());
    }
    if previous.endpoint != current.endpoint {
        changes.push("endpoint".to_string());
    }
    changes
}

// ---------------------------------------------------------------------------
// Migration helper
// ---------------------------------------------------------------------------

/// Ensure the team tables contain the columns used by both the
/// native IPC commands and the team-host HTTP API.
pub(crate) fn ensure_team_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_models (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            published_by TEXT,
            published_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            owner_id TEXT NOT NULL DEFAULT 'admin',
            title TEXT NOT NULL,
            permission TEXT NOT NULL DEFAULT 'view',
            owner_name TEXT NOT NULL DEFAULT 'admin',
            model_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            shared_at TEXT NOT NULL,
            FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
        );",
    )
    .map_err(|e| format!("Migration error: {e}"))?;

    ensure_shared_model_schema(conn)?;

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS prompt_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'system_prompt',
            created_by TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS team_members (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            status TEXT NOT NULL DEFAULT 'active',
            invite_token TEXT,
            joined_at TEXT NOT NULL,
            last_active TEXT
        );

        CREATE TABLE IF NOT EXISTS enterprise_config (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT NOT NULL UNIQUE,
            value TEXT NOT NULL,
            applied_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS team_enforcement_config (
            team_id TEXT PRIMARY KEY,
            config TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS shared_inference_endpoints (
            id TEXT PRIMARY KEY,
            backend TEXT NOT NULL DEFAULT 'llama_cpp',
            name TEXT NOT NULL,
            base_url TEXT NOT NULL,
            model TEXT NOT NULL,
            api_key TEXT,
            health_url TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );",
    )
    .map_err(|e| format!("Team schema migration error: {e}"))?;

    for (table, columns) in [
        (
            "prompt_library",
            vec![
                ("name", "TEXT NOT NULL DEFAULT ''"),
                ("content", "TEXT NOT NULL DEFAULT ''"),
                ("category", "TEXT NOT NULL DEFAULT 'system_prompt'"),
                ("version", "INTEGER NOT NULL DEFAULT 1"),
                ("created_at", "TEXT NOT NULL DEFAULT ''"),
                ("updated_at", "TEXT NOT NULL DEFAULT ''"),
            ],
        ),
        (
            "team_members",
            vec![
                ("email", "TEXT NOT NULL DEFAULT ''"),
                ("name", "TEXT NOT NULL DEFAULT ''"),
                ("role", "TEXT NOT NULL DEFAULT 'member'"),
                ("status", "TEXT NOT NULL DEFAULT 'active'"),
                ("invite_token", "TEXT"),
                ("joined_at", "TEXT NOT NULL DEFAULT ''"),
                ("last_active", "TEXT"),
            ],
        ),
        (
            "enterprise_config",
            vec![
                ("key", "TEXT NOT NULL DEFAULT ''"),
                ("value", "TEXT NOT NULL DEFAULT ''"),
                ("applied_at", "INTEGER NOT NULL DEFAULT 0"),
            ],
        ),
    ] {
        for (column, definition) in columns {
            crate::commands::ensure_table_column(conn, table, column, definition)?;
        }
    }

    // CONNECT + GOVERN tables (also shipped as migrations/041_gateway_rbac.sql).
    gateway::ensure_gateway_schema(conn)?;
    rbac::ensure_rbac_schema(conn)?;

    ensure_shared_sessions_schema(conn)
}

fn ensure_shared_model_schema(conn: &Connection) -> Result<(), String> {
    for (column, definition) in [
        ("name", "TEXT NOT NULL DEFAULT ''"),
        ("path", "TEXT NOT NULL DEFAULT ''"),
        ("published_by", "TEXT"),
        // Keep the canonical representation textual. SQLite's dynamic typing
        // lets older integer timestamps remain readable through CAST queries.
        ("published_at", "TEXT NOT NULL DEFAULT ''"),
    ] {
        crate::commands::ensure_table_column(conn, "shared_models", column, definition)?;
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Shared inference endpoint CRUD
// ---------------------------------------------------------------------------

pub fn list_shared_inference_endpoints(conn: &Connection) -> Result<Vec<SharedInferenceEndpoint>, String> {
    let mut stmt = conn.prepare(
        "SELECT id, backend, name, base_url, model, api_key, health_url, created_at, updated_at
         FROM shared_inference_endpoints ORDER BY updated_at DESC",
    ).map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt.query_map([], |row| {
        let backend_str: String = row.get(1)?;
        let backend = match backend_str.as_str() {
            "vllm" => InferenceBackend::Vllm,
            "sglang" => InferenceBackend::Sglang,
            _ => InferenceBackend::LlamaCpp,
        };
        Ok(SharedInferenceEndpoint {
            id: row.get(0)?,
            backend,
            name: row.get(2)?,
            base_url: row.get(3)?,
            model: row.get(4)?,
            api_key: row.get(5)?,
            health_url: row.get(6)?,
            created_at: row.get(7)?,
            updated_at: row.get(8)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Row error: {e}"))
}

pub fn get_shared_inference_endpoint(conn: &Connection, id: &str) -> Result<Option<SharedInferenceEndpoint>, String> {
    let mut stmt = conn.prepare(
        "SELECT id, backend, name, base_url, model, api_key, health_url, created_at, updated_at
         FROM shared_inference_endpoints WHERE id = ?1",
    ).map_err(|e| format!("Prepare error: {e}"))?;
    let mut rows = stmt.query_map([id], |row| {
        let backend_str: String = row.get(1)?;
        let backend = match backend_str.as_str() {
            "vllm" => InferenceBackend::Vllm,
            "sglang" => InferenceBackend::Sglang,
            _ => InferenceBackend::LlamaCpp,
        };
        Ok(SharedInferenceEndpoint {
            id: row.get(0)?,
            backend,
            name: row.get(2)?,
            base_url: row.get(3)?,
            model: row.get(4)?,
            api_key: row.get(5)?,
            health_url: row.get(6)?,
            created_at: row.get(7)?,
            updated_at: row.get(8)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?;
    rows.next().transpose().map_err(|e| format!("Row error: {e}"))
}

pub fn save_shared_inference_endpoint(conn: &Connection, ep: &SharedInferenceEndpoint) -> Result<(), String> {
    let backend_str = match ep.backend {
        InferenceBackend::Vllm => "vllm",
        InferenceBackend::Sglang => "sglang",
        InferenceBackend::LlamaCpp => "llama_cpp",
    };
    conn.execute(
        "INSERT OR REPLACE INTO shared_inference_endpoints
         (id, backend, name, base_url, model, api_key, health_url, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            ep.id, backend_str, ep.name, ep.base_url, ep.model, ep.api_key,
            ep.health_url, ep.created_at, ep.updated_at
        ],
    ).map_err(|e| format!("Insert error: {e}"))?;
    Ok(())
}

pub fn delete_shared_inference_endpoint(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM shared_inference_endpoints WHERE id = ?1",
        [id],
    ).map_err(|e| format!("Delete error: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// SCIM 2.0 — minimal /Users resource backed by team_members
// ---------------------------------------------------------------------------

const SCIM_ENABLED_KEY: &str = "scim_enabled";
const SCIM_LIST_SCHEMA: &str = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const SCIM_USER_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
const SCIM_GROUP_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:Group";
const SCIM_ERROR_SCHEMA: &str = "urn:ietf:params:scim:api:messages:2.0:Error";
const SCIM_PATCH_SCHEMA: &str = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const SCIM_SERVICE_PROVIDER_SCHEMA: &str =
    "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig";
const SCIM_RESOURCE_TYPE_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:ResourceType";
const SCIM_SCHEMA_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:Schema";
/// Roles exposed as read-only SCIM groups. Their membership is derived from the
/// live `team_members.role` column, so provisioning never writes a second,
/// stale copy of the roster.
const SCIM_GROUP_ROLES: [&str; 4] = ["owner", "admin", "member", "viewer"];

/// SCIM-flavoured error body (RFC 7644 §3.12), including the numeric status
/// both as an HTTP code and as the `status` string.
fn scim_error(status: StatusCode, detail: impl Into<String>) -> Response {
    let code = status.as_u16().to_string();
    (
        status,
        Json(json!({
            "schemas": [SCIM_ERROR_SCHEMA],
            "detail": detail.into(),
            "status": code,
        })),
    )
        .into_response()
}

fn scim_group_id(role: &str) -> String {
    format!("team-role-{role}")
}

fn scim_group_json(role: &str, members: &[(String, String)]) -> Value {
    let id = scim_group_id(role);
    let display = match role {
        "owner" => "Owners",
        "admin" => "Admins",
        "viewer" => "Viewers",
        _ => "Members",
    };
    json!({
        "schemas": [SCIM_GROUP_SCHEMA],
        "id": id,
        "displayName": display,
        "members": members.iter().map(|(member_id, email)| json!({
            "value": member_id,
            "display": email,
            "$ref": format!("/scim/v2/Users/{member_id}"),
        })).collect::<Vec<_>>(),
        "meta": {
            "resourceType": "Group",
            "location": format!("/scim/v2/Groups/{id}"),
        },
    })
}

/// SCIM list envelope shared by Users, Groups, ResourceTypes and Schemas.
fn scim_list(resources: Vec<Value>) -> Response {
    let total = resources.len();
    Json(json!({
        "schemas": [SCIM_LIST_SCHEMA],
        "totalResults": total,
        "startIndex": 1,
        "itemsPerPage": total,
        "Resources": resources,
    }))
    .into_response()
}

/// Persist the SCIM integration toggle in `enterprise_config`.
pub fn set_scim_enabled(conn: &Connection, enabled: bool) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR REPLACE INTO enterprise_config (key, value, applied_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![SCIM_ENABLED_KEY, if enabled { "1" } else { "0" }, now],
    )
    .map(|_| ())
    .map_err(|e| format!("Insert error: {e}"))
}

fn scim_enabled(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT value FROM enterprise_config WHERE key = ?1 ORDER BY applied_at DESC LIMIT 1",
        [SCIM_ENABLED_KEY],
        |row| row.get::<_, String>(0),
    )
    .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
    .unwrap_or(false)
}

fn scim_user_json(id: &str, email: &str, name: &str, active: bool) -> Value {
    json!({
        "schemas": [SCIM_USER_SCHEMA],
        "id": id,
        "userName": email,
        "displayName": name,
        "emails": [{ "value": email, "primary": true }],
        "active": active,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScimEmail {
    value: String,
    #[serde(default)]
    primary: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScimUserRequest {
    #[serde(default)]
    schemas: Vec<String>,
    #[serde(default)]
    user_name: Option<String>,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    emails: Vec<ScimEmail>,
    #[serde(default)]
    active: Option<bool>,
}

/// Open the DB and reject the request with 404 unless SCIM is enabled.
fn scim_guard(state: &AppState) -> Result<Connection, Response> {
    let conn = open_team_database(&state.db_path)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?;
    if !scim_enabled(&conn) {
        return Err(StatusCode::NOT_FOUND.into_response());
    }
    Ok(conn)
}

async fn scim_list_users(State(state): State<AppState>) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let mut stmt = match conn.prepare("SELECT id, email, name, status FROM team_members ORDER BY email") {
        Ok(s) => s,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let rows = match stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    }) {
        Ok(r) => r,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let resources: Vec<Value> = rows
        .flatten()
        .map(|(id, email, name, status)| scim_user_json(&id, &email, &name, status == "active"))
        .collect();
    let total = resources.len();
    Json(json!({
        "schemas": [SCIM_LIST_SCHEMA],
        "totalResults": total,
        "startIndex": 1,
        "itemsPerPage": total,
        "Resources": resources,
    }))
    .into_response()
}

async fn scim_get_user(State(state): State<AppState>, AxumPath(id): AxumPath<String>) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    match conn.query_row(
        "SELECT id, email, name, status FROM team_members WHERE id = ?1",
        [&id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        },
    ) {
        Ok((id, email, name, status)) => {
            Json(scim_user_json(&id, &email, &name, status == "active")).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn scim_create_user(
    State(state): State<AppState>,
    Json(req): Json<ScimUserRequest>,
) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let email = req
        .user_name
        .clone()
        .or_else(|| {
            req.emails
                .iter()
                .find(|e| e.primary.unwrap_or(false))
                .map(|e| e.value.clone())
        })
        .or_else(|| req.emails.first().map(|e| e.value.clone()))
        .unwrap_or_default()
        .trim()
        .to_string();
    if email.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"],
                "detail": "userName or emails[].value is required",
                "status": "400",
            })),
        )
            .into_response();
    }
    let id = Uuid::new_v4().to_string();
    let name = req.display_name.clone().unwrap_or_else(|| email.clone());
    let status = if req.active.unwrap_or(true) {
        "active"
    } else {
        "suspended"
    };
    let now = chrono::Utc::now().to_rfc3339();
    if let Err(e) = conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, joined_at)
         VALUES (?1, ?2, ?3, 'member', ?4, ?5)",
        rusqlite::params![id, email, name, status, now],
    ) {
        let code = if e.to_string().to_lowercase().contains("unique") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return code.into_response();
    }
    (
        StatusCode::CREATED,
        Json(scim_user_json(&id, &email, &name, status == "active")),
    )
        .into_response()
}

async fn scim_delete_user(State(state): State<AppState>, AxumPath(id): AxumPath<String>) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    match conn.execute("DELETE FROM team_members WHERE id = ?1", [&id]) {
        Ok(0) => StatusCode::NOT_FOUND.into_response(),
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// Extract the primary value from a SCIM multi-valued attribute. Accepts a
/// plain string, `{ "value": "..." }` or an array of either.
fn scim_value_as_string(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Value::Object(map) => map
            .get("value")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        Value::Array(items) => items.iter().find_map(|item| scim_value_as_string(Some(item))),
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
struct ScimPatchOp {
    op: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    value: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct ScimPatchRequest {
    #[serde(default)]
    schemas: Vec<String>,
    /// SCIM uses `Operations`; JSON-Patch clients often send `ops`.
    #[serde(default, alias = "Operations", alias = "ops")]
    operations: Vec<ScimPatchOp>,
}

/// PATCH /scim/v2/Users/{id} — JSON-Patch-style `add`/`replace`/`remove`
/// operations on `active`, `role`, `userName` and `displayName`. `emails`
/// (including paths such as `emails[type eq \"work\"].value`) is accepted as a
/// scalar/object/array and updates the primary email. Role values are checked
/// against the roles the local RBAC module understands.
async fn scim_patch_user(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<ScimPatchRequest>,
) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    if !req.schemas.is_empty()
        && !req.schemas.iter().any(|schema| schema == SCIM_PATCH_SCHEMA)
    {
        return scim_error(StatusCode::BAD_REQUEST, "PATCH schemas must include PatchOp");
    }
    if req.operations.is_empty() {
        return scim_error(StatusCode::BAD_REQUEST, "PATCH requires at least one operation");
    }

    let (uid, mut email, mut name, mut role, mut status): (String, String, String, String, String) =
        match conn.query_row(
            "SELECT id, email, name, role, status FROM team_members WHERE id = ?1",
            [&id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        ) {
            Ok(row) => row,
            Err(_) => {
                return scim_error(StatusCode::NOT_FOUND, format!("SCIM user '{id}' not found"))
            }
        };

    for op in &req.operations {
        let op_name = op.op.trim().to_ascii_lowercase();
        if !matches!(op_name.as_str(), "add" | "replace" | "remove") {
            return scim_error(StatusCode::BAD_REQUEST, format!("Unsupported PATCH op: {}", op.op));
        }
        let path = op.path.as_deref().unwrap_or("").trim();
        let normalized = path.trim_start_matches('/').to_ascii_lowercase();
        match normalized.as_str() {
            "active" => {
                if op_name == "remove" {
                    status = "suspended".to_string();
                } else {
                    match op.value.as_ref().and_then(Value::as_bool) {
                        Some(active) => {
                            status = if active { "active" } else { "suspended" }.to_string()
                        }
                        None => {
                            return scim_error(
                                StatusCode::BAD_REQUEST,
                                "PATCH path 'active' requires a boolean value",
                            )
                        }
                    }
                }
            }
            "role" => {
                if op_name == "remove" {
                    role = "member".to_string();
                } else {
                    let candidate = op
                        .value
                        .as_ref()
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    if !SCIM_GROUP_ROLES.contains(&candidate.as_str()) {
                        return scim_error(
                            StatusCode::BAD_REQUEST,
                            format!("Unsupported SCIM role: {candidate}"),
                        );
                    }
                    role = candidate;
                }
            }
            "username" => {
                if op_name == "remove" {
                    return scim_error(StatusCode::BAD_REQUEST, "userName cannot be removed");
                }
                match scim_value_as_string(op.value.as_ref()) {
                    Some(value) => email = value,
                    None => {
                        return scim_error(StatusCode::BAD_REQUEST, "userName requires a value")
                    }
                }
            }
            "displayname" => {
                if op_name == "remove" {
                    name = email.clone();
                } else {
                    match scim_value_as_string(op.value.as_ref()) {
                        Some(value) => name = value,
                        None => {
                            return scim_error(StatusCode::BAD_REQUEST, "displayName requires a value")
                        }
                    }
                }
            }
            p if p == "emails" || p.starts_with("emails.") || p.starts_with("emails[") => {
                if op_name == "remove" {
                    return scim_error(StatusCode::BAD_REQUEST, "The primary email cannot be removed");
                }
                match scim_value_as_string(op.value.as_ref()) {
                    Some(value) => email = value,
                    None => return scim_error(StatusCode::BAD_REQUEST, "emails requires a value"),
                }
            }
            _ => {
                return scim_error(
                    StatusCode::BAD_REQUEST,
                    format!("Unsupported PATCH path: {path}"),
                )
            }
        }
    }

    if let Err(e) = conn.execute(
        "UPDATE team_members SET email = ?1, name = ?2, role = ?3, status = ?4 WHERE id = ?5",
        rusqlite::params![email, name, role, status, uid],
    ) {
        let code = if e.to_string().to_lowercase().contains("unique") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return scim_error(code, format!("Could not update SCIM user: {e}"));
    }
    Json(scim_user_json(&uid, &email, &name, status == "active")).into_response()
}

/// GET /scim/v2/Groups — role-backed groups derived from the live roster.
async fn scim_list_groups(State(state): State<AppState>) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let mut stmt = match conn.prepare("SELECT id, email, role FROM team_members ORDER BY email") {
        Ok(s) => s,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let rows = match stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    }) {
        Ok(r) => r,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let mut by_role: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for row in rows.flatten() {
        by_role.entry(row.2).or_default().push((row.0, row.1));
    }
    let groups = SCIM_GROUP_ROLES
        .iter()
        .map(|role| {
            scim_group_json(
                role,
                by_role.get(*role).map(Vec::as_slice).unwrap_or(&[]),
            )
        })
        .collect();
    scim_list(groups)
}

/// GET /scim/v2/Groups/{id} — `id` is `team-role-<role>`.
async fn scim_get_group(State(state): State<AppState>, AxumPath(id): AxumPath<String>) -> Response {
    let conn = match scim_guard(&state) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let role = id
        .strip_prefix("team-role-")
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !SCIM_GROUP_ROLES.contains(&role.as_str()) {
        return scim_error(StatusCode::NOT_FOUND, format!("SCIM group '{id}' not found"));
    }
    let mut stmt = match conn.prepare(
        "SELECT id, email FROM team_members WHERE lower(role) = ?1 ORDER BY email",
    ) {
        Ok(s) => s,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let members = match stmt.query_map([&role], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) {
        Ok(rows) => rows.flatten().collect::<Vec<_>>(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    Json(scim_group_json(&role, &members)).into_response()
}

/// GET /scim/v2/ServiceProviderConfig — RFC 7644 §4 capability document.
async fn scim_service_provider_config(State(state): State<AppState>) -> Response {
    if let Err(response) = scim_guard(&state) {
        return response;
    }
    Json(json!({
        "schemas": [SCIM_SERVICE_PROVIDER_SCHEMA],
        "documentationUri": "/scim/v2/Schemas",
        "patch": { "supported": true },
        "bulk": { "supported": false, "maxOperations": 0, "maxPayloadSize": 0 },
        "filter": { "supported": true, "maxResults": 200 },
        "changePassword": { "supported": false },
        "sort": { "supported": false },
        "etag": { "supported": false },
        "authenticationSchemes": [{
            "type": "oauthbearertoken",
            "name": "OAuth Bearer Token",
            "description": "Team-host bearer token supplied in the Authorization header",
            "specUri": "https://www.rfc-editor.org/rfc/rfc6750",
            "primary": true,
        }],
        "meta": {
            "resourceType": "ServiceProviderConfig",
            "location": "/scim/v2/ServiceProviderConfig",
        },
    }))
    .into_response()
}

/// GET /scim/v2/ResourceTypes — RFC 7644 §4 resource-type catalogue.
async fn scim_resource_types(State(state): State<AppState>) -> Response {
    if let Err(response) = scim_guard(&state) {
        return response;
    }
    scim_list(vec![
        json!({
            "schemas": [SCIM_RESOURCE_TYPE_SCHEMA],
            "id": "User",
            "name": "User",
            "description": "Team member provisioned through SCIM",
            "endpoint": "/scim/v2/Users",
            "schema": SCIM_USER_SCHEMA,
            "schemaExtensions": [],
            "meta": { "resourceType": "ResourceType", "location": "/scim/v2/ResourceTypes/User" },
        }),
        json!({
            "schemas": [SCIM_RESOURCE_TYPE_SCHEMA],
            "id": "Group",
            "name": "Group",
            "description": "Read-only role-backed team group",
            "endpoint": "/scim/v2/Groups",
            "schema": SCIM_GROUP_SCHEMA,
            "schemaExtensions": [],
            "meta": { "resourceType": "ResourceType", "location": "/scim/v2/ResourceTypes/Group" },
        }),
    ])
}

/// GET /scim/v2/Schemas — the core User and Group schema definitions.
async fn scim_schemas(State(state): State<AppState>) -> Response {
    if let Err(response) = scim_guard(&state) {
        return response;
    }
    let attribute = |name: &str, kind: &str, required: bool| {
        json!({
            "name": name,
            "type": kind,
            "multiValued": false,
            "required": required,
            "caseExact": false,
            "mutability": "readWrite",
            "returned": "default",
            "uniqueness": "none",
        })
    };
    scim_list(vec![
        json!({
            "schemas": [SCIM_SCHEMA_SCHEMA],
            "id": SCIM_USER_SCHEMA,
            "name": "User",
            "description": "OpenLLM team member",
            "attributes": [
                attribute("userName", "string", true),
                attribute("displayName", "string", false),
                attribute("active", "boolean", false),
                attribute("role", "string", false),
            ],
            "meta": { "resourceType": "Schema", "location": "/scim/v2/Schemas/User" },
        }),
        json!({
            "schemas": [SCIM_SCHEMA_SCHEMA],
            "id": SCIM_GROUP_SCHEMA,
            "name": "Group",
            "description": "Role-backed team group (read-only)",
            "attributes": [
                attribute("displayName", "string", true),
                json!({
                    "name": "members",
                    "type": "complex",
                    "multiValued": true,
                    "required": false,
                    "caseExact": false,
                    "mutability": "readOnly",
                    "returned": "default",
                    "uniqueness": "none",
                    "subAttributes": [
                        attribute("value", "string", true),
                        attribute("display", "string", false),
                        attribute("$ref", "reference", false),
                    ],
                }),
            ],
            "meta": { "resourceType": "Schema", "location": "/scim/v2/Schemas/Group" },
        }),
    ])
}

fn scim_status_value(db_path: &std::path::Path) -> Result<Value, String> {
    let conn = open_native_connection(db_path).map_err(|e| format!("DB error: {e}"))?;
    ensure_team_schema(&conn)?;
    Ok(json!({
        "enabled": scim_enabled(&conn),
        "endpoint": "/scim/v2/Users",
        "last_sync_at": Value::Null,
        "last_error": Value::Null,
    }))
}

/// Tauri command: current SCIM 2.0 provisioning state.
#[tauri::command(rename_all = "snake_case")]
pub fn scim_status(db_path: tauri::State<'_, PathBuf>) -> Result<Value, String> {
    scim_status_value(db_path.as_path())
}

/// Gate SCIM runtime changes the same way other governance writes are gated:
/// a Team-tier licence plus `policy:write` from the licence-derived actor. On a
/// standalone install `require_actor_permission` logs a WARN and keeps the
/// local-operator behaviour.
pub fn require_scim_admin(db_path: &std::path::Path) -> Result<(), String> {
    let conn = rbac::open_governance_db(db_path)?;
    let actor = rbac::resolve_authoritative_claim(&conn);
    rbac::require_actor_permission(&conn, &actor, rbac::Permission::PolicyWrite)
        .map_err(|e| e.to_string())
}

/// Tauri command: enable or disable the SCIM 2.0 endpoint at runtime.
#[tauri::command(rename_all = "snake_case")]
pub fn scim_set_enabled(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    enabled: bool,
) -> Result<Value, String> {
    license_manager.require_feature(crate::license_manager::Feature::SettingsEnforcement)?;
    require_scim_admin(db_path.as_path())?;
    let conn = open_native_connection(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    ensure_team_schema(&conn)?;
    set_scim_enabled(&conn, enabled)?;
    scim_status_value(db_path.as_path())
}

// ---------------------------------------------------------------------------
// O2 — Fleet task HTTP API
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct FleetCreateTaskRequest {
    pub title: String,
    pub prompt: String,
    /// Untrusted on a governed install: `fleet_tasks::effective_actor` replaces
    /// it with the authoritative (licence-derived) identity there.
    #[serde(default)]
    pub created_by: Option<String>,
    pub max_attempts: Option<i64>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FleetListTasksQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct FleetClaimTaskRequest {
    pub node: String,
    #[serde(default)]
    pub actor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FleetCompleteTaskRequest {
    pub result: String,
    #[serde(default)]
    pub actor: Option<String>,
}

fn fleet_api_error(status: StatusCode, message: String) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

/// Claim a *specific* queued task by id.
///
/// `fleet_tasks::claim_task` only exposes the oldest-queued variant, so this
/// HTTP-only helper applies the same lease transition scoped to `:id`. It still
/// funnels lease reclamation through the queue module's pure function.
fn fleet_claim_task_by_id(
    conn: &Connection,
    id: &str,
    node: &str,
    actor: &str,
) -> Result<Option<crate::fleet_tasks::FleetTask>, String> {
    crate::fleet_tasks::ensure_tables(conn)?;
    crate::fleet_tasks::requeue_expired_leases(conn)?;
    let actor = actor.trim();
    let node = node.trim();
    if actor.is_empty() || node.is_empty() {
        return Err("A valid actor and node id are required to claim a task.".to_string());
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("DB error: {e}"))?;
    let now = chrono::Utc::now().to_rfc3339();
    let lease_until = (chrono::Utc::now() + chrono::Duration::seconds(300)).to_rfc3339();
    let changed = tx
        .execute(
            "UPDATE fleet_tasks SET status = 'running', assigned_node = ?1, \
             lease_until = ?2, claimed_by = ?3, updated_at = ?4 \
             WHERE id = ?5 AND status = 'queued' AND attempts < max_attempts",
            rusqlite::params![node, lease_until, actor, now, id],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    if changed == 0 {
        tx.commit().map_err(|e| format!("DB error: {e}"))?;
        return Ok(None);
    }
    let task = tx
        .query_row(
            "SELECT id, title, prompt, status, assigned_node, created_by, created_at, \
             updated_at, result, error, attempts, max_attempts, idempotency_key, \
             lease_until, claimed_by FROM fleet_tasks WHERE id = ?1",
            rusqlite::params![id],
            |row| {
                Ok(crate::fleet_tasks::FleetTask {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    prompt: row.get(2)?,
                    status: row.get(3)?,
                    assigned_node: row.get(4)?,
                    created_by: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                    result: row.get(8)?,
                    error: row.get(9)?,
                    attempts: row.get(10)?,
                    max_attempts: row.get(11)?,
                    idempotency_key: row.get(12)?,
                    lease_until: row.get(13)?,
                    claimed_by: row.get(14)?,
                })
            },
        )
        .map_err(|e| format!("DB error: {e}"))?;
    tx.commit().map_err(|e| format!("DB error: {e}"))?;
    Ok(Some(task))
}

async fn fleet_create_task_handler(
    State(state): State<AppState>,
    Json(req): Json<FleetCreateTaskRequest>,
) -> Response {
    let conn = match open_native_connection(&state.db_path) {
        Ok(conn) => conn,
        Err(e) => {
            return fleet_api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("DB error: {e}"))
        }
    };
    let actor = match crate::fleet_tasks::effective_actor(&conn, req.created_by.as_deref().unwrap_or("")) {
        Ok(actor) => actor,
        Err(e) => return fleet_api_error(StatusCode::FORBIDDEN, e),
    };
    if let Err(e) = crate::fleet_tasks::authorize(&conn, &actor, "fleet:task_create") {
        return fleet_api_error(StatusCode::FORBIDDEN, e);
    }
    match crate::fleet_tasks::create_task(
        &conn,
        &req.title,
        &req.prompt,
        &actor,
        req.max_attempts,
        req.idempotency_key.as_deref(),
    ) {
        Ok(task) => (StatusCode::CREATED, Json(task)).into_response(),
        Err(e) => fleet_api_error(StatusCode::BAD_REQUEST, e),
    }
}

async fn fleet_list_tasks_handler(
    State(state): State<AppState>,
    Query(query): Query<FleetListTasksQuery>,
) -> Response {
    let conn = match open_native_connection(&state.db_path) {
        Ok(conn) => conn,
        Err(e) => {
            return fleet_api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("DB error: {e}"))
        }
    };
    let actor = match crate::fleet_tasks::effective_actor(&conn, "") {
        Ok(actor) => actor,
        Err(e) => return fleet_api_error(StatusCode::FORBIDDEN, e),
    };
    if let Err(e) = crate::fleet_tasks::authorize(&conn, &actor, "fleet:task_read") {
        return fleet_api_error(StatusCode::FORBIDDEN, e);
    }
    match crate::fleet_tasks::list_tasks(&conn, query.status.as_deref(), query.limit) {
        Ok(tasks) => Json(tasks).into_response(),
        Err(e) => fleet_api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn fleet_claim_task_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<FleetClaimTaskRequest>,
) -> Response {
    let conn = match open_native_connection(&state.db_path) {
        Ok(conn) => conn,
        Err(e) => {
            return fleet_api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("DB error: {e}"))
        }
    };
    let actor = match crate::fleet_tasks::effective_actor(&conn, req.actor.as_deref().unwrap_or("")) {
        Ok(actor) => actor,
        Err(e) => return fleet_api_error(StatusCode::FORBIDDEN, e),
    };
    if let Err(e) = crate::fleet_tasks::authorize(&conn, &actor, "fleet:task_create") {
        return fleet_api_error(StatusCode::FORBIDDEN, e);
    }
    match fleet_claim_task_by_id(&conn, &id, &req.node, &actor) {
        Ok(Some(task)) => Json(task).into_response(),
        Ok(None) => fleet_api_error(
            StatusCode::NOT_FOUND,
            "Fleet task not found or not queued.".to_string(),
        ),
        Err(e) => fleet_api_error(StatusCode::BAD_REQUEST, e),
    }
}

async fn fleet_complete_task_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<FleetCompleteTaskRequest>,
) -> Response {
    let conn = match open_native_connection(&state.db_path) {
        Ok(conn) => conn,
        Err(e) => {
            return fleet_api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("DB error: {e}"))
        }
    };
    let actor = match crate::fleet_tasks::effective_actor(&conn, req.actor.as_deref().unwrap_or("")) {
        Ok(actor) => actor,
        Err(e) => return fleet_api_error(StatusCode::FORBIDDEN, e),
    };
    if let Err(e) = crate::fleet_tasks::authorize(&conn, &actor, "fleet:task_create") {
        return fleet_api_error(StatusCode::FORBIDDEN, e);
    }
    match crate::fleet_tasks::complete_task(&conn, &id, &req.result, &actor) {
        Ok(task) => Json(task).into_response(),
        Err(e) => fleet_api_error(StatusCode::BAD_REQUEST, e),
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{is_team_admin, TeamMember, TeamRole};

    fn in_memory_db_path() -> std::path::PathBuf {
        // In-memory connections cannot be reopened by path, so tests use the
        // lower-level Connection-based helpers directly and exercise the push
        // path by registering clients against an in-memory host instance.
        std::path::PathBuf::from(":memory:")
    }

    fn make_config(updated_at: i64) -> TeamEnforcementConfig {
        TeamEnforcementConfig {
            force_local_only: true,
            enforce_shared_model_host: true,
            shared_model_host_url: Some("http://host.local:9876".to_string()),
            allowed_models: Some(vec!["llama3.1".to_string(), "qwen2.5".to_string()]),
            blocked_cloud_providers: Some(vec!["openai".to_string()]),
            endpoint_id: None,
            endpoint: None,
            updated_at,
        }
    }

    #[test]
    fn push_team_enforcement() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        ensure_tables(&std::path::PathBuf::from(":memory:")).ok();
        // Create the table directly since ensure_tables uses a separate connection.
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_enforcement_config (
                team_id TEXT PRIMARY KEY,
                config TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();

        let host = TeamHost::new(std::path::PathBuf::from(":memory:"));
        let (tx1, mut rx1) = mpsc::unbounded_channel();
        let (tx2, mut rx2) = mpsc::unbounded_channel();
        host.register_client("client-1".to_string(), tx1);
        host.register_client("client-2".to_string(), tx2);

        let config = make_config(1_700_000_000_000);
        set_team_enforcement_config(&conn, &config).unwrap();
        let delivered = host.broadcast_message(HostMessage::EnforcementConfigUpdate(config.clone()));

        let persisted = get_team_enforcement_config(&conn).unwrap();
        assert_eq!(persisted, config);
        assert_eq!(delivered, 2);

        let msg1 = rx1.try_recv().expect("client-1 should receive push");
        let msg2 = rx2.try_recv().expect("client-2 should receive push");
        assert_eq!(msg1, HostMessage::EnforcementConfigUpdate(config.clone()));
        assert_eq!(msg2, HostMessage::EnforcementConfigUpdate(config));
    }

    mod endpoint_tests {
        use super::*;
        use rusqlite::Connection;

        fn sample_endpoint(id: &str) -> SharedInferenceEndpoint {
            SharedInferenceEndpoint {
                id: id.to_string(),
                backend: InferenceBackend::Vllm,
                name: "Team vLLM".to_string(),
                base_url: "http://gpu-1:8000/v1".to_string(),
                model: "Qwen/Qwen2.5-7B-Instruct".to_string(),
                api_key: Some("sk-test".to_string()),
                health_url: None,
                created_at: 1,
                updated_at: 2,
            }
        }

        #[test]
        fn crud_shared_inference_endpoint() {
            let conn = Connection::open_in_memory().expect("in-memory db");
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS shared_inference_endpoints (
                id TEXT PRIMARY KEY,
                backend TEXT NOT NULL DEFAULT 'llama_cpp',
                name TEXT NOT NULL,
                base_url TEXT NOT NULL,
                model TEXT NOT NULL,
                api_key TEXT,
                health_url TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );",
            )
            .unwrap();

            let ep = sample_endpoint("ep-1");
            save_shared_inference_endpoint(&conn, &ep).unwrap();

            let list = list_shared_inference_endpoints(&conn).unwrap();
            assert_eq!(list.len(), 1);
            assert_eq!(list[0].id, "ep-1");
            assert_eq!(list[0].backend, InferenceBackend::Vllm);

            let fetched = get_shared_inference_endpoint(&conn, "ep-1")
                .unwrap()
                .expect("exists");
            assert_eq!(fetched.model, ep.model);
            assert_eq!(fetched.api_key, ep.api_key);

            let mut updated = ep.clone();
            updated.name = "Updated".to_string();
            updated.updated_at = 3;
            save_shared_inference_endpoint(&conn, &updated).unwrap();

            let fetched2 = get_shared_inference_endpoint(&conn, "ep-1")
                .unwrap()
                .expect("exists");
            assert_eq!(fetched2.name, "Updated");

            delete_shared_inference_endpoint(&conn, "ep-1").unwrap();
            assert!(get_shared_inference_endpoint(&conn, "ep-1").unwrap().is_none());
        }

        #[test]
        fn update_team_enforcement_config_embeds_endpoint() {
            let dir = tempfile::tempdir().unwrap();
            let db_path = dir.path().join("test.db");
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS shared_inference_endpoints (
                id TEXT PRIMARY KEY,
                backend TEXT NOT NULL DEFAULT 'llama_cpp',
                name TEXT NOT NULL,
                base_url TEXT NOT NULL,
                model TEXT NOT NULL,
                api_key TEXT,
                health_url TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS team_enforcement_config (
                team_id TEXT PRIMARY KEY,
                config TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
            )
            .unwrap();

            let ep = sample_endpoint("ep-2");
            save_shared_inference_endpoint(&conn, &ep).unwrap();
            drop(conn);

            let config = TeamEnforcementConfig {
                force_local_only: false,
                enforce_shared_model_host: true,
                shared_model_host_url: Some("http://gpu-1:8000/v1".to_string()),
                allowed_models: None,
                blocked_cloud_providers: None,
                endpoint_id: Some("ep-2".to_string()),
                endpoint: None,
                updated_at: 1000,
            };

            let result =
                update_team_enforcement_config(&db_path, config, None, Some("test")).unwrap();
            assert!(result.endpoint.is_some());
            assert_eq!(result.endpoint.as_ref().unwrap().id, "ep-2");
        }
    }

    #[test]
    fn role_parsing_roundtrip() {
        use std::str::FromStr;
        assert_eq!(TeamRole::from_str("admin").unwrap(), TeamRole::Admin);
        assert_eq!(TeamRole::from_str("member").unwrap(), TeamRole::Member);
        assert_eq!(TeamRole::from_str("viewer").unwrap(), TeamRole::Viewer);
        assert!(TeamRole::from_str("superuser").is_err());
        assert_eq!(TeamRole::default(), TeamRole::Member);
    }

    #[test]
    fn role_admin_check_allows_admin() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS user_profile (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                status TEXT NOT NULL DEFAULT 'active',
                invite_token TEXT,
                joined_at TEXT NOT NULL,
                last_active TEXT
            );"
        ).unwrap();
        conn.execute(
            "INSERT INTO user_profile (id, name, email) VALUES (1, 'Owner', 'owner@example.com')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'owner@example.com', 'Owner', 'admin', 'active', '2026-01-01T00:00:00Z')",
            [],
        ).unwrap();
        assert!(is_team_admin(&conn).expect("query should succeed"));
    }

    #[test]
    fn role_member_is_not_admin() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS user_profile (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                status TEXT NOT NULL DEFAULT 'active',
                invite_token TEXT,
                joined_at TEXT NOT NULL,
                last_active TEXT
            );"
        ).unwrap();
        conn.execute(
            "INSERT INTO user_profile (id, name, email) VALUES (1, 'Member', 'member@example.com')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'member@example.com', 'Member', 'member', 'active', '2026-01-01T00:00:00Z')",
            [],
        ).unwrap();
        assert!(!is_team_admin(&conn).expect("query should succeed"));
    }

    #[test]
    fn role_no_profile_defaults_to_not_admin() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        assert!(!is_team_admin(&conn).expect("query should succeed"));
    }

    mod scim_tests {
        use super::*;
        use axum::body::to_bytes;
        use axum::http::{header, Request};
        use tower::ServiceExt;

        fn scim_db() -> (tempfile::TempDir, PathBuf) {
            let dir = tempfile::tempdir().unwrap();
            let db = dir.path().join("team.db");
            let conn = open_team_database(&db).unwrap();
            set_scim_enabled(&conn, true).unwrap();
            (dir, db)
        }

        async fn call(
            router: Router,
            method: &str,
            uri: &str,
            body: Option<&str>,
            token: &str,
        ) -> Response {
            let builder = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::AUTHORIZATION, format!("Bearer {token}"));
            let req = if let Some(b) = body {
                builder
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(b.to_string()))
                    .unwrap()
            } else {
                builder.body(Body::empty()).unwrap()
            };
            router.oneshot(req).await.unwrap()
        }

        #[tokio::test]
        async fn scim_crud_users_is_bearer_gated() {
            let (_dir, db) = scim_db();
            let state = AppState::new(db, Arc::new("secret-token".to_string()));
            let router = create_router(state);

            // Missing bearer token is rejected before any handler runs.
            let resp = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/scim/v2/Users")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

            let resp = call(router.clone(), "GET", "/scim/v2/Users", None, "secret-token").await;
            assert_eq!(resp.status(), StatusCode::OK);
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(v["totalResults"], 0);

            let payload = r#"{"schemas":["urn:ietf:params:scim:schemas:core:2.0:User"],"userName":"scim@example.com","displayName":"SCIM User","active":true}"#;
            let resp = call(
                router.clone(),
                "POST",
                "/scim/v2/Users",
                Some(payload),
                "secret-token",
            )
            .await;
            assert_eq!(resp.status(), StatusCode::CREATED);
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            let id = v["id"].as_str().unwrap().to_string();
            assert_eq!(v["userName"], "scim@example.com");

            let uri = format!("/scim/v2/Users/{id}");
            let resp = call(router.clone(), "GET", &uri, None, "secret-token").await;
            assert_eq!(resp.status(), StatusCode::OK);

            let resp = call(router.clone(), "GET", "/scim/v2/Users", None, "secret-token").await;
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(v["totalResults"], 1);

            let resp = call(router.clone(), "DELETE", &uri, None, "secret-token").await;
            assert_eq!(resp.status(), StatusCode::NO_CONTENT);
            let resp = call(router, "GET", &uri, None, "secret-token").await;
            assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        }

        #[tokio::test]
        async fn scim_returns_404_when_disabled() {
            let dir = tempfile::tempdir().unwrap();
            let db = dir.path().join("team.db");
            let conn = open_team_database(&db).unwrap();
            set_scim_enabled(&conn, false).unwrap();
            let state = AppState::new(db, Arc::new("secret-token".to_string()));
            let router = create_router(state);
            for uri in [
                "/scim/v2/Users",
                "/scim/v2/Groups",
                "/scim/v2/ServiceProviderConfig",
                "/scim/v2/ResourceTypes",
                "/scim/v2/Schemas",
            ] {
                let resp = call(router.clone(), "GET", uri, None, "secret-token").await;
                assert_eq!(resp.status(), StatusCode::NOT_FOUND, "disabled endpoint {uri}");
            }
        }

        #[tokio::test]
        async fn scim_metadata_and_groups_are_bearer_gated_and_populated() {
            let (_dir, db) = scim_db();
            let conn = open_team_database(&db).unwrap();
            conn.execute(
                "INSERT INTO team_members (id, email, name, role, status, joined_at)
                 VALUES ('m1', 'admin@example.com', 'Admin', 'admin', 'active', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            drop(conn);
            let router = create_router(AppState::new(db, Arc::new("secret-token".to_string())));

            // The shared middleware protects the new endpoints too.
            let resp = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/scim/v2/ServiceProviderConfig")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

            for (uri, schema) in [
                (
                    "/scim/v2/ServiceProviderConfig",
                    SCIM_SERVICE_PROVIDER_SCHEMA,
                ),
                ("/scim/v2/ResourceTypes", SCIM_LIST_SCHEMA),
                ("/scim/v2/Schemas", SCIM_LIST_SCHEMA),
                ("/scim/v2/Groups", SCIM_LIST_SCHEMA),
            ] {
                let resp = call(router.clone(), "GET", uri, None, "secret-token").await;
                assert_eq!(resp.status(), StatusCode::OK, "endpoint {uri}");
                let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
                let v: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(v["schemas"][0], schema, "schema for {uri}");
                if uri == "/scim/v2/ServiceProviderConfig" {
                    assert_eq!(v["patch"]["supported"], true);
                    assert_eq!(v["authenticationSchemes"][0]["type"], "oauthbearertoken");
                }
            }

            let resp = call(router.clone(), "GET", "/scim/v2/Groups", None, "secret-token").await;
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(v["totalResults"], 4);
            let admins = v["Resources"]
                .as_array()
                .unwrap()
                .iter()
                .find(|g| g["displayName"] == "Admins")
                .expect("Admins group is listed");
            assert_eq!(admins["schemas"][0], SCIM_GROUP_SCHEMA);
            assert_eq!(admins["members"][0]["value"], "m1");

            let resp = call(
                router.clone(),
                "GET",
                "/scim/v2/Groups/team-role-admin",
                None,
                "secret-token",
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(v["id"], "team-role-admin");
            assert_eq!(v["members"][0]["display"], "admin@example.com");

            let resp = call(
                router,
                "GET",
                "/scim/v2/Groups/not-a-role",
                None,
                "secret-token",
            )
            .await;
            assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        }

        #[tokio::test]
        async fn scim_patch_user_replaces_active_role_and_adds_email() {
            let (_dir, db) = scim_db();
            let router = create_router(AppState::new(db, Arc::new("secret-token".to_string())));
            let payload = r#"{"schemas":["urn:ietf:params:scim:schemas:core:2.0:User"],"userName":"patch@example.com","displayName":"Patch User","active":true}"#;
            let resp = call(
                router.clone(),
                "POST",
                "/scim/v2/Users",
                Some(payload),
                "secret-token",
            )
            .await;
            assert_eq!(resp.status(), StatusCode::CREATED);
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            let id = v["id"].as_str().unwrap().to_string();
            let uri = format!("/scim/v2/Users/{id}");

            let patch = r#"{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[
                {"op":"replace","path":"active","value":false},
                {"op":"replace","path":"role","value":"admin"},
                {"op":"add","path":"emails","value":{"value":"new@example.com","primary":true}}
            ]}"#;
            let resp = call(
                router.clone(),
                "PATCH",
                &uri,
                Some(patch),
                "secret-token",
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK, "PATCH must return the updated user");
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(v["active"], false);
            assert_eq!(v["userName"], "new@example.com");

            // The role change is visible through the group resource.
            let resp = call(
                router.clone(),
                "GET",
                "/scim/v2/Groups/team-role-admin",
                None,
                "secret-token",
            )
            .await;
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert!(v["members"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["value"] == id));

            // Invalid paths/ops are SCIM errors, unknown users are 404.
            let bad = r#"{"Operations":[{"op":"replace","path":"unknown","value":true}]}"#;
            let resp = call(router.clone(), "PATCH", &uri, Some(bad), "secret-token").await;
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
            let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            let v: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(v["schemas"][0], SCIM_ERROR_SCHEMA);
            assert_eq!(v["status"], "400");

            let resp = call(
                router,
                "PATCH",
                "/scim/v2/Users/does-not-exist",
                Some(patch),
                "secret-token",
            )
            .await;
            assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        }
    }

    mod fleet_route_tests {
        use super::*;
        use axum::body::to_bytes;
        use axum::http::{header, Request};
        use tower::ServiceExt;

        async fn call(
            router: Router,
            method: &str,
            uri: &str,
            body: Option<&str>,
            token: Option<&str>,
        ) -> Response {
            let mut builder = Request::builder().method(method).uri(uri);
            if let Some(token) = token {
                builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
            }
            let req = if let Some(body) = body {
                builder
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap()
            } else {
                builder.body(Body::empty()).unwrap()
            };
            router.oneshot(req).await.unwrap()
        }

        async fn body_json(resp: Response) -> Value {
            let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice(&bytes).unwrap()
        }

        #[tokio::test]
        async fn fleet_task_routes_are_bearer_gated() {
            let dir = tempfile::tempdir().unwrap();
            let db = dir.path().join("fleet.db");
            let router = create_router(AppState::new(db, Arc::new("fleet-token".to_string())));
            for (method, uri) in [
                ("POST", "/fleet/tasks"),
                ("GET", "/fleet/tasks"),
                ("POST", "/fleet/tasks/x/claim"),
                ("POST", "/fleet/tasks/x/complete"),
            ] {
                let resp = call(router.clone(), method, uri, None, None).await;
                assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{method} {uri}");
                let resp = call(router.clone(), method, uri, None, Some("wrong-token")).await;
                assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{method} {uri}");
            }
        }

        #[tokio::test]
        async fn fleet_task_routes_create_list_claim_complete() {
            let dir = tempfile::tempdir().unwrap();
            let db = dir.path().join("fleet.db");
            let router = create_router(AppState::new(db, Arc::new("fleet-token".to_string())));

            let create = r#"{"title":"rotate keys","prompt":"rotate the signing keys","created_by":"admin@example.com"}"#;
            let resp = call(
                router.clone(),
                "POST",
                "/fleet/tasks",
                Some(create),
                Some("fleet-token"),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::CREATED);
            let task = body_json(resp).await;
            let id = task["id"].as_str().unwrap().to_string();
            assert_eq!(task["status"], "queued");

            let resp = call(
                router.clone(),
                "GET",
                "/fleet/tasks",
                None,
                Some("fleet-token"),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let list = body_json(resp).await;
            assert_eq!(list.as_array().unwrap().len(), 1);

            let claim = format!(
                r#"{{"node":"node-1","actor":"admin@example.com"}}"#
            );
            let resp = call(
                router.clone(),
                "POST",
                &format!("/fleet/tasks/{id}/claim"),
                Some(&claim),
                Some("fleet-token"),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let claimed = body_json(resp).await;
            assert_eq!(claimed["id"], id);
            assert_eq!(claimed["status"], "running");
            assert_eq!(claimed["claimed_by"], "admin@example.com");

            let complete = r#"{"result":"done","actor":"admin@example.com"}"#;
            let resp = call(
                router.clone(),
                "POST",
                &format!("/fleet/tasks/{id}/complete"),
                Some(complete),
                Some("fleet-token"),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let done = body_json(resp).await;
            assert_eq!(done["status"], "completed");
            assert_eq!(done["result"], "done");

            // Claiming an already-completed task by id is a 404.
            let resp = call(
                router,
                "POST",
                &format!("/fleet/tasks/{id}/claim"),
                Some(&claim),
                Some("fleet-token"),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        }
    }
}

/// Ensure the shared-session table contains the columns used by both the
/// native IPC commands and the team-host HTTP API.
pub(crate) fn ensure_shared_sessions_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Enable shared-session foreign keys error: {e}"))?;
    // This helper is also called defensively by IPC commands, so do not rely
    // solely on startup ordering for the parent table.
    crate::coding_commands::ensure_agent_tables_unconditional(conn)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            owner_id TEXT NOT NULL DEFAULT 'admin',
            title TEXT NOT NULL,
            permission TEXT NOT NULL DEFAULT 'view',
            owner_name TEXT NOT NULL DEFAULT 'admin',
            model_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'waiting',
            shared_at TEXT NOT NULL,
            FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
        );",
    )
    .map_err(|e| format!("Migration error: {e}"))?;

    for (column, definition) in [
        ("session_id", "TEXT NOT NULL DEFAULT ''"),
        ("owner_id", "TEXT NOT NULL DEFAULT 'admin'"),
        ("title", "TEXT NOT NULL DEFAULT ''"),
        ("permission", "TEXT NOT NULL DEFAULT 'view'"),
        ("owner_name", "TEXT NOT NULL DEFAULT 'admin'"),
        ("model_name", "TEXT NOT NULL DEFAULT ''"),
        ("status", "TEXT NOT NULL DEFAULT 'waiting'"),
        ("shared_at", "TEXT NOT NULL DEFAULT ''"),
    ] {
        crate::commands::ensure_table_column(conn, "shared_sessions", column, definition)?;
    }

    let has_cascading_session_fk = conn
        .prepare("PRAGMA foreign_key_list(shared_sessions)")
        .map_err(|e| format!("Inspect shared-session foreign keys error: {e}"))?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|e| format!("Read shared-session foreign keys error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Parse shared-session foreign keys error: {e}"))?
        .iter()
        .any(|(table, from, to, action)| {
            table == "agent_sessions"
                && from == "session_id"
                && to == "id"
                && action.eq_ignore_ascii_case("CASCADE")
        });

    // Always clean orphans. For older tables without a FK, rebuild the table
    // so future session deletes cascade at the database level as well.
    conn.execute(
        "DELETE FROM shared_sessions
         WHERE NOT EXISTS (
             SELECT 1 FROM agent_sessions
             WHERE agent_sessions.id = shared_sessions.session_id
         )",
        [],
    )
    .map_err(|e| format!("Clean orphan shared sessions error: {e}"))?;

    if !has_cascading_session_fk {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("Begin shared-session FK repair error: {e}"))?;
        tx.execute_batch(
            "CREATE TABLE shared_sessions_repaired (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT 'admin',
                title TEXT NOT NULL,
                permission TEXT NOT NULL DEFAULT 'view',
                owner_name TEXT NOT NULL DEFAULT 'admin',
                model_name TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'waiting',
                shared_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
            );
            INSERT OR IGNORE INTO shared_sessions_repaired
                (id, session_id, owner_id, title, permission, owner_name, model_name, status, shared_at)
            SELECT id, session_id, owner_id, title, permission, owner_name, model_name, status, shared_at
            FROM shared_sessions;
            DROP TABLE shared_sessions;
            ALTER TABLE shared_sessions_repaired RENAME TO shared_sessions;
            CREATE INDEX idx_shared_sessions_session_id ON shared_sessions(session_id);",
        )
        .map_err(|e| format!("Repair shared-session foreign key error: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Commit shared-session FK repair error: {e}"))?;
    } else {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_shared_sessions_session_id
             ON shared_sessions(session_id)",
            [],
        )
        .map_err(|e| format!("Index shared sessions error: {e}"))?;
    }

    Ok(())
}

pub fn ensure_tables(db_path: &PathBuf) -> Result<(), String> {
    let conn = open_native_connection(db_path).map_err(|e| format!("DB error: {e}"))?;
    crate::db::ensure_complete_schema(&conn)?;
    gateway::ensure_gateway_schema(&conn)?;
    rbac::ensure_rbac_schema(&conn)?;
    Ok(())
}

#[cfg(test)]
mod schema_tests {
    use super::*;

    #[test]
    fn shared_sessions_repair_orphans_and_cascade_on_session_delete() {
        let conn = Connection::open_in_memory().expect("in-memory database");
        conn.execute_batch(
            "CREATE TABLE agent_sessions (
                id TEXT PRIMARY KEY,
                title TEXT,
                model_name TEXT,
                workspace_root TEXT,
                created_at TEXT,
                updated_at TEXT
            );
            CREATE TABLE shared_sessions (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                owner_id TEXT,
                title TEXT,
                shared_at TEXT
            );
            INSERT INTO agent_sessions (id, title, model_name, workspace_root, created_at, updated_at)
                VALUES ('session-1', 'Session', 'model', '/workspace', '1', '1');
            INSERT INTO shared_sessions (id, session_id, owner_id, title, shared_at)
                VALUES ('orphan-share', 'missing-session', 'owner', 'Orphan', '1');",
        )
        .expect("legacy team schema");

        ensure_shared_sessions_schema(&conn).expect("shared-session repair");

        let orphan_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM shared_sessions WHERE id = 'orphan-share'",
                [],
                |row| row.get(0),
            )
            .expect("orphan count");
        assert_eq!(orphan_count, 0);
        let has_cascade: bool = conn
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM pragma_foreign_key_list('shared_sessions')
                    WHERE \"table\" = 'agent_sessions'
                      AND \"from\" = 'session_id'
                      AND \"to\" = 'id'
                      AND on_delete = 'CASCADE'
                )",
                [],
                |row| row.get(0),
            )
            .expect("shared-session foreign key");
        assert!(has_cascade);

        conn.execute(
            "INSERT INTO shared_sessions
                (id, session_id, owner_id, title, permission, shared_at)
             VALUES ('share-1', 'session-1', 'owner', 'Shared', 'view', '1')",
            [],
        )
        .expect("shared session");
        conn.execute("DELETE FROM agent_sessions WHERE id = 'session-1'", [])
            .expect("session delete");
        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM shared_sessions WHERE id = 'share-1'",
                [],
                |row| row.get(0),
            )
        .expect("cascade count");
        assert_eq!(remaining, 0);
    }
}
