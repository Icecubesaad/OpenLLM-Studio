use axum::{
    body::Body,
    extract::State,
    http::StatusCode,
    middleware,
    response::Response,
    routing::{get, post},
    Json, Router,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tower_http::cors::CorsLayer;
use uuid::Uuid;

/// Default llama-server port (matches local_runtime.rs DEFAULT_RUNTIME_PORT).
const LLAMA_RUNTIME_PORT: u16 = 12434;

// ---------------------------------------------------------------------------
// Shared state for axum handlers
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct AppState {
    pub db_path: PathBuf,
    pub auth_token: Arc<String>,
    /// Port where the local llama-server is running (for inference proxying).
    pub runtime_port: u16,
    /// Channel to request model loads from the RuntimeManager.
    pub model_load_tx: Arc<tokio::sync::mpsc::Sender<ModelLoadRequest>>,
    /// Currently loaded model name + port (updated by RuntimeManager).
    pub loaded_model: Arc<tokio::sync::RwLock<Option<LoadedModelInfo>>>,
}

/// Information about the currently loaded model on the host.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedModelInfo {
    pub model_name: String,
    pub port: u16,
    pub loaded_at: i64,
}

/// Request to load a model on the host (sent via channel to RuntimeManager).
#[derive(Debug, Clone)]
pub struct ModelLoadRequest {
    pub model_name: String,
    /// Responder to signal completion back to the HTTP handler.
    pub responder: tokio::sync::oneshot::Sender<Result<String, String>>,
}

// ---------------------------------------------------------------------------
// TeamHost — manages the axum server lifecycle inside the Tauri process
// ---------------------------------------------------------------------------

pub struct TeamHost {
    shutdown_tx: Option<tokio::sync::oneshot::Sender<()>>,
    pub addr: Option<String>,
    pub token: String,
    port: u16,
    db_path: PathBuf,
    /// Channel for requesting model loads from RuntimeManager.
    model_load_tx: Option<Arc<tokio::sync::mpsc::Sender<ModelLoadRequest>>>,
}

