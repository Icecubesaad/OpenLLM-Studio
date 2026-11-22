//! Round-3 security blocker regressions:
//! - renderer claims cannot override the signed-licence identity under governance
//! - egress policy changes are RBAC-gated over IPC
//! - plaintext secret reads are disabled under governance
//! - OIDC ID tokens reject algorithm confusion before any network I/O

use openllm_studio_lib::{egress, secret_vault, sso, team_host::rbac};
use std::sync::Mutex;

/// Serializes tests that touch the process-global egress policy.
static EGRESS_LOCK: Mutex<()> = Mutex::new(());

fn create_db(path: &std::path::Path) -> rusqlite::Connection {
    let conn = rbac::open_governance_db(path).expect("governance db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_members (
             id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
             role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
             joined_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS licenses_v2 (
             id INTEGER PRIMARY KEY, key_hash TEXT, tier TEXT, email TEXT,
             license_type TEXT, activated_at INTEGER, expires_at INTEGER,
             offline_until INTEGER, seat_limit INTEGER, metadata TEXT
         );",
    )
    .unwrap();
    conn
}

/// Governed install whose signed licence belongs to a regular member while the
/// (renderer-claimable) owner email is an admin.
fn governed_db_with_member_license() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let conn = create_db(&dir.path().join("governance.db"));
    conn.execute(
        "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, joined_at)
         VALUES ('m1', 'owner@example.com', 'Owner', 'admin', 'active', '1')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, joined_at)
         VALUES ('m2', 'member@example.com', 'Member', 'member', 'active', '2')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO licenses_v2 (email, activated_at, seat_limit, metadata)
         VALUES ('member@example.com', ?1, 10, ?2)",
        rusqlite::params![
            chrono::Utc::now().timestamp(),
            r#"{"token":"PRO-signedpayload.sig"}"#
        ],
    )
    .unwrap();
    dir
}

#[test]
fn signed_license_identity_overrides_renderer_owner_claim() {
    let dir = governed_db_with_member_license();
    let conn = rbac::open_governance_db(&dir.path().join("governance.db")).unwrap();

    assert!(rbac::governance_configured(&conn));
    assert_eq!(
        rbac::signed_license_email(&conn).as_deref(),
        Some("member@example.com")
    );

    // The authoritative actor is the licence holder, not the claimed owner.
    let authoritative = rbac::resolve_authoritative_claim(&conn);
    assert_eq!(authoritative, "member@example.com");
    assert_eq!(
        rbac::resolve_actor(&conn, &authoritative).unwrap().role,
        rbac::TeamRole::Member
    );

    // The renderer claim would have inherited Owner powers without the fix.
    assert!(rbac::require_actor_permission(
        &conn,
        "owner@example.com",
        rbac::Permission::PolicyWrite
    )
    .is_ok());
    // With the fix, claiming the owner email while the signed licence belongs
    // to a member is denied.
    assert!(rbac::require_actor_permission(
        &conn,
        &rbac::resolve_authoritative_claim(&conn),
        rbac::Permission::PolicyWrite
    )
    .is_err());
}

#[test]
fn egress_policy_command_requires_license_admin() {
    let _guard = EGRESS_LOCK.lock().unwrap();

    // Governed install: the signed-licence actor is a plain member, so the
    // egress command must not be allowed to rewrite the policy.
    let governed = governed_db_with_member_license();
    assert!(egress::require_egress_admin(&governed.path().join("governance.db")).is_err());

    // Ungoverned install keeps the historical local-operator allowance.
    let free = tempfile::tempdir().unwrap();
    let free_db = free.path().join("governance.db");
    let _conn = rbac::open_governance_db(&free_db).unwrap();
    assert!(egress::require_egress_admin(&free_db).is_ok());

    // Trusted Rust callers still have an ungated path.
    egress::set_egress_policy_internal(egress::EgressPolicy::permissive());
}

#[test]
fn plaintext_secret_access_disabled_under_governance() {
    let governed = governed_db_with_member_license();
    let governed_db = governed.path().join("governance.db");

    assert!(!secret_vault::plaintext_secret_access_allowed(&governed_db));
    let error = secret_vault::get_app_secrets_for_db(&governed_db).unwrap_err();
    assert!(
        error.contains("plaintext secret access disabled under governance"),
        "unexpected error: {error}"
    );

    let free = tempfile::tempdir().unwrap();
    let free_db = free.path().join("governance.db");
    let _conn = rbac::open_governance_db(&free_db).unwrap();
    assert!(secret_vault::plaintext_secret_access_allowed(&free_db));
}

#[test]
fn opaque_governance_state_fails_closed_for_secret_access() {
    // A path that cannot be opened as a database must not fall back to the
    // permissive legacy behaviour.
    let dir = tempfile::tempdir().unwrap();
    assert!(!secret_vault::plaintext_secret_access_allowed(dir.path()));
}

#[test]
fn id_token_claims_still_validate_issuer_audience_and_expiry() {
    let payload = serde_json::json!({
        "iss": "https://idp.example.com",
        "aud": "client-123",
        "exp": chrono::Utc::now().timestamp() + 3600,
    });
    let encoded = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        payload.to_string(),
    )
    .replace('+', "-")
    .replace('/', "_")
    .trim_end_matches('=')
    .to_string();
    let token = format!("header.{encoded}.signature");

    assert!(sso::validate_id_token_claims(&token, "https://idp.example.com", "client-123").is_ok());
    assert!(sso::validate_id_token_claims(&token, "https://evil.example.com", "client-123").is_err());
    assert!(sso::validate_id_token_claims(&token, "https://idp.example.com", "other-client").is_err());
}

#[test]
fn jwks_verification_rejects_algorithm_confusion_before_network_io() {
    let runtime = tokio::runtime::Runtime::new().unwrap();

    // HS256 header must be rejected even though no JWKS is reachable.
    let header = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        r#"{"alg":"HS256","typ":"JWT","kid":"x"}"#,
    )
    .replace('+', "-")
    .replace('/', "_")
    .trim_end_matches('=')
    .to_string();
    let hs256 = format!("{header}.body.signature");
    let error = runtime
        .block_on(sso::verify_id_token_with_jwks(
            &hs256,
            "http://127.0.0.1:1/jwks",
            "https://idp.example.com",
            "client-123",
        ))
        .unwrap_err();
    assert!(error.contains("only RS256 is accepted"), "unexpected: {error}");

    // RS256 but no kid cannot select a JWKS key either.
    let header = base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        r#"{"alg":"RS256","typ":"JWT"}"#,
    )
    .replace('+', "-")
    .replace('/', "_")
    .trim_end_matches('=')
    .to_string();
    let no_kid = format!("{header}.body.signature");
    let error = runtime
        .block_on(sso::verify_id_token_with_jwks(
            &no_kid,
            "http://127.0.0.1:1/jwks",
            "https://idp.example.com",
            "client-123",
        ))
        .unwrap_err();
    assert!(error.contains("missing the kid header"), "unexpected: {error}");
}

