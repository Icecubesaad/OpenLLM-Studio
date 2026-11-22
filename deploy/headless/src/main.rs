//! Headless team host + console for customer VPCs (plan item C4).
//!
//! Serves the existing axum team gateway (`/v1/*`), the built React console, a
//! liveness endpoint, and provider-routed chat (`/api/providers/chat`) using
//! the same Rust policy matrix the desktop app uses. No Tauri window is opened.

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use openllm_studio_lib::{gateway, providers, team_host};
use serde_json::{json, Value};
use std::{net::SocketAddr, path::PathBuf, sync::Arc};
use tower_http::services::ServeDir;

#[derive(Clone)]
struct WebState {
    console_dir: PathBuf,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let filter = tracing_subscriber::filter::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::filter::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();

    let db_path = PathBuf::from(
        std::env::var("OPENLLM_DB_PATH").unwrap_or_else(|_| "/data/openllm.db".to_string()),
    );
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    team_host::ensure_tables(&db_path)?;

    // Fail closed: a gateway without a token is never started.
    let token = std::env::var("OPENLLM_GATEWAY_TOKEN").map_err(|_| {
        "OPENLLM_GATEWAY_TOKEN must be set (use a Kubernetes Secret / SSM parameter)"
    })?;
    if token.len() < 16 {
        return Err("OPENLLM_GATEWAY_TOKEN must be at least 16 characters".into());
    }

    let mut state = team_host::AppState::new(db_path, Arc::new(token));
    state.backend = match std::env::var("OPENLLM_INFERENCE_BASE_URL") {
        Ok(base_url) if !base_url.trim().is_empty() => gateway::InferenceBackend::Http {
            base_url,
            api_key: std::env::var("OPENLLM_INFERENCE_API_KEY").ok().filter(|v| !v.is_empty()),
        },
        _ => gateway::InferenceBackend::Auto,
    };

    let registered = providers::register_from_env()?;
    tracing::info!("Registered {registered} providers from OPENLLM_PROVIDERS_JSON");

    let console_dir = PathBuf::from(
        std::env::var("OPENLLM_CONSOLE_DIR").unwrap_or_else(|_| "/app/console".to_string()),
    );
    let web_state = WebState {
        console_dir: console_dir.clone(),
    };

    let app = team_host::create_router(state)
        .route("/healthz", get(|| async { "ok" }))
        .route("/api/providers", get(list_providers))
        .route("/api/providers/chat", post(provider_chat))
        .nest_service("/", ServeDir::new(console_dir))
        .with_state(web_state);

    let bind_addr = std::env::var("OPENLLM_BIND_ADDR")
        .unwrap_or_else(|_| "0.0.0.0:8080".to_string());
    let addr: SocketAddr = bind_addr.parse()?;
    tracing::info!("OpenLLM headless host listening on {addr}");
    axum::serve(tokio::net::TcpListener::bind(addr).await?, app).await?;
    Ok(())
}

/// Constant-time-ish comparison for the bearer token (length is fixed by the
/// startup check; no early exit inside the loop).
fn token_matches(provided: &str, expected: &str) -> bool {
    if provided.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in provided.bytes().zip(expected.bytes()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn authorized(headers: &HeaderMap) -> bool {
    let expected = match std::env::var("OPENLLM_GATEWAY_TOKEN") {
        Ok(value) => value,
        Err(_) => return false,
    };
    headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|token| token_matches(token.trim(), &expected))
        .unwrap_or(false)
}

async fn list_providers(headers: HeaderMap) -> Result<Json<Value>, StatusCode> {
    if !authorized(&headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let providers = providers::global_registry()
        .lock()
        .map(|registry| registry.list())
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({ "providers": providers })))
}

async fn provider_chat(
    headers: HeaderMap,
    State(_state): State<WebState>,
    Json(mut request): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if !authorized(&headers) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let class = providers::DataClass::parse(
        request
            .get("data_class")
            .and_then(Value::as_str)
            .unwrap_or("internal"),
    )
    .map_err(|_| StatusCode::BAD_REQUEST)?;
    if let Some(map) = request.as_object_mut() {
        map.remove("data_class");
    }
    let response = providers::global_chat(request, class)
        .await
        .map_err(|error| {
            tracing::warn!("Provider routing failed: {error}");
            StatusCode::BAD_GATEWAY
        })?;
    Ok(Json(response))
}