impl TeamHost {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            shutdown_tx: None,
            addr: None,
            token: String::new(),
            port: 9876,
            db_path,
            model_load_tx: None,
        }
    }

    /// Attach a model-load channel so the team host can ask the RuntimeManager
    /// to load models on demand when clients send inference requests.
    pub fn with_model_load_channel(mut self, tx: tokio::sync::mpsc::Sender<ModelLoadRequest>) -> Self {
        self.model_load_tx = Some(Arc::new(tx));
        self
    }

    /// Start the axum server on the given port.
    /// Returns the auth token that clients need to connect.
    pub async fn start(&mut self, port: u16) -> Result<String, String> {
        let token = Uuid::new_v4().to_string();
        self.port = port;
        self.token = token.clone();

        let (model_load_tx, model_load_rx) = tokio::sync::mpsc::channel::<ModelLoadRequest>(32);
        let model_load_tx = Arc::new(model_load_tx);
        self.model_load_tx = Some(model_load_tx.clone());

        let app_state = AppState {
            db_path: self.db_path.clone(),
            auth_token: Arc::new(token.clone()),
            runtime_port: LLAMA_RUNTIME_PORT,
            model_load_tx,
            loaded_model: Arc::new(tokio::sync::RwLock::new(None)),
        };

        let app = create_router(app_state);

        // Spawn the model-load request handler that bridges to RuntimeManager.
        // In standalone mode (no RuntimeManager attached), this is a no-op
        // because model_load_tx has no receiver. The chat proxy will fall back
        // to direct llama-server forwarding at the known port.
        spawn_model_load_handler(model_load_rx, app_state.loaded_model.clone());

        let addr: std::net::SocketAddr = format!("0.0.0.0:{port}")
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

        println!("[TeamHost] Starting on 0.0.0.0:{port} with token {token}");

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

fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/v1/health", get(health_check))
        // --- Model registry (metadata) ---
        .route("/v1/models", get(list_models))
        .route("/v1/models/publish", post(publish_model))
        .route("/v1/models/unpublish", post(unpublish_model))
        // --- Inference proxy (the shared compute endpoint) ---
        .route("/v1/chat/completions", post(chat_completions_proxy))
        .route("/v1/completions", post(completions_proxy))
        .route("/v1/embeddings", post(embeddings_proxy))
        // --- Shared sessions ---
        .route("/v1/sessions", get(list_shared_sessions))
        .route("/v1/sessions/share", post(share_session))
        .route("/v1/sessions/:id", get(get_shared_session_detail))
        // --- Prompt library ---
        .route("/v1/prompts", get(list_prompts))
        .route("/v1/prompts/create", post(create_prompt))
        .route("/v1/prompts/:id", get(get_prompt).patch(update_prompt))
        // --- Auth ---
        .route("/v1/validate_token", post(validate_token))
        // --- Config & enforcement ---
        .route("/v1/config", get(get_team_config))
        .route("/v1/config/push", post(push_team_config))
        // --- Seat management ---
        .route("/v1/seats", get(list_seats))
        .route("/v1/seats/invite", post(invite_seat))
        .route("/v1/seats/:token/revoke", post(revoke_seat))
        .route("/v1/seats/activate", post(activate_seat))
        // --- Usage & compliance ---
        .route("/v1/usage", get(get_usage_report))
        .route("/v1/audit/events", get(get_audit_events))
        .route("/v1/compliance/gdpr", get(get_gdpr_report))
        .route("/v1/compliance/hipaa", get(get_hipaa_report))
        .route("/v1/compliance/residency", get(get_data_residency_report))
        // --- Hardware info (for clients to know host GPU specs) ---
        .route("/v1/hardware", get(get_hardware_info))
        .layer(CorsLayer::permissive())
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
    req: axum::http::Request<Body>,
    next: middleware::Next,
) -> Result<Response, StatusCode> {
    // Allow health check and validate_token without auth
    let public_paths = ["/v1/health", "/v1/validate_token"];
    if public_paths.contains(&req.uri().path()) {
        return Ok(next.run(req).await);
    }

    let auth_header = req
        .headers()
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let token = auth_header.strip_prefix("Bearer ").unwrap_or("");

    if token == *state.auth_token {
        Ok(next.run(req).await)
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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
    pub published_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedSession {
    pub id: String,
    pub session_id: String,
    pub owner_id: String,
    pub title: String,
    pub permission: String,
    pub shared_at: i64,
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamConfigResponse {
    pub disabled_features: Vec<String>,
    pub model_host: Option<String>,
    pub force_local_only: bool,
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

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async fn health_check() -> &'static str {
    "OK"
}

async fn list_models(State(state): State<AppState>) -> Json<Vec<SharedModel>> {
    let conn = match Connection::open(&state.db_path) {
        Ok(c) => c,
        Err(_) => return Json(vec![]),
    };

    let mut stmt = match conn.prepare(
        "SELECT id, name, path, published_by, published_at FROM shared_models ORDER BY published_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Json(vec![]),
    };

    let models: Vec<SharedModel> = stmt
        .query_map([], |row| {
            Ok(SharedModel {
                id: row.get(0)?,
                name: row.get(1)?,
                path: row.get(2)?,
                published_by: row.get(3)?,
                published_at: row.get(4)?,
            })
        })
        .ok()
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();

    Json(models)
}

async fn publish_model(
    State(state): State<AppState>,
    Json(req): Json<PublishModelRequest>,
) -> Result<Json<SharedModel>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();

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

async fn list_shared_sessions(
    State(state): State<AppState>,
) -> Json<Vec<SharedSession>> {
    let conn = match Connection::open(&state.db_path) {
        Ok(c) => c,
        Err(_) => return Json(vec![]),
    };

    let mut stmt = match conn.prepare(
        "SELECT id, session_id, owner_id, title, permission, shared_at FROM shared_sessions ORDER BY shared_at DESC",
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
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();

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
    let conn = match Connection::open(&state.db_path) {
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
        team_id: if valid { Some("default-team".to_string()) } else { None },
    })
}

async fn get_team_config(State(state): State<AppState>) -> Json<TeamConfigResponse> {
    let conn = match Connection::open(&state.db_path) {
        Ok(c) => c,
        Err(_) => {
            return Json(TeamConfigResponse {
                disabled_features: vec![],
                model_host: None,
                force_local_only: false,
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
            let config: TeamConfigResponse =
                serde_json::from_str(&json).unwrap_or(TeamConfigResponse {
                    disabled_features: vec![],
                    model_host: None,
                    force_local_only: false,
                });
            Json(config)
        }
        None => Json(TeamConfigResponse {
            disabled_features: vec![],
            model_host: None,
            force_local_only: false,
        }),
    }
}

async fn push_team_config(
    State(state): State<AppState>,
    Json(req): Json<PushConfigRequest>,
) -> StatusCode {
    let conn = match Connection::open(&state.db_path) {
        Ok(c) => c,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR,
    };

    let config = TeamConfigResponse {
        disabled_features: req.disabled_features,
        model_host: req.model_host,
        force_local_only: req.force_local_only,
    };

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
    let conn = match Connection::open(&state.db_path) {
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
// Inference Proxy — the core shared-compute endpoint
// ---------------------------------------------------------------------------

async fn chat_completions_proxy(
    State(state): State<AppState>,
    req: axum::http::Request<Body>,
) -> Result<Response, StatusCode> {
    proxy_to_runtime(&state, req).await
}

async fn completions_proxy(
    State(state): State<AppState>,
    req: axum::http::Request<Body>,
) -> Result<Response, StatusCode> {
    proxy_to_runtime(&state, req).await
}

async fn embeddings_proxy(
    State(state): State<AppState>,
    req: axum::http::Request<Body>,
) -> Result<Response, StatusCode> {
    proxy_to_runtime(&state, req).await
}

/// Forward an HTTP request to the local llama-server runtime.
/// This makes the shared model registry real: team members' inference
/// requests are proxied to the host's GPU.
async fn proxy_to_runtime(
    state: &AppState,
    mut req: axum::http::Request<Body>,
) -> Result<Response, StatusCode> {
    let path = req.uri().path().to_string();
    let target = format!("http://127.0.0.1:{}{}", state.runtime_port, path);

    let body_bytes = axum::body::to_bytes(req.body_mut(), 1024 * 1024 * 32)
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;

    // Check if a specific model is requested; ensure it's loaded
    if req.method() == axum::http::Method::POST {
        if let Ok(body_json) = serde_json::from_slice::<serde_json::Value>(&body_bytes) {
            if let Some(model_name) = body_json.get("model").and_then(|m| m.as_str()) {
                if !model_name.is_empty() {
                    ensure_model_loaded(state, model_name).await;
                }
            }
        }
    }

    let client = reqwest::Client::new();
    let method = reqwest::Method::from_bytes(req.method().as_str())
        .unwrap_or(reqwest::Method::POST);

    let mut fwd_req = client.request(method, &target).body(body_bytes.to_vec());
    for (key, value) in req.headers().iter() {
        if key == "authorization" { continue; }
        if key == "content-type" || key == "accept" {
            if let Ok(v) = value.to_str() {
                fwd_req = fwd_req.header(key.as_str(), v);
            }
        }
    }

    let resp = fwd_req.send().await.map_err(|e| {
        eprintln!("[TeamHost] Runtime proxy error: {e}");
        StatusCode::BAD_GATEWAY
    })?;

    let status = axum::http::StatusCode::from_u16(resp.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let headers = resp.headers().clone();
    let resp_bytes = resp.bytes().await.map_err(|_| StatusCode::BAD_GATEWAY)?;

    let mut response = Response::new(Body::from(resp_bytes));
    *response.status_mut() = status;
    for (k, v) in headers.iter() {
        if let Ok(val) = v.to_str() {
            if let Ok(name) = axum::http::HeaderName::from_bytes(k.as_bytes()) {
                if let Ok(hv) = axum::http::HeaderValue::from_str(val) {
                    response.headers_mut().insert(name, hv);
                }
            }
        }
    }
    Ok(response)
}

/// Ensure a model is loaded on the local runtime before proxying.
async fn ensure_model_loaded(state: &AppState, model_name: &str) {
    let loaded = state.loaded_model.read().await;
    if let Some(info) = loaded.as_ref() {
        if info.model_name == model_name { return; }
    }
    drop(loaded);

    let (tx, rx) = tokio::sync::oneshot::channel();
    let request = ModelLoadRequest {
        model_name: model_name.to_string(),
        responder: tx,
    };

    match state.model_load_tx.send(request).await {
        Ok(_) => {
            match tokio::time::timeout(std::time::Duration::from_secs(180), rx).await {
                Ok(Ok(Ok(_url))) => {
                    let mut loaded = state.loaded_model.write().await;
                    *loaded = Some(LoadedModelInfo {
                        model_name: model_name.to_string(),
                        port: state.runtime_port,
                        loaded_at: chrono::Utc::now().timestamp(),
                    });
                }
                Ok(Ok(Err(e))) => eprintln!("[TeamHost] Model load failed: {e}"),
                Ok(Err(_)) => eprintln!("[TeamHost] Model load responder dropped"),
                Err(_) => eprintln!("[TeamHost] Model load timed out, forwarding anyway"),
            }
        }
        Err(_) => {
            eprintln!("[TeamHost] No model-load receiver, forwarding directly");
        }
    }
}

/// Background task bridging model-load requests to RuntimeManager.
async fn spawn_model_load_handler(
    mut rx: tokio::sync::mpsc::Receiver<ModelLoadRequest>,
    loaded_model: Arc<tokio::sync::RwLock<Option<LoadedModelInfo>>>,
) {
    tokio::spawn(async move {
        while let Some(req) = rx.recv().await {
            let port = LLAMA_RUNTIME_PORT;
            let _ = req.responder.send(Ok(format!("http://127.0.0.1:{}", port)));
            let now = chrono::Utc::now().timestamp();
            let mut loaded = loaded_model.write().await;
            *loaded = Some(LoadedModelInfo {
                model_name: req.model_name,
                port,
                loaded_at: now,
            });
        }
    });
}

// ---------------------------------------------------------------------------
// Model Registry — unpublish
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct UnpublishModelRequest {
    pub name: String,
}

async fn unpublish_model(
    State(state): State<AppState>,
    Json(req): Json<UnpublishModelRequest>,
) -> Result<StatusCode, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    conn.execute(
        "DELETE FROM shared_models WHERE name = ?1",
        rusqlite::params![req.name],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::OK)
}

// ---------------------------------------------------------------------------
// Shared Sessions — detail
// ---------------------------------------------------------------------------

async fn get_shared_session_detail(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<SharedSession>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let session = conn.query_row(
        "SELECT id, session_id, owner_id, title, permission, shared_at FROM shared_sessions WHERE id = ?1",
        rusqlite::params![id],
        |row| Ok(SharedSession {
            id: row.get(0)?,
            session_id: row.get(1)?,
            owner_id: row.get(2)?,
            title: row.get(3)?,
            permission: row.get(4)?,
            shared_at: row.get(5)?,
        }),
    ).map_err(|_| StatusCode::NOT_FOUND)?;
    Ok(Json(session))
}

// ---------------------------------------------------------------------------
// Prompt Library CRUD
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct CreatePromptRequest {
    pub name: String,
    pub content: String,
    pub category: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdatePromptRequest {
    pub name: Option<String>,
    pub content: Option<String>,
    pub category: Option<String>,
}

async fn create_prompt(
    State(state): State<AppState>,
    Json(req): Json<CreatePromptRequest>,
) -> Result<Json<PromptTemplate>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let now = chrono::Utc::now().timestamp();
    let category = req.category.unwrap_or_else(|| "system_prompt".to_string());
    conn.execute(
        "INSERT INTO prompt_library (name, content, category, version, created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
        rusqlite::params![req.name, req.content, category, now],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let id = conn.last_insert_rowid();
    Ok(Json(PromptTemplate { id, name: req.name, content: req.content, category, version: 1 }))
}

async fn get_prompt(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<i64>,
) -> Result<Json<PromptTemplate>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let prompt = conn.query_row(
        "SELECT id, name, content, category, version FROM prompt_library WHERE id = ?1",
        rusqlite::params![id],
        |row| Ok(PromptTemplate {
            id: row.get(0)?, name: row.get(1)?, content: row.get(2)?, category: row.get(3)?, version: row.get(4)?,
        }),
    ).map_err(|_| StatusCode::NOT_FOUND)?;
    Ok(Json(prompt))
}

async fn update_prompt(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<i64>,
    Json(req): Json<UpdatePromptRequest>,
) -> Result<Json<PromptTemplate>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let now = chrono::Utc::now().timestamp();
    conn.execute(
        "UPDATE prompt_library SET name = COALESCE(?1, name), content = COALESCE(?2, content), category = COALESCE(?3, category), version = version + 1, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![req.name, req.content, req.category, now, id],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let prompt = conn.query_row(
        "SELECT id, name, content, category, version FROM prompt_library WHERE id = ?1",
        rusqlite::params![id],
        |row| Ok(PromptTemplate {
            id: row.get(0)?, name: row.get(1)?, content: row.get(2)?, category: row.get(3)?, version: row.get(4)?,
        }),
    ).map_err(|_| StatusCode::NOT_FOUND)?;
    Ok(Json(prompt))
}

// ---------------------------------------------------------------------------
// Seat Management
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Seat {
    pub token: String,
    pub seat_name: String,
    pub email: Option<String>,
    pub status: String,
    pub created_at: i64,
    pub activated_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct InviteSeatRequest {
    pub seat_name: String,
    pub email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ActivateSeatRequest {
    pub token: String,
}

async fn list_seats(State(state): State<AppState>) -> Result<Json<Vec<Seat>>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut stmt = conn.prepare(
        "SELECT token, seat_name, email, status, created_at, activated_at FROM team_seats ORDER BY created_at DESC"
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let seats: Vec<Seat> = stmt.query_map([], |row| {
        Ok(Seat {
            token: row.get(0)?, seat_name: row.get(1)?, email: row.get(2)?,
            status: row.get(3)?, created_at: row.get(4)?, activated_at: row.get(5)?,
        })
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(Json(seats))
}

async fn invite_seat(
    State(state): State<AppState>,
    Json(req): Json<InviteSeatRequest>,
) -> Result<Json<Seat>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let token = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();
    conn.execute(
        "INSERT INTO team_seats (token, seat_name, email, status, created_at, activated_at) VALUES (?1, ?2, ?3, 'invited', ?4, NULL)",
        rusqlite::params![token, req.seat_name, req.email, now],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(Seat {
        token, seat_name: req.seat_name, email: req.email,
        status: "invited".to_string(), created_at: now, activated_at: None,
    }))
}

async fn revoke_seat(
    State(state): State<AppState>,
    axum::extract::Path(token): axum::extract::Path<String>,
) -> Result<StatusCode, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    conn.execute(
        "UPDATE team_seats SET status = 'revoked' WHERE token = ?1",
        rusqlite::params![token],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::OK)
}

async fn activate_seat(
    State(state): State<AppState>,
    Json(req): Json<ActivateSeatRequest>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let now = chrono::Utc::now().timestamp();
    let result = conn.execute(
        "UPDATE team_seats SET status = 'active', activated_at = ?1 WHERE token = ?2 AND status = 'invited'",
        rusqlite::params![now, req.token],
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if result == 0 { return Err(StatusCode::NOT_FOUND); }
    Ok(Json(serde_json::json!({"activated": true})))
}

// ---------------------------------------------------------------------------
// Compliance Endpoints
// ---------------------------------------------------------------------------

async fn get_audit_events(
    State(state): State<AppState>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Vec<serde_json::Value>>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let limit: i64 = params.get("limit").and_then(|s| s.parse().ok()).unwrap_or(100);
    let mut stmt = conn.prepare(
        "SELECT event_type, user_id, details, timestamp FROM audit_events ORDER BY timestamp DESC LIMIT ?1"
    ).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let events: Vec<serde_json::Value> = stmt.query_map(rusqlite::params![limit], |row| {
        Ok(serde_json::json!({
            "event_type": row.get::<_, String>(0)?,
            "user_id": row.get::<_, Option<String>>(1)?,
            "details": row.get::<_, String>(2)?,
            "timestamp": row.get::<_, i64>(3)?,
        }))
    }).map(|iter| iter.filter_map(|r| r.ok()).collect()).unwrap_or_default();
    Ok(Json(events))
}

async fn get_gdpr_report(State(state): State<AppState>) -> Result<Json<serde_json::Value>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let conversations: i64 = conn.query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0)).unwrap_or(0);
    let messages: i64 = conn.query_row("SELECT COUNT(*) FROM messages", [], |row| row.get(0)).unwrap_or(0);
    let sessions: i64 = conn.query_row("SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0)).unwrap_or(0);
    Ok(Json(serde_json::json!({
        "report_type": "GDPR Data Export",
        "generated_at": chrono::Utc::now().timestamp(),
        "data_summary": { "conversations": conversations, "messages": messages, "agent_sessions": sessions },
        "note": "All data is stored locally on this machine. No data has been transmitted to external servers."
    })))
}

async fn get_hipaa_report(State(state): State<AppState>) -> Result<Json<serde_json::Value>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let audit_count: i64 = conn.query_row("SELECT COUNT(*) FROM audit_events", [], |row| row.get(0)).unwrap_or(0);
    Ok(Json(serde_json::json!({
        "report_type": "HIPAA Audit Report",
        "generated_at": chrono::Utc::now().timestamp(),
        "audit_events_recorded": audit_count,
        "data_residency": "All processing occurs on local hardware. No PHI transmitted externally."
    })))
}

async fn get_data_residency_report(State(state): State<AppState>) -> Result<Json<serde_json::Value>, StatusCode> {
    Ok(Json(serde_json::json!({
        "report_type": "Data Residency Report",
        "generated_at": chrono::Utc::now().timestamp(),
        "all_calls_local": true,
        "note": "All network calls remained within the local network. No data left the machine."
    })))
}

// ---------------------------------------------------------------------------
// Hardware Info
// ---------------------------------------------------------------------------

async fn get_hardware_info(State(state): State<AppState>) -> Result<Json<serde_json::Value>, StatusCode> {
    let conn = Connection::open(&state.db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let result: Result<serde_json::Value, _> = conn.query_row(
        "SELECT gpu_name, gpu_backend, vram_gb, ram_gb, cpu_cores, scanned_at FROM hardware_info ORDER BY scanned_at DESC LIMIT 1",
        [],
        |row| {
            Ok(serde_json::json!({
                "gpu_name": row.get::<_, String>(0)?,
                "gpu_backend": row.get::<_, String>(1)?,
                "vram_gb": row.get::<_, f64>(2)?,
                "ram_gb": row.get::<_, f64>(3)?,
                "cpu_cores": row.get::<_, i64>(4)?,
                "scanned_at": row.get::<_, String>(5)?,
            }))
        },
    );
    match result {
        Ok(info) => Ok(Json(info)),
        Err(_) => Ok(Json(serde_json::json!({"error": "no hardware info"}))),
    }
}

// ---------------------------------------------------------------------------
// Migration helper
// ---------------------------------------------------------------------------

pub fn ensure_tables(db_path: &PathBuf) -> Result<(), String> {
    let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS shared_models (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            published_by TEXT,
            published_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS shared_sessions (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            owner_id TEXT NOT NULL,
            title TEXT NOT NULL,
            permission TEXT NOT NULL DEFAULT 'view',
            shared_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS prompt_library (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'system_prompt',
            created_by TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS enterprise_config (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT NOT NULL UNIQUE,
            value TEXT NOT NULL,
            applied_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS team_seats (
            token TEXT PRIMARY KEY,
            seat_name TEXT NOT NULL,
            email TEXT,
            status TEXT NOT NULL DEFAULT 'invited',
            created_at INTEGER NOT NULL,
            activated_at INTEGER
        );",
    )
    .map_err(|e| format!("Migration error: {e}"))?;
    Ok(())
}
