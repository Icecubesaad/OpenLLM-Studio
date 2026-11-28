//! FINAL 3 DEFECTS — hermetic integration coverage for the two defects whose
//! public APIs are safe to link into a standalone test binary:
//!   1. standalone-signed Compliance Passport PDFs,
//!   3. RBAC enforcement on starter-kit apply.
//!
//! Defect 2's axum tests (bearer + toggle gates, Groups, ServiceProviderConfig,
//! ResourceTypes, Schemas and PATCH) live beside the router in
//! `team_host.rs::tests::scim_tests` and run under `cargo test --lib team_host`.

use openllm_studio_lib::audit_logger::{self, AuditSeverity};
use openllm_studio_lib::{evidence, starter_kits, team_host};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

fn seeded_db(dir: &Path) -> PathBuf {
    let db = dir.join("evidence.db");
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(
        "CREATE TABLE conversations (id TEXT);
         INSERT INTO conversations VALUES ('a'), ('b');",
    )
    .unwrap();
    audit_logger::ensure_table(&conn).unwrap();
    audit_logger::log_audit_event(
        &conn,
        "login",
        AuditSeverity::Info,
        Some("alice"),
        None,
        None,
        "ok",
    );
    drop(conn);
    db
}

// ── Defect 1: standalone-signed PDF passport ───────────────────────────────

#[test]
fn final3_pdf_passport_is_independently_signed_and_tamper_evident() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let pdf = dir.path().join("passport.pdf");
    evidence::build_signed_passport_pdf(&db, &pdf).unwrap();

    let good = evidence::verify_passport_pdf(&pdf).unwrap();
    assert!(good.valid, "a fresh signed PDF must verify: {good:?}");
    assert!(good.reason.is_empty());
    assert!(good.trust == "pinned" || good.trust == "self-attested");

    // The JSON passport signature is deliberately unchanged.
    let json = evidence::build_compliance_passport(&db).unwrap();
    assert!(evidence::verify_passport(&json).unwrap().valid);

    let bytes = std::fs::read(&pdf).unwrap();
    let begin = b"%%OPENLLM_SIGNED_BEGIN";
    let marker = bytes
        .windows(begin.len())
        .position(|w| w == begin)
        .expect("signed PDF carries the manifest marker");
    // The signed file must still be a valid PDF for ordinary readers.
    lopdf::Document::load(&pdf).expect("signed PDF still parses");

    // A byte flip anywhere in the printable document invalidates the manifest's
    // PDF-body hash (this is the decisive standalone property).
    let mut tampered = bytes.clone();
    tampered[marker / 2] ^= 0x01;
    let tampered_path = dir.path().join("tampered-body.pdf");
    std::fs::write(&tampered_path, tampered).unwrap();
    let bad = evidence::verify_passport_pdf(&tampered_path).unwrap();
    assert!(!bad.valid, "a tampered document must not verify");
    assert!(bad.reason.contains("modified"), "reason: {}", bad.reason);

    // The duplicated EOF tail is covered by the same hash.
    let mut tampered_tail = bytes.clone();
    let tail_byte = tampered_tail.len() - 2;
    tampered_tail[tail_byte] ^= 0x01;
    let tampered_path = dir.path().join("tampered-tail.pdf");
    std::fs::write(&tampered_path, tampered_tail).unwrap();
    let bad = evidence::verify_passport_pdf(&tampered_path).unwrap();
    assert!(!bad.valid && bad.reason.contains("modified"), "reason: {}", bad.reason);

    // A byte flip inside the base64 manifest breaks its canonical encoding /
    // signature rather than being silently ignored.
    let mut tampered = bytes.clone();
    let sig_byte = marker + begin.len() + 12;
    tampered[sig_byte] = if tampered[sig_byte] == b'A' { b'B' } else { b'A' };
    let tampered_path = dir.path().join("tampered-signature.pdf");
    std::fs::write(&tampered_path, tampered).unwrap();
    assert!(!evidence::verify_passport_pdf(&tampered_path).unwrap().valid);

    // A PDF with no block at all is refused (not silently treated as valid).
    let unsigned = dir.path().join("unsigned.pdf");
    std::fs::write(&unsigned, b"%PDF-1.4\n%%EOF\n").unwrap();
    let no_block = evidence::verify_passport_pdf(&unsigned).unwrap();
    assert!(!no_block.valid);
    assert!(no_block.reason.contains("no OPENLLM signature block"));
}

