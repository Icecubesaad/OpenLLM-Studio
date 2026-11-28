//! ROUND 5 — evidence/completeness integration tests.
//!
//! Exercises the real SBOM pipeline, signed PDF passport, TRACE/RATS/EAT
//! mapping, transaction-scoped receipt outbox, SCIM config persistence,
//! signed metering attestation and populated starter kits — all hermetic.

use openllm_studio_lib::audit_logger::{self, AuditSeverity};
use openllm_studio_lib::evidence;
use openllm_studio_lib::starter_kits;
use openllm_studio_lib::team_host;
use openllm_studio_lib::usage_tracker;
use rusqlite::Connection;
use serde_json::Value;
use std::path::Path;

fn seeded_db(dir: &Path) -> std::path::PathBuf {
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

#[test]
fn real_sbom_is_written_and_hashed_into_the_passport() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());

    let sbom = evidence::generate_sbom_for_db(&db).unwrap();
    assert_eq!(sbom.status, "generated");
    assert!(sbom.generated);
    assert!(sbom.component_count > 10);
    assert_eq!(sbom.sha256.len(), 64);
    assert_eq!(sbom.sha256, sha256_hex(sbom.bom_json.as_bytes()));
    assert!(Path::new(&sbom.path).exists());
    assert_eq!(std::fs::read(&sbom.path).unwrap(), sbom.bom_json.as_bytes());

    let passport = evidence::build_compliance_passport(&db).unwrap();
    let value: Value = serde_json::from_str(&passport).unwrap();
    assert_eq!(value["sbom_status"], "generated");
    assert_eq!(value["sbom_generated"], true);
    assert_eq!(value["sbom_hash"].as_str().unwrap(), sbom.sha256);

    let verification = evidence::verify_passport(&passport).unwrap();
    assert!(verification.valid, "{:?}", verification.reasons);
    assert!(verification.sbom_generated);
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    let mut h = sha2::Sha256::new();
    h.update(bytes);
    hex::encode(h.finalize())
}

#[test]
fn passport_pdf_is_a_structurally_valid_pdf_14() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let bytes = evidence::passport_pdf_bytes(&db).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.4"));
    assert!(bytes.windows(5).any(|w| w == b"%%EOF"));

    let path = dir.path().join("passport.pdf");
    std::fs::write(&path, &bytes).unwrap();
    let doc = lopdf::Document::load(&path).expect("lopdf parses the generated PDF");
    assert_eq!(doc.get_pages().len(), 1);
}

#[test]
fn trace_bundle_maps_receipts_and_carries_real_signed_ledger() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let bundle: Value =
        serde_json::from_str(&evidence::build_trace_bundle(&db).unwrap()).unwrap();
    let mapping = &bundle["mapping"];
    assert!(mapping["receipt_field_mapping"]["receipt_sig"]["rats"]
        .as_str()
        .unwrap()
        .contains("Attester"));
    assert!(mapping["appraisal"]["eat"]
        .as_str()
        .unwrap()
        .contains("verification_result"));
    assert_eq!(mapping["appraisal"]["checked_receipts"], 1);
    assert!(bundle["signed_receipts"].is_object() || bundle["signed_receipts"].is_array());
}

#[test]
fn receipts_are_atomic_with_state_changes_in_an_outbox() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let mut conn = Connection::open(&db).unwrap();
    let before = audit_logger::verify_chain(&conn).unwrap().checked;

    {
        let tx = conn.transaction().unwrap();
        tx.execute("INSERT INTO conversations (id) VALUES ('committed')", [])
            .unwrap();
        evidence::emit_receipt_in_tx(
            &tx,
            "fleet.completed",
            AuditSeverity::Info,
            Some("alice"),
            Some("corr-1"),
            "atomic",
        )
        .unwrap();
        tx.commit().unwrap();
    }
    assert_eq!(audit_logger::verify_chain(&conn).unwrap().checked, before + 1);

    {
        let tx = conn.transaction().unwrap();
        tx.execute("INSERT INTO conversations (id) VALUES ('rolled')", [])
            .unwrap();
        evidence::emit_receipt_in_tx(
            &tx,
            "fleet.failed",
            AuditSeverity::Warning,
            None,
            None,
            "rollback",
        )
        .unwrap();
    }
    assert_eq!(audit_logger::verify_chain(&conn).unwrap().checked, before + 1);
    let rolled: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM conversations WHERE id = 'rolled'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(rolled, 0);
}

