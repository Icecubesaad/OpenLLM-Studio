//! Integration tests for the PROVE pillar: signed action receipts and the
//! Compliance Passport. These exercise the public API exactly as the Tauri
//! command wrappers do, against a real (temporary) SQLite database.

use openllm_studio_lib::audit_logger::{
    self, AuditEvent, AuditFilter, AuditSeverity, AuditExportFormat,
};
use openllm_studio_lib::evidence;
use rusqlite::Connection;
use serde_json::Value;
use std::path::Path;

fn seeded_db() -> tempfile::NamedTempFile {
    let file = tempfile::NamedTempFile::new().expect("temp db");
    let conn = Connection::open(file.path()).expect("open temp db");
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
        Some("user@example.com"),
        Some("s1"),
        None,
        "ok",
    );
    audit_logger::log_receipt(
        &conn,
        "tool_call",
        AuditSeverity::Warning,
        Some("actor-1"),
        Some("s1"),
        Some("c1"),
        Some("corr-1"),
        Some("shell"),
        Some("allow"),
        "{\"cmd\":\"ls\"}",
    )
    .unwrap();
    file
}

fn parse_passport(json: &str) -> Value {
    serde_json::from_str(json).expect("passport is JSON")
}

#[test]
fn passport_is_signed_and_detects_changed_fields() {
    let db = seeded_db();
    let json = evidence::build_compliance_passport(db.path()).unwrap();
    let parsed = parse_passport(&json);

    assert!(parsed["signature"].as_str().unwrap().len() > 32);
    assert!(parsed["disclaimer"]
        .as_str()
        .unwrap()
        .to_lowercase()
        .contains("not a certification"));
    assert_eq!(parsed["data_inventory"]["conversations"], 2);

    let verification = evidence::verify_passport(&json).unwrap();
    assert!(verification.valid, "{:?}", verification.reasons);
    assert!(verification.signature_valid);
    assert!(verification.chain_valid);

    // Change any signed field -> verification must fail.
    let mut tampered = parsed.clone();
    tampered["product"]["version"] = serde_json::json!("99.99.99");
    let bad_json = serde_json::to_string(&tampered).unwrap();
    let bad = evidence::verify_passport(&bad_json).unwrap();
    assert!(!bad.valid);
    assert!(!bad.signature_valid);
    assert!(bad
        .reasons
        .iter()
        .any(|r| r.to_lowercase().contains("signature")));
}

#[test]
fn passport_reports_tampered_audit_chain() {
    let db = seeded_db();
    let conn = Connection::open(db.path()).unwrap();
    conn.execute("UPDATE audit_events SET details = 'edited'", [])
        .unwrap();
    drop(conn);

    let json = evidence::build_compliance_passport(db.path()).unwrap();
    let verification = evidence::verify_passport(&json).unwrap();
    assert!(!verification.chain_valid);
    assert!(!verification.valid, "{:?}", verification.reasons);
}

#[test]
fn export_chain_json_and_csv_cover_all_receipts() {
    let db = seeded_db();
    let conn = Connection::open(db.path()).unwrap();
    let json = audit_logger::export_chain(&conn, AuditExportFormat::Json).unwrap();
    let parsed: Value = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed["events"].as_array().unwrap().len(), 2);
    assert_eq!(parsed["root_hash"].as_str().unwrap().len(), 64);

    let csv = audit_logger::export_chain(&conn, AuditExportFormat::Csv).unwrap();
    assert!(csv.contains("chain_signature,"));
    assert!(csv.contains("tool_call"));
}

#[test]
fn legacy_and_new_rows_coexist_in_a_chain() {
    let db = seeded_db();
    let conn = Connection::open(db.path()).unwrap();
    let legacy = AuditEvent {
        id: 0,
        event_type: "legacy_event".to_string(),
        severity: AuditSeverity::Info,
        user_id: None,
        session_id: None,
        conversation_id: None,
        details: "old".to_string(),
        ip_address: None,
        timestamp: "2024-01-01T00:00:00Z".to_string(),
        integrity_hash: None,
        prev_hash: None,
        receipt_sig: None,
        chain_index: None,
        correlation_id: None,
        actor_id: None,
        tool_name: None,
        decision: None,
    };
    let hash = legacy.compute_legacy_hash();
    conn.execute(
        "INSERT INTO audit_events
         (event_type, severity, details, timestamp, integrity_hash)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![legacy.event_type, "info", legacy.details, legacy.timestamp, hash],
    )
    .unwrap();

    let verification = audit_logger::verify_chain(&conn).unwrap();
    assert!(verification.valid, "{:?}", verification.failed_indexes);
    assert!(verification.checked >= 3);

    // New events inserted after legacy rows continue the chain.
    audit_logger::log_audit_event(&conn, "policy", AuditSeverity::Info, None, None, None, "new");
    assert!(audit_logger::verify_chain(&conn).unwrap().valid);
}

#[test]
fn passport_is_deterministic_in_structure() {
    let db = seeded_db();
    let first = parse_passport(&evidence::build_compliance_passport(Path::new(db.path())).unwrap());
    let second = parse_passport(&evidence::build_compliance_passport(Path::new(db.path())).unwrap());
    assert_eq!(first["data_inventory"], second["data_inventory"]);
    assert_eq!(first["controls"], second["controls"]);
    assert_eq!(first["approved_models"], second["approved_models"]);
    assert_eq!(first["sbom_hash"], second["sbom_hash"]);
    assert_eq!(
        first["classification_policy"],
        second["classification_policy"]
    );
}

#[test]
fn audit_filter_still_works_with_receipt_columns() {
    let db = seeded_db();
    let conn = Connection::open(db.path()).unwrap();
    let filter = AuditFilter {
        event_type: Some("tool_call".to_string()),
        ..Default::default()
    };
    let events = audit_logger::query_audit_events(&conn, Some(filter)).unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].tool_name.as_deref(), Some("shell"));
}