// ── Defect 3: starter-kit RBAC ─────────────────────────────────────────────

fn governed_db(dir: &Path) -> PathBuf {
    let db = dir.join("governance.db");
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(
        "CREATE TABLE team_members (
             id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
             role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
             joined_at TEXT NOT NULL);
         CREATE TABLE user_profile (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
         CREATE TABLE sso_sessions (id INTEGER PRIMARY KEY, email TEXT, expires_at INTEGER NOT NULL);",
    )
    .unwrap();
    drop(conn);

    let conn = team_host::rbac::open_governance_db(&db).unwrap();
    conn.execute(
        "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
        [],
    )
    .unwrap();
    for (id, email, name, role) in [
        ("m-owner", "owner@example.com", "Owner", "member"),
        ("m-admin", "admin@example.com", "Admin", "admin"),
        ("m-viewer", "viewer@example.com", "Viewer", "viewer"),
    ] {
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES (?1, ?2, ?3, ?4, 'active', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, email, name, role],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO user_profile (id, email) VALUES (1, 'viewer@example.com')",
        [],
    )
    .unwrap();
    drop(conn);
    db
}

fn set_authoritative_claim(db: &Path, email: &str) {
    let conn = Connection::open(db).unwrap();
    conn.execute("UPDATE user_profile SET email = ?1 WHERE id = 1", [email])
        .unwrap();
}

#[test]
fn final3_governed_starter_kit_apply_requires_policy_write() {
    let dir = tempfile::tempdir().unwrap();
    let db = governed_db(dir.path());
    let renderer_claim = "attacker@evil.example";

    // A view-only authoritative claim cannot apply a kit, even when the
    // renderer supplies an administrator-looking actor string.
    set_authoritative_claim(&db, "viewer@example.com");
    let viewer_ws = dir.path().join("viewer-workspace");
    let denied = starter_kits::apply_kit_with_db(
        &db,
        &viewer_ws,
        "healthcare-clinical-documentation",
        false,
        renderer_claim,
    )
    .unwrap_err();
    assert!(denied.contains("Permission denied"), "unexpected error: {denied}");
    assert!(!starter_kits::manifest_path(&viewer_ws).exists());

    // Admin can apply; owner can apply.
    set_authoritative_claim(&db, "admin@example.com");
    let admin_ws = dir.path().join("admin-workspace");
    let applied = starter_kits::apply_kit_with_db(
        &db,
        &admin_ws,
        "legal-contract-review",
        false,
        renderer_claim,
    )
    .unwrap();
    assert!(starter_kits::manifest_path(&admin_ws).exists());
    assert_eq!(applied.kit_id, "legal-contract-review");

    set_authoritative_claim(&db, "owner@example.com");
    let owner_ws = dir.path().join("owner-workspace");
    assert!(starter_kits::apply_kit_with_db(
        &db,
        &owner_ws,
        "finance-sec17a4",
        false,
        renderer_claim,
    )
    .is_ok());

    // Ungoverned dev installs keep the historical local-operator allow.
    let dev_db = dir.path().join("dev.db");
    let conn = team_host::rbac::open_governance_db(&dev_db).unwrap();
    drop(conn);
    let dev_ws = dir.path().join("dev-workspace");
    starter_kits::apply_kit_with_db(
        &dev_db,
        &dev_ws,
        "gov-il5-cmmc",
        false,
        "local-operator",
    )
    .expect("ungoverned install still applies kits");
}
