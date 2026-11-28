//! FINAL ROUND — governance residuals.
//!
//! Covers: policy:write gate on routing policy (fix 1), governed-install
//! strict-egress inputs (fix 3), pinned-anchor notary fail-closed (fix 4), and
//! startup SSO enforcement wiring (fix 8). All tests are hermetic.

use openllm_studio_lib::classification;
use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::notary::{self, NotaryDecision};
use openllm_studio_lib::team_host::rbac;
use rusqlite::Connection;
use std::path::Path;

fn governance_db(dir: &Path) -> (std::path::PathBuf, Connection) {
    let db = dir.join("gov.db");
    let conn = rbac::open_governance_db(&db).expect("open governance db");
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

// ── Fix 1: routing policy is policy:write gated ─────────────────────────────

#[test]
fn final_routing_policy_gate_uses_authoritative_claim() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());

    // Ungoverned installs keep the local-operator allow.
    assert!(classification::require_routing_policy_admin(&db).is_ok());

    // Once an owner is configured, a renderer-controlled profile claiming a
    // stranger must NOT be able to flip allow_cloud_for_confidential.
    conn.execute(
        "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO team_members (email, role, status, joined_at)
         VALUES ('owner@example.com', 'admin', 'active', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_profile (id, email) VALUES (1, 'attacker@example.com')",
        [],
    )
    .unwrap();
    assert!(
        classification::require_routing_policy_admin(&db).is_err(),
        "governed install must reject a renderer-supplied non-owner claim"
    );

    // The validated owner identity is allowed.
    conn.execute("UPDATE user_profile SET email = 'owner@example.com'", [])
        .unwrap();
    assert!(classification::require_routing_policy_admin(&db).is_ok());
}

// ── Fix 3: governed installs default to strict egress ───────────────────────

#[test]
fn final_governed_install_and_persisted_policy_detection() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());

    assert!(!rbac::governed_install(&conn));
    assert!(!egress::has_persisted_policy(&db));

    // Owner / licence / SSO all count as governance.
    conn.execute(
        "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
        [],
    )
    .unwrap();
    assert!(rbac::governed_install(&conn));
    conn.execute(
        "UPDATE team_identity SET owner_email = '', enforce_sso = 1 WHERE id = 1",
        [],
    )
    .unwrap();
    assert!(rbac::governed_install(&conn));

    // Persisting an explicit policy is detected so startup will not overwrite it.
    egress::persist_policy(&db, &EgressPolicy::permissive()).expect("persist policy");
    assert!(egress::has_persisted_policy(&db));
    assert_eq!(egress::load_persisted_policy(&db), EgressPolicy::permissive());
    let strict = EgressPolicy::strict_default();
    assert!(strict.enabled && !strict.allowlist.is_empty());
}

// ── Fix 4: pinned trust anchor turns a missing sidecar into Deny ────────────

#[test]
fn final_missing_sidecar_denies_only_when_pinned() {
    use ed25519_dalek::SigningKey;

    let dir = tempfile::tempdir().expect("tempdir");
    let artifact = dir.path().join("model.gguf");
    std::fs::write(&artifact, b"not a real model, but enough bytes").unwrap();

    // Self-attested: no sidecar is a Warn.
    std::env::remove_var(signature_trust_pubkey_env());
    std::env::remove_var(signature_trust_dir_env());
    assert_eq!(
        notary::verify_before_load(&artifact, None)
            .expect("decision")
            .kind(),
        "warn"
    );

    // Configure a pinned anchor via the directory override.
    let anchor_dir = tempfile::tempdir().expect("anchor dir");
    let key = SigningKey::from_bytes(&[7u8; 32]);
    let hex_key = hex::encode(key.verifying_key().to_bytes());
    std::fs::write(anchor_dir.path().join("trusted-signing.pub"), hex_key).unwrap();
    std::env::set_var(signature_trust_dir_env(), anchor_dir.path());

    let decision = notary::verify_before_load(&artifact, None).expect("decision");
    assert!(decision.is_denied(), "pinned install must refuse unsigned artifact: {decision:?}");
    if let NotaryDecision::Deny { reason } = decision {
        assert!(reason.contains("pinned trust anchor"), "unexpected reason: {reason}");
    }

    std::env::remove_var(signature_trust_dir_env());
}

fn signature_trust_pubkey_env() -> &'static str {
    "OPENLLM_TRUSTED_SIGNING_PUBKEY"
}
fn signature_trust_dir_env() -> &'static str {
    "OPENLLM_TRUST_ANCHOR_DIR"
}

// ── Fix 8: enforce_sso startup gate ─────────────────────────────────────────

#[test]
fn final_sso_enforcement_gate_and_startup_warning() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (db, conn) = governance_db(dir.path());

    // Ungoverned: no warning, no refusal for local-only use.
    assert!(rbac::sso_startup_warning(&conn).is_none());
    assert!(rbac::ensure_sso_enforced_session(&conn).is_ok());

    conn.execute(
        "INSERT INTO user_profile (id, email) VALUES (1, 'admin@example.com')",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE team_identity SET enforce_sso = 1 WHERE id = 1",
        [],
    )
    .unwrap();

    // Enforcement configured, no session: warning + governed commands refused.
    let warning = rbac::sso_startup_warning(&conn).expect("startup warning");
    assert!(warning.contains("no valid SSO session"), "warning: {warning}");
    assert!(rbac::ensure_sso_enforced_session(&conn).is_err());
    assert!(
        rbac::require_actor_permission(
            &conn,
            "admin@example.com",
            rbac::Permission::PolicyWrite,
        )
        .is_err(),
        "governed commands must be refused without an SSO session"
    );

    // A valid cached session unlocks governed commands without a restart.
    conn.execute(
        "INSERT INTO sso_sessions (email, expires_at) VALUES ('admin@example.com', ?1)",
        [chrono::Utc::now().timestamp() + 3600],
    )
    .unwrap();
    assert!(rbac::sso_startup_warning(&conn).is_none());
    assert!(rbac::ensure_sso_enforced_session(&conn).is_ok());

    // `db` is kept alive so the temp database remains valid for the whole test.
    drop(db);
}
