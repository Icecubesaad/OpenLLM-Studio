//! Integration tests for the CONNECT + GOVERN gateway and RBAC core.

use axum::body::{to_bytes, Body};
use axum::http::{Method, Request, StatusCode};
use openllm_studio_lib::model_store::LocalModelManifest;
use openllm_studio_lib::team_host::gateway::{
    self, GatewayAuth, InferenceBackend, RateLimiter,
};
use openllm_studio_lib::team_host::rbac::{self, Permission};
use openllm_studio_lib::team_host::{create_router, AppState, ensure_tables};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower::ServiceExt;

fn setup_db(path: &Path) {
    ensure_tables(&path.to_path_buf()).expect("schema setup");
}

fn state_for(path: &Path, backend: InferenceBackend) -> AppState {
    AppState {
        db_path: path.to_path_buf(),
        auth_token: Arc::new("legacy-shared-token".to_string()),
        backend,
        rate_limiter: RateLimiter::default(),
    }
}

fn post_chat(token: &str, body: Value) -> Request<Body> {
    Request::builder()
        .uri("/v1/chat/completions")
        .method(Method::POST)
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn get_models(token: &str) -> Request<Body> {
    Request::builder()
        .uri("/v1/models")
        .method(Method::GET)
        .header("Authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap()
}

async fn json_body(response: axum::response::Response) -> Value {
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}

fn insert_key(conn: &Connection, raw: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO gateway_client_keys
         (id, name, key_hash, scopes, token_budget, tokens_used, rate_limit_per_min, created_at, revoked_at)
         VALUES (?1, 'test-client', ?2, ?3, NULL, 0, NULL, '2026-01-01T00:00:00Z', NULL)",
        params![
            id,
            gateway::hash_api_key(raw),
            "[\"inference:chat\",\"models:read\"]"
        ],
    )
    .unwrap();
    id
}

#[tokio::test]
async fn chat_completions_accepts_valid_key_and_rejects_invalid() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gateway.db");
    setup_db(&db);
    let raw_key = "ollm_live_validkey123456";
    insert_key(&Connection::open(&db).unwrap(), raw_key);

    let app = create_router(state_for(&db, InferenceBackend::Unavailable));

    // Valid key → authenticated. With no backend attached the gateway returns
    // a well-formed 501 JSON error rather than 401.
    let response = app
        .clone()
        .oneshot(post_chat(
            raw_key,
            json!({
                "model": "llama3.2:1b",
                "messages": [{ "role": "user", "content": "hello" }],
                "stream": false
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_IMPLEMENTED);
    let body = json_body(response).await;
    assert_eq!(body["error"]["code"], "not_implemented");
    assert!(body["error"]["message"].is_string());

    // Invalid key → rejected before reaching the backend.
    let response = app
        .oneshot(post_chat(
            "ollm_live_invalid",
            json!({
                "model": "llama3.2:1b",
                "messages": [{ "role": "user", "content": "hello" }]
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    // Revoked key → rejected.
    let dir2 = tempfile::tempdir().unwrap();
    let db2 = dir2.path().join("gateway.db");
    setup_db(&db2);
    let conn = Connection::open(&db2).unwrap();
    let revoked_raw = "ollm_live_revokedkey";
    let revoked_id = insert_key(&conn, revoked_raw);
    conn.execute(
        "UPDATE gateway_client_keys SET revoked_at = '2026-02-01T00:00:00Z' WHERE id = ?1",
        params![revoked_id],
    )
    .unwrap();
    drop(conn);
    let app2 = create_router(state_for(&db2, InferenceBackend::Unavailable));
    let response = app2
        .oneshot(post_chat(
            revoked_raw,
            json!({ "model": "m", "messages": [] }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn legacy_shared_token_is_disabled_by_default() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gateway.db");
    setup_db(&db);
    let app = create_router(state_for(&db, InferenceBackend::Unavailable));
    let response = app
        .oneshot(post_chat(
            "legacy-shared-token",
            json!({ "model": "m", "messages": [] }),
        ))
        .await
        .unwrap();
    // Legacy shared token is opt-in (OPENLLM_LEGACY_GATEWAY_TOKEN=1) and,
    // when enabled, scoped to models:read only. It must never authorize chat.
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn models_endpoint_has_openai_shape_and_lists_installed_and_shared_models() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gateway.db");
    setup_db(&db);

    // Installed model via manifest.
    let models_root: PathBuf = dir.path().join("models");
    let model_dir = models_root.join("local-model");
    std::fs::create_dir_all(&model_dir).unwrap();
    let manifest = LocalModelManifest {
        name: "local-model".to_string(),
        file_name: "local-model.gguf".to_string(),
        file_path: model_dir.join("local-model.gguf").to_string_lossy().to_string(),
        size: 1024,
        modified_at: "2026-01-01T00:00:00Z".to_string(),
        source_repo: None,
        source_filename: None,
        sha256: None,
        notary_verified: false,
    };
    std::fs::write(
        model_dir.join("manifest.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();

    // Configured shared endpoint model.
    let conn = Connection::open(&db).unwrap();
    conn.execute(
        "INSERT INTO shared_inference_endpoints
         (id, backend, name, base_url, model, api_key, health_url, created_at, updated_at)
         VALUES ('ep-1', 'vllm', 'GPU', 'http://gpu:8000/v1', 'shared-model', NULL, NULL, 1, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO enterprise_config (key, value, applied_at)
         VALUES ('team_config', ?1, 1)",
        params![json!({"endpoint_id": "ep-1"}).to_string()],
    )
    .unwrap();
    drop(conn);

    // Per-client key (the deprecated shared token is opt-in and models-only,
    // so it cannot be used here to exercise the full models listing).
    let raw_key = "ollm_live_models_shape_key";
    insert_key(&Connection::open(&db).unwrap(), raw_key);

    let app = create_router(state_for(&db, InferenceBackend::Unavailable));
    let response = app
        .oneshot(get_models(raw_key))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    assert_eq!(body["object"], "list");
    let data = body["data"].as_array().expect("data array");
    let ids: Vec<&str> = data
        .iter()
        .filter_map(|m| m["id"].as_str())
        .collect();
    assert!(ids.contains(&"local-model"), "missing installed model: {ids:?}");
    assert!(ids.contains(&"shared-model"), "missing shared model: {ids:?}");
    assert!(data.iter().all(|m| m["object"] == "model"));
}

#[tokio::test]
async fn stream_returns_sse_frames_and_done_marker() {
    // The Unavailable backend emits an error event; the stream must still be
    // a well-formed SSE stream terminated by [DONE].
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gateway.db");
    setup_db(&db);
    // Chat requires `inference:chat`; the deprecated shared token is scoped to
    // models:read only, so drive the stream with a per-client key instead.
    let raw_key = "ollm_live_stream_key";
    insert_key(&Connection::open(&db).unwrap(), raw_key);

    let app = create_router(state_for(&db, InferenceBackend::Unavailable));
    let response = app
        .oneshot(post_chat(
            raw_key,
            json!({
                "model": "m",
                "messages": [{ "role": "user", "content": "hi" }],
                "stream": true
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .contains("text/event-stream"));
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("data: {"), "missing JSON SSE frame: {text}");
    assert!(text.contains("data: [DONE]"), "missing [DONE]: {text}");
}

fn rbac_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE team_identity (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            owner_email TEXT NOT NULL DEFAULT '',
            enforce_sso INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
         );
         INSERT INTO team_identity (id, owner_email, enforce_sso, updated_at) VALUES (1, '', 0, 0);
         CREATE TABLE team_members (
            id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
            joined_at TEXT NOT NULL
         );
         CREATE TABLE user_profile (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
         CREATE TABLE sso_sessions (
            id INTEGER PRIMARY KEY, email TEXT, expires_at INTEGER NOT NULL
         );",
    )
    .unwrap();
    conn
}

#[test]
fn viewer_cannot_manage_seats() {
    let conn = rbac_db();
    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, joined_at)
         VALUES ('m1', 'viewer@example.com', 'Viewer', 'viewer', 'active', '1')",
        [],
    )
    .unwrap();
    assert!(rbac::require_permission(&conn, "viewer@example.com", Permission::SeatManage).is_err());
    assert!(rbac::require_permission(&conn, "viewer@example.com", Permission::AuditRead).is_ok());
}

#[test]
fn arbitrary_local_profile_cannot_claim_owner() {
    let conn = rbac_db();
    conn.execute(
        "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_profile (id, email) VALUES (1, 'attacker@evil.example')",
        [],
    )
    .unwrap();
    assert!(rbac::resolve_actor(&conn, "attacker@evil.example").is_err());
    assert!(rbac::require_permission(
        &conn,
        "attacker@evil.example",
        Permission::PolicyWrite
    )
    .is_err());

    // The genuinely recorded owner still resolves on a fresh install.
    let actor = rbac::resolve_actor(&conn, "owner@example.com").unwrap();
    assert_eq!(actor.role, rbac::TeamRole::Owner);
}

#[test]
fn gateway_auth_helper_distinguishes_scopes_and_legacy() {
    let legacy = GatewayAuth {
        id: "legacy-shared-token".into(),
        name: "legacy".into(),
        scopes: vec!["*".into()],
        token_budget: None,
        tokens_used: 0,
        rate_limit_per_min: None,
        via_legacy_token: true,
    };
    assert!(legacy.has_scope("inference:chat"));
    assert!(legacy.has_any_scope(&["models:read", "x"]));

    let limited = GatewayAuth {
        scopes: vec!["models:read".into()],
        via_legacy_token: false,
        ..legacy
    };
    assert!(!limited.has_scope("inference:chat"));
    assert!(limited.has_scope("models:read"));
}