#[test]
fn scim_toggle_persists_in_enterprise_config() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("team.db");
    let conn = Connection::open(&db).unwrap();
    // Minimal schema; the real command calls ensure_team_schema first.
    conn.execute_batch(
        "CREATE TABLE enterprise_config (key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, applied_at INTEGER NOT NULL);",
    )
    .unwrap();
    drop(conn);

    let conn = Connection::open(&db).unwrap();
    team_host::set_scim_enabled(&conn, true).unwrap();
    let value: String = conn
        .query_row(
            "SELECT value FROM enterprise_config WHERE key = 'scim_enabled'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(value, "1");
    team_host::set_scim_enabled(&conn, false).unwrap();
    let value: String = conn
        .query_row(
            "SELECT value FROM enterprise_config WHERE key = 'scim_enabled'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(value, "0");
}

#[test]
fn usage_attestation_is_signed_and_includes_fleet_rollup() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("usage.db");
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(
        "CREATE TABLE usage_metrics (
             id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, session_id TEXT,
             event_type TEXT NOT NULL, model_name TEXT, provider TEXT,
             prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
             total_tokens INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER,
             cost_cents REAL DEFAULT 0, created_at TEXT NOT NULL
         );
         INSERT INTO usage_metrics (user_id, event_type, model_name, provider, prompt_tokens, completion_tokens, total_tokens, cost_cents, created_at)
         VALUES ('alice', 'chat_completion', 'llama3', 'local', 100, 50, 150, 0, '2026-07-01T00:00:00Z');",
    )
    .unwrap();
    conn.execute_batch(
        "CREATE TABLE team_members (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT, status TEXT, joined_at TEXT);
         INSERT INTO team_members VALUES ('m1','alice@example.com','Alice','admin','active','2026-07-01T00:00:00Z');",
    )
    .unwrap();
    conn.execute_batch(
        "CREATE TABLE team_usage_rollup (period TEXT, user_id TEXT, model_name TEXT, provider TEXT, completions INTEGER, prompt_tokens INTEGER, completion_tokens INTEGER, total_tokens INTEGER, cost_cents REAL, updated_at TEXT);
         INSERT INTO team_usage_rollup VALUES ('2026-07','alice@example.com','llama3','local',1,100,50,150,0,'2026-07-01T00:00:00Z');",
    )
    .unwrap();
    drop(conn);

    let conn = Connection::open(&db).unwrap();
    openllm_studio_lib::fleet_tasks::ensure_tables(&conn).unwrap();
    conn.execute(
        "INSERT INTO fleet_tasks (id, title, prompt, status, created_by, created_at, updated_at)
         VALUES ('t1','job','prompt','completed','alice','2026-07-01T00:00:00Z','2026-07-01T00:00:00Z')",
        [],
    )
    .unwrap();
    drop(conn);

    let att = usage_tracker::build_usage_attestation(&db, "2026-07", 1000.0).unwrap();
    assert_eq!(att.billing_stats.total_tokens, 150);
    assert_eq!(att.fleet_rollup.completed, 1);
    assert!(usage_tracker::verify_usage_attestation(&att).unwrap());

    let mut tampered = att.clone();
    tampered.billing_stats.total_tokens += 1;
    assert!(!usage_tracker::verify_usage_attestation(&tampered).unwrap());
}

#[test]
fn starter_kits_are_populated_with_real_content() {
    let kits = starter_kits::list_kits();
    assert_eq!(kits.len(), 4);
    for kit in &kits {
        assert!(!kit.models.is_empty());
        assert!(!kit.mcp_servers.is_empty());
        assert!(!kit.compliance_controls.is_empty());
        assert!(kit.policy.is_object());
        let details = starter_kits::starter_kit_details_impl(&kit.id).unwrap();
        assert!(details.readme.contains("Compliance controls"));
        assert!(!details.manifest.is_empty());
        assert_eq!(details.files.len(), 1);
    }
}
