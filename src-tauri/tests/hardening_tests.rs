//! Regression tests for G1/P3/P4/I6 hardening: data classification routing,
//! pinned signing trust, Notary pre-load gating, signed evidence packages and
//! append-only audit evidence.
//!
//! Env-mutating tests are serialized because the trust anchor is process-global.

use ed25519_dalek::{Signer, SigningKey};
use openllm_studio_lib::audit_logger::{self, AuditSeverity};
use openllm_studio_lib::classification::{
    classify_text, load_routing_policy, route, save_routing_policy, RoutingPolicy, Sensitivity,
};
use openllm_studio_lib::evidence::{self, audit_readonly_enabled, set_audit_readonly};
use openllm_studio_lib::it_admin::{verify_evidence_package, ComplianceSuite};
use openllm_studio_lib::notary::{self, NotaryDecision};
use openllm_studio_lib::signature_trust::{self, TRUST_PUBKEY_ENV};
use rusqlite::Connection;
use serde_json::Value;
use std::sync::Mutex;

static ENV_LOCK: Mutex<()> = Mutex::new(());

fn env_lock() -> std::sync::MutexGuard<'static, ()> {
    ENV_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Remove trust-anchor env overrides when a test finishes (even on panic).
struct TrustEnvGuard;
impl Drop for TrustEnvGuard {
    fn drop(&mut self) {
        std::env::remove_var(TRUST_PUBKEY_ENV);
    }
}

fn fixed_key(byte: u8) -> SigningKey {
    SigningKey::from_bytes(&[byte; 32])
}

fn temp_db_with_audit() -> tempfile::NamedTempFile {
    let file = tempfile::NamedTempFile::new().expect("temp db");
    let conn = Connection::open(file.path()).expect("open temp db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_members (
            id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
            joined_at TEXT NOT NULL, last_active TEXT
         );",
    )
    .unwrap();
    audit_logger::ensure_table(&conn).unwrap();
    audit_logger::log_audit_event(
        &conn,
        "login",
        AuditSeverity::Info,
        Some("u1"),
        None,
        None,
        "ok",
    );
    file
}

// ── G1: classification + Data Never Crosses routing ────────────────────────

#[test]
fn classification_router_keeps_confidential_data_local() {
    let phi = "Patient with MRN 123456 and ICD-10 E11.9; this is confidential PHI.";
    assert_eq!(classify_text(phi), Sensitivity::Confidential);
    assert_eq!(classify_text("[public] release notes"), Sensitivity::Public);
    assert_eq!(classify_text("ordinary question"), Sensitivity::Internal);

    let closed = RoutingPolicy::default();
    assert!(route(Sensitivity::Confidential, "cloud", &closed).is_err());
    assert!(route(Sensitivity::Confidential, "local", &closed).is_ok());

    let opted_in = RoutingPolicy {
        allow_cloud_for_confidential: true,
        allowed_providers: vec!["local".into(), "cloud".into()],
    };
    assert!(route(Sensitivity::Confidential, "cloud", &opted_in).is_ok());
}

#[test]
fn routing_policy_survives_restart_and_fails_closed() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("governance.db");
    let policy = RoutingPolicy {
        allow_cloud_for_confidential: false,
        allowed_providers: vec!["local".into(), "on-prem".into()],
    };
    save_routing_policy(&db, &policy).unwrap();
    assert_eq!(load_routing_policy(&db), policy);

    // Corrupt the table: the loader must return the closed default, not panic.
    let conn = Connection::open(&db).unwrap();
    conn.execute(
        "UPDATE routing_policy SET allowed_providers = 'not json' WHERE id = 1",
        [],
    )
    .unwrap();
    assert_eq!(load_routing_policy(&db), RoutingPolicy::default());
}

// ── P3/I6: pinned trust + Notary pre-load gate ─────────────────────────────

#[test]
fn attacker_notary_record_is_denied_when_trust_is_pinned() {
    let _lock = env_lock();
    let _guard = TrustEnvGuard;

    let dir = tempfile::tempdir().unwrap();
    let model = dir.path().join("model.gguf");
    std::fs::write(&model, b"legitimate model bytes").unwrap();

    let owner = fixed_key(0x11);
    let attacker = fixed_key(0xAB);
    let forged = notary::sign_record_with_key(&model, "attacker", &attacker).unwrap();
    notary::write_sidecar(&forged).unwrap();

    // Self-attested mode: the record is internally consistent so it is allowed.
    std::env::remove_var(TRUST_PUBKEY_ENV);
    let decision = notary::verify_before_load(&model, None).unwrap();
    assert_eq!(decision.kind(), "allow");

    // Once the real owner key is pinned, the attacker's record is rejected.
    std::env::set_var(
        TRUST_PUBKEY_ENV,
        hex::encode(owner.verifying_key().to_bytes()),
    );
    let decision = notary::verify_before_load(&model, None).unwrap();
    assert!(decision.is_denied(), "{decision:?}");

    // An expected hash mismatch is denied even without a signed record.
    std::env::remove_var(TRUST_PUBKEY_ENV);
    std::fs::remove_file(notary::record_sidecar_path(&model)).unwrap();
    let decision = notary::verify_before_load(&model, Some(&"00".repeat(32))).unwrap();
    assert!(decision.is_denied(), "{decision:?}");
}

