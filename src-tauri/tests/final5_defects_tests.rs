//! FINAL ROUND 5 — verification of the last Rust audit defects.
//!
//! Covers: SSO command authorization (viewer denied / admin allowed), SCIM
//! runtime gate, secret-vault mutation gate, proxy password masking + read
//! gate, the real custom evidence-template system, and the download ETA
//! underflow. All tests are hermetic (temp files / in-memory helpers).

use openllm_studio_lib::team_host::rbac;
use openllm_studio_lib::{huggingface, it_admin, secret_vault, sso, team_host};
use rusqlite::Connection;
use serde_json::json;
use std::path::{Path, PathBuf};

fn governance_db(dir: &Path) -> (PathBuf, Connection) {
    let db = dir.join("gov.db");
    let conn = rbac::open_governance_db(&db).expect("governance db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS user_profile (id INTEGER PRIMARY KEY, email TEXT);
         CREATE TABLE IF NOT EXISTS team_members (
             email TEXT, role TEXT, status TEXT, joined_at INTEGER
         );
         CREATE TABLE IF NOT EXISTS licenses_v2 (
             email TEXT, metadata TEXT, expires_at INTEGER,
             activated_at INTEGER, seat_limit INTEGER
         );
         CREATE TABLE IF NOT EXISTS sso_sessions (email TEXT, expires_at INTEGER);",
    )
    .expect("auxiliary governance tables");
    (db, conn)
}

fn add_member(conn: &Connection, email: &str, role: &str, joined_at: i64) {
    conn.execute(
        "INSERT INTO team_members (email, role, status, joined_at) VALUES (?1, ?2, 'active', ?3)",
        rusqlite::params![email, role, joined_at],
    )
    .unwrap();
}

fn set_local_claim(conn: &Connection, email: &str) {
    conn.execute("DELETE FROM user_profile", []).unwrap();
    conn.execute(
        "INSERT INTO user_profile (id, email) VALUES (1, ?1)",
        rusqlite::params![email],
    )
    .unwrap();
}

// ── Defect 1: SSO commands are identity/RBAC gated ─────────────────────────

#[test]
fn final5_governed_viewer_cannot_configure_sso_admin_can() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());
    add_member(&conn, "viewer@example.com", "viewer", 0);
    add_member(&conn, "admin@example.com", "admin", 1);

    set_local_claim(&conn, "viewer@example.com");
    assert!(
        sso::require_sso_admin(&db).is_err(),
        "a governed viewer must not be able to configure SSO"
    );
    // Read-only getters remain available to the viewer's audit:read permission.
    assert!(sso::require_sso_read(&db).is_ok());

    set_local_claim(&conn, "admin@example.com");
    assert!(
        sso::require_sso_admin(&db).is_ok(),
        "a governed admin must be able to configure SSO"
    );

    // A renderer-supplied stranger is refused even if it is the local claim.
    set_local_claim(&conn, "stranger@example.com");
    assert!(sso::require_sso_admin(&db).is_err());
}

#[test]
fn final5_sso_login_bootstrap_does_not_require_an_existing_session() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());
    add_member(&conn, "viewer@example.com", "viewer", 0);
    set_local_claim(&conn, "viewer@example.com");
    // Enforce SSO in the governance table: the login bootstrap must still work
    // (otherwise nobody could ever obtain the session the gate asks for).
    conn.execute("UPDATE team_identity SET enforce_sso = 1 WHERE id = 1", [])
        .unwrap();
    assert!(sso::require_sso_admin(&db).is_err()); // full gate still refuses
    assert!(
        sso::require_sso_login(&db).is_ok(),
        "the viewer still needs to be able to start/complete SSO login"
    );
}

// ── Defect 2: SCIM runtime toggle is licence + RBAC gated ──────────────────

#[test]
fn final5_scim_toggle_gate_uses_authoritative_actor() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());
    add_member(&conn, "viewer@example.com", "viewer", 0);
    add_member(&conn, "admin@example.com", "admin", 1);

    set_local_claim(&conn, "viewer@example.com");
    assert!(team_host::require_scim_admin(&db).is_err());
    set_local_claim(&conn, "admin@example.com");
    assert!(team_host::require_scim_admin(&db).is_ok());
}

// ── Defect 3: secret-vault mutations are governed ──────────────────────────

#[test]
fn final5_secret_vault_mutations_gated_but_backend_reader_untouched() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());
    add_member(&conn, "viewer@example.com", "viewer", 0);
    add_member(&conn, "admin@example.com", "admin", 1);

    set_local_claim(&conn, "viewer@example.com");
    assert!(secret_vault::require_secret_vault_admin(&db).is_err());
    set_local_claim(&conn, "admin@example.com");
    assert!(secret_vault::require_secret_vault_admin(&db).is_ok());

    // The backend-only plaintext resolver is deliberately NOT a command and
    // has no governance gate; trusted Rust callers keep working.
    assert!(secret_vault::validate_app_secret_name("openai").is_ok());
    assert!(secret_vault::validate_app_secret_name("not-a-known-secret").is_err());
}

