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

pub(crate) use crate::db::open_native_connection;

// ---------------------------------------------------------------------------
// Shared state for axum handlers
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct AppState {
    pub db_path: PathBuf,
    pub auth_token: Arc<String>,
}

fn open_team_database(path: &std::path::Path) -> Result<Connection, String> {
    let conn = open_native_connection(path).map_err(|e| format!("DB error: {e}"))?;
    ensure_team_schema(&conn)?;
    Ok(conn)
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
}

impl TeamHost {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            shutdown_tx: None,
            addr: None,
            token: String::new(),
            port: 9876,
            db_path,
        }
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
        };

        let app = create_router(app_state);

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
        .route("/v1/models", get(list_models))
        .route("/v1/models/publish", post(publish_model))
        .route("/v1/sessions", get(list_shared_sessions))
        .route("/v1/sessions/share", post(share_session))
        .route("/v1/prompts", get(list_prompts))
        .route("/v1/validate_token", post(validate_token))
        .route("/v1/config", get(get_team_config))
        .route("/v1/config/push", post(push_team_config))
        .route("/v1/usage", get(get_usage_report))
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
    let conn = match open_team_database(&state.db_path) {
        Ok(c) => c,
        Err(_) => return Json(vec![]),
    };

    let mut stmt = match conn.prepare(
        "SELECT id, name, path, published_by, CAST(published_at AS TEXT)
         FROM shared_models ORDER BY published_at DESC",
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
    let conn = match open_team_database(&state.db_path) {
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
    crate::db::ensure_complete_schema(&conn)
}

#[cfg(test)]
mod tests {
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
