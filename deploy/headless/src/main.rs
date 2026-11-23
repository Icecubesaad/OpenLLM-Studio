//! Headless team host + console for customer VPCs (plan item C4).
//!
//! Serves the existing axum team gateway (`/v1/*`), the built React console, a
//! liveness endpoint, and provider-routed chat (`/api/providers/chat`) using
//! the same Rust policy matrix the desktop app uses. No Tauri window is opened.
//!
//! Browser admin bridge (POST /api/admin/invoke):
//!   OPENLLM_ADMIN_TOKEN  Bearer token required by the admin route. The route
//!                        fails closed (503) when this is unset. Store it in a
//!                        Secret/SSM parameter, never in the console bundle.
//!   OPENLLM_DB_PATH      Database read by the read-only admin allowlist.
//! Client side: `localStorage['openllm.admin.api']` (or build-time
//! `VITE_OPENLLM_ADMIN_API`) points at this route and
//! `localStorage['openllm.admin.token']` carries the same Bearer token.

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use openllm_studio_lib::{evidence, providers, team_host};
// The gateway module lives under team_host (it is `#[path]`-mounted there).
use openllm_studio_lib::team_host::gateway;
use serde_json::{json, Value};
use std::{net::SocketAddr, path::PathBuf, sync::Arc};
use tower_http::services::ServeDir;

#[derive(Clone)]
struct WebState {
    console_dir: PathBuf,
    db_path: PathBuf,
    admin_token: String,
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

    let mut state = team_host::AppState::new(db_path.clone(), Arc::new(token));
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
    // Fail closed: without a dedicated token the admin bridge rejects every
    // request rather than falling back to the gateway token or the frontend.
    let admin_token = std::env::var("OPENLLM_ADMIN_TOKEN").unwrap_or_default();
    if admin_token.is_empty() {
        tracing::warn!("OPENLLM_ADMIN_TOKEN is not set; /api/admin/invoke is disabled");
    }
    let web_state = WebState {
        console_dir: console_dir.clone(),
        db_path: db_path.clone(),
        admin_token,
    };

    // team_host::create_router already has its AppState baked in (Router<()>),
    // so build the WebState-backed routes separately, resolve their state, then
    // merge the two routers before mounting the static console.
    let web_router = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/api/providers", get(list_providers))
        .route("/api/providers/chat", post(provider_chat))
        .route("/api/admin/invoke", post(admin_invoke))
        .with_state(web_state);
    let app = team_host::create_router(state)
        .merge(web_router)
        .nest_service("/", ServeDir::new(console_dir));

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

/// Bearer check for the admin bridge. Uses the dedicated admin token, never
/// the gateway token, so console users cannot reach admin data by accident.
fn admin_authorized(headers: &HeaderMap, expected: &str) -> bool {
    headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|token| token_matches(token.trim(), expected))
        .unwrap_or(false)
}

/// Browser-capable admin: accepts the same `{cmd, args}` envelope as the Tauri
/// invoke bridge and dispatches ONLY read-only commands. The allowlist lives
/// in `evidence::admin_read_only_command`, so a write command cannot be
/// smuggled through by renaming it here.
async fn admin_invoke(
    headers: HeaderMap,
    State(state): State<WebState>,
    Json(request): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if state.admin_token.is_empty() {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    if !admin_authorized(&headers, &state.admin_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let cmd = request
        .get("cmd")
        .and_then(Value::as_str)
        .ok_or(StatusCode::BAD_REQUEST)?;
    if !request
        .get("args")
        .map(|args| args.is_object() || args.is_null())
        .unwrap_or(true)
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let cmd = cmd.to_string();
    let db_path = state.db_path.clone();
    let result = tokio::task::spawn_blocking(move || {
        evidence::admin_read_only_command(&db_path, &cmd)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .map_err(|error| {
        tracing::warn!(%error, "admin read command rejected");
        StatusCode::BAD_REQUEST
    })?;
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn test_state(db_path: PathBuf, token: &str) -> WebState {
        WebState {
            console_dir: PathBuf::from("."),
            db_path,
            admin_token: token.to_string(),
        }
    }

    fn headers(token: &str) -> HeaderMap {
        let mut map = HeaderMap::new();
        map.insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
        map
    }

    #[tokio::test]
    async fn admin_invoke_fails_closed_without_a_valid_bearer() {
        let state = test_state(PathBuf::from("unused.db"), "test-admin-token-1234");
        let payload = Json(json!({ "cmd": "passport_metadata", "args": {} }));

        assert_eq!(
            admin_invoke(HeaderMap::new(), State(state.clone()), payload.clone())
                .await
                .unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            admin_invoke(headers("wrong-token"), State(state.clone()), payload.clone())
                .await
                .unwrap_err(),
            StatusCode::UNAUTHORIZED
        );

        let disabled = test_state(PathBuf::from("unused.db"), "");
        assert_eq!(
            admin_invoke(headers(""), State(disabled), payload)
                .await
                .unwrap_err(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn admin_invoke_rejects_write_commands_and_unknown_names() {
        let state = test_state(PathBuf::from("unused.db"), "test-admin-token-1234");
        for cmd in ["evidence_schedule_export", "set_retention_policy", "not_a_command"] {
            let result = admin_invoke(
                headers("test-admin-token-1234"),
                State(state.clone()),
                Json(json!({ "cmd": cmd, "args": {} })),
            )
            .await;
            assert_eq!(result.unwrap_err(), StatusCode::BAD_REQUEST, "{cmd}");
        }
        // Missing cmd is a malformed envelope.
        let result = admin_invoke(
            headers("test-admin-token-1234"),
            State(state.clone()),
            Json(json!({ "args": {} })),
        )
        .await;
        assert_eq!(result.unwrap_err(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn admin_invoke_returns_json_for_an_allowlisted_read_only_command() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("openllm-admin-oneshot-{unique}"));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("admin-test.db");
        let state = test_state(db, "test-admin-token-1234");

        // Axum's extractors are exercised directly (the handler is the same
        // function mounted at POST /api/admin/invoke); this crate has no tower
        // dev-dependency for Router::oneshot.
        let Json(value) = admin_invoke(
            headers("test-admin-token-1234"),
            State(state),
            Json(json!({ "cmd": "passport_metadata", "args": {} })),
        )
        .await
        .unwrap();
        assert_eq!(value["product"]["name"], "openllm-studio");
        assert!(value["signature_trust"].is_string());
        assert_eq!(value["sbom_status"], "not_generated");

        std::fs::remove_dir_all(&dir).ok();
    }
}