#[test]
fn unsigned_artifact_is_only_a_warning() {
    let _lock = env_lock();
    let _guard = TrustEnvGuard;
    std::env::remove_var(TRUST_PUBKEY_ENV);

    let dir = tempfile::tempdir().unwrap();
    let model = dir.path().join("unsigned.gguf");
    std::fs::write(&model, b"not signed yet").unwrap();

    match notary::verify_before_load(&model, None).unwrap() {
        NotaryDecision::Warn { .. } => {}
        other => panic!("expected Warn for unsigned artifact, got {other:?}"),
    }

    // A valid signed record (self-attested) upgrades the decision to Allow.
    let key = fixed_key(0x33);
    let record = notary::sign_record_with_key(&model, "dev", &key).unwrap();
    notary::write_sidecar(&record).unwrap();
    match notary::verify_before_load(&model, None).unwrap() {
        NotaryDecision::Allow { trust, .. } => assert_eq!(trust, "self-attested"),
        other => panic!("expected Allow, got {other:?}"),
    }
}

#[test]
fn tampered_artifact_bytes_are_denied() {
    let dir = tempfile::tempdir().unwrap();
    let model = dir.path().join("model.gguf");
    std::fs::write(&model, b"trusted bytes").unwrap();
    let key = fixed_key(0x44);
    let record = notary::sign_record_with_key(&model, "dev", &key).unwrap();
    notary::write_sidecar(&record).unwrap();

    std::fs::write(&model, b"MALICIOUS bytes").unwrap();
    let decision = notary::verify_before_load(&model, None).unwrap();
    assert!(decision.is_denied(), "{decision:?}");
}

// ── P2/P4: pinned trust wiring in passports and evidence packages ──────────

#[test]
fn pinned_anchor_rejects_evidence_signed_by_another_key() {
    let _lock = env_lock();
    let _guard = TrustEnvGuard;
    std::env::remove_var(TRUST_PUBKEY_ENV);

    let db = temp_db_with_audit();
    let passport_json = evidence::build_compliance_passport(db.path()).unwrap();
    let package = ComplianceSuite::generate_soc2_evidence_package(
        db.path(),
        "2026-06-01",
        "2026-06-30",
    )
    .unwrap();
    let package_json = serde_json::to_string(&package).unwrap();

    // Both verify as self-attested with no anchor configured.
    let passport_check = evidence::verify_passport(&passport_json).unwrap();
    assert_eq!(passport_check.trust, "self-attested");
    assert!(passport_check.valid, "{:?}", passport_check.reasons);
    let package_check = verify_evidence_package(&package_json).unwrap();
    assert_eq!(package_check.trust, "self-attested");
    assert!(package_check.valid, "{:?}", package_check.reasons);

    // Pin a DIFFERENT key: genuine documents from this device must now fail.
    let attacker = fixed_key(0x77);
    std::env::set_var(
        TRUST_PUBKEY_ENV,
        hex::encode(attacker.verifying_key().to_bytes()),
    );
    let passport_check = evidence::verify_passport(&passport_json).unwrap();
    assert_eq!(passport_check.trust, "pinned");
    assert!(!passport_check.valid);
    assert!(passport_check
        .reasons
        .iter()
        .any(|reason| reason.contains("pinned trust anchor")));

    let package_check = verify_evidence_package(&package_json).unwrap();
    assert_eq!(package_check.trust, "pinned");
    assert!(!package_check.valid);
    assert!(package_check
        .reasons
        .iter()
        .any(|reason| reason.contains("pinned trust anchor")));
}

#[test]
fn passport_exposes_real_egress_and_model_inventory() {
    let _lock = env_lock();
    let _guard = TrustEnvGuard;
    std::env::remove_var(TRUST_PUBKEY_ENV);
    let db = temp_db_with_audit();
    let json = evidence::build_compliance_passport(db.path()).unwrap();
    let value: Value = serde_json::from_str(&json).unwrap();
    assert!(value["egress_policy"]["enabled"].is_boolean());
    assert!(value["egress_policy"]["allowlist"].is_array());
    assert!(value["installed_models"].is_array());
    assert_eq!(
        value["signature_trust"],
        signature_trust::trust_level()
    );
    assert!(value["disclaimer"]
        .as_str()
        .unwrap()
        .contains("not a certification"));
}

// ── P1: append-only evidence ───────────────────────────────────────────────

#[test]
fn append_only_audit_ledger_can_be_toggled_at_runtime() {
    let db = temp_db_with_audit();
    assert!(!audit_readonly_enabled(db.path()).unwrap());

    set_audit_readonly(db.path(), true).unwrap();
    assert!(audit_readonly_enabled(db.path()).unwrap());
    set_audit_readonly(db.path(), true).unwrap(); // idempotent

    let conn = Connection::open(db.path()).unwrap();
    assert!(conn
        .execute("DELETE FROM audit_events WHERE id = 1", [])
        .is_err());
    assert!(conn
        .execute("UPDATE audit_events SET details = 'tampered'", [])
        .is_err());

    // Appending receipts still works while the ledger is append-only.
    audit_logger::log_audit_event(
        &conn,
        "tool_call",
        AuditSeverity::Info,
        Some("u1"),
        None,
        None,
        "ok",
    );

    set_audit_readonly(db.path(), false).unwrap();
    assert!(!audit_readonly_enabled(db.path()).unwrap());
    assert!(conn
        .execute("UPDATE audit_events SET details = 'maintenance'", [])
        .is_ok());
}