// ── Defect 4: proxy config read is gated and masks the password ────────────

#[test]
fn final5_proxy_config_password_is_masked_and_read_gated() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("it.db");
    let config = it_admin::DeploymentConfig {
        proxy_settings: Some(it_admin::ProxyConfig {
            http_proxy: Some("http://proxy.internal:8080".to_string()),
            https_proxy: None,
            no_proxy: vec!["localhost".to_string()],
            proxy_auth: Some(it_admin::ProxyAuth {
                username: "svc".to_string(),
                password: "super-secret-password".to_string(),
            }),
        }),
        ..Default::default()
    };
    it_admin::apply_deployment_config(&db, &config).expect("apply config");

    let raw = it_admin::get_proxy_config(&db).unwrap().unwrap();
    assert_eq!(raw.proxy_auth.unwrap().password, "super-secret-password");

    let masked = it_admin::get_proxy_config_masked(&db).unwrap().unwrap();
    assert_eq!(masked.http_proxy.as_deref(), Some("http://proxy.internal:8080"));
    assert_eq!(masked.proxy_auth.unwrap().password, it_admin::PROXY_PASSWORD_MASK);
    assert_ne!(it_admin::PROXY_PASSWORD_MASK, "super-secret-password");

    // The read gate: ungoverned installs allow with WARN; governed viewer can
    // still read (audit:read), an unknown claim cannot.
    assert!(it_admin::require_proxy_read(&db).is_ok());
    let (gov_db, conn) = governance_db(dir.path());
    add_member(&conn, "viewer@example.com", "viewer", 0);
    set_local_claim(&conn, "viewer@example.com");
    assert!(it_admin::require_proxy_read(&gov_db).is_ok());
    set_local_claim(&conn, "stranger@example.com");
    assert!(it_admin::require_proxy_read(&gov_db).is_err());
}

// ── Defect 5: ETA calculation cannot underflow ─────────────────────────────

#[test]
fn final5_download_eta_saturates_on_stale_content_length() {
    assert_eq!(huggingface::download_eta_seconds(100, 500, 2.0), Some(0));
    assert_eq!(huggingface::download_eta_seconds(1_048_576, 0, 1.0), Some(1));
    assert_eq!(huggingface::download_eta_seconds(0, 10, 1.0), None);
    assert_eq!(huggingface::download_eta_seconds(100, 10, 0.0), None);
}

// ── Defect 7 (P4): real custom evidence templates ──────────────────────────

#[test]
fn final5_evidence_templates_are_persisted_and_render_real_data() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("templates.db");
    {
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_members (
                id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
                joined_at TEXT NOT NULL, last_active TEXT
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'render@example.com', 'Render', 'admin', 'active', '1')",
            [],
        )
        .unwrap();
    }

    let sections = json!([
        {"key": "roster", "title": "Logical access", "source": "access_control", "control": "CC6.1"},
        {"key": "policy", "title": "Policy", "source": "policy"}
    ])
    .to_string();
    let template = it_admin::save_evidence_template(
        &db,
        None,
        "Audit walkthrough",
        &sections,
        "admin@example.com",
    )
    .expect("save template");
    assert_eq!(it_admin::list_evidence_templates(&db).unwrap().len(), 1);

    let rendered = it_admin::render_evidence_template(&db, &template).unwrap();
    assert_eq!(rendered.sections.len(), 2);
    let rendered_json = serde_json::to_string(&rendered).unwrap();
    assert!(rendered_json.contains("render@example.com"));
    assert!(rendered_json.contains("egress_policy"));

    it_admin::select_evidence_template(&db, Some(&template.id)).unwrap();
    assert_eq!(
        it_admin::selected_evidence_template(&db).unwrap().unwrap().id,
        template.id
    );
    it_admin::select_evidence_template(&db, None).unwrap();
    assert!(it_admin::selected_evidence_template(&db).unwrap().is_none());

    // Validation rejects nonsense sources rather than rendering fake data.
    let bad = json!([{"key":"x","title":"x","source":"not_real"}]).to_string();
    assert!(it_admin::save_evidence_template(&db, None, "Bad", &bad, "admin@example.com").is_err());
}

// ── Ungoverned installs keep working ───────────────────────────────────────

#[test]
fn final5_ungoverned_installs_allow_local_operator_with_warn() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, _) = governance_db(dir.path());
    assert!(sso::require_sso_admin(&db).is_ok());
    assert!(sso::require_sso_read(&db).is_ok());
    assert!(sso::require_sso_login(&db).is_ok());
    assert!(team_host::require_scim_admin(&db).is_ok());
    assert!(secret_vault::require_secret_vault_admin(&db).is_ok());
    assert!(it_admin::require_evidence_template_read(&db).is_ok());
}
