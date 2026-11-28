//! FINAL 12 — promotion receipt binding + atomic receipts.
//!
//! Regression coverage for:
//!   * fleet task transitions cannot commit without their signed receipt;
//!   * an evidence schedule whose receipt fails hands its claim back and retries;
//!   * a promoted gateway key verifies its intake and persists the four binding
//!     fields plus a signed `gateway_key_issued` receipt in the same commit.

#[path = "../src/fleet_tasks.rs"]
mod fleet_tasks;

use chrono::{Duration as ChronoDuration, Utc};
use openllm_studio_lib::audit_logger;
use openllm_studio_lib::evidence;
use openllm_studio_lib::team_host::rbac;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::sync::{Mutex, OnceLock};

fn fresh_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory db");
    fleet_tasks::ensure_tables(&conn).unwrap();
    conn
}

// ── Fleet: state + receipt share one transaction ────────────────────────────

static FAIL_EVENT: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn set_fail_event(event: Option<&str>) {
    *FAIL_EVENT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap() = event.map(str::to_string);
}

fn selective_receipt_logger(
    _conn: &Connection,
    event_type: &str,
    _actor: Option<&str>,
    _correlation_id: Option<&str>,
    _details: &str,
) -> Result<(), String> {
    let fail = FAIL_EVENT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap()
        .clone();
    if fail.as_deref() == Some(event_type) {
        Err(format!("forced receipt failure for {event_type}"))
    } else {
        Ok(())
    }
}

fn status_of(conn: &Connection, id: &str) -> String {
    conn.query_row(
        "SELECT status FROM fleet_tasks WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn fleet_transition_rolls_back_when_its_receipt_fails() {
    fleet_tasks::set_receipt_logger(selective_receipt_logger);
    let conn = fresh_db();

    // create: a failed receipt must not leave an orphan task behind.
    set_fail_event(Some("fleet_task_create"));
    assert!(fleet_tasks::create_task(&conn, "no-receipt", "work", "alice", None, None).is_err());
    assert_eq!(fleet_tasks::task_stats(&conn).unwrap().total, 0);

    set_fail_event(None);
    let task = fleet_tasks::create_task(&conn, "bound", "work", "alice", None, None).unwrap();

    // claim: losing the receipt must keep the task queued.
    set_fail_event(Some("fleet_task_claim"));
    assert!(fleet_tasks::claim_task(&conn, "node-1", "bob").is_err());
    assert_eq!(status_of(&conn, &task.id), "queued");

    set_fail_event(None);
    assert_eq!(
        fleet_tasks::claim_task(&conn, "node-1", "bob")
            .unwrap()
            .unwrap()
            .status,
        "running"
    );

    // complete: losing the receipt must keep the task running.
    set_fail_event(Some("fleet_task_complete"));
    assert!(fleet_tasks::complete_task(&conn, &task.id, "ok", "bob").is_err());
    assert_eq!(status_of(&conn, &task.id), "running");
    set_fail_event(None);
    assert_eq!(
        fleet_tasks::complete_task(&conn, &task.id, "ok", "bob")
            .unwrap()
            .status,
        "completed"
    );

    // fail: losing the receipt must not consume a retry attempt.
    let retry = fleet_tasks::create_task(&conn, "retry", "work", "alice", Some(2), None).unwrap();
    fleet_tasks::claim_task(&conn, "node-2", "bob").unwrap().unwrap();
    set_fail_event(Some("fleet_task_fail"));
    assert!(fleet_tasks::fail_task(&conn, &retry.id, "err", "bob").is_err());
    assert_eq!(status_of(&conn, &retry.id), "running");
    let attempts: i64 = conn
        .query_row(
            "SELECT attempts FROM fleet_tasks WHERE id = ?1",
            params![retry.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(attempts, 0);
    set_fail_event(None);
    assert_eq!(
        fleet_tasks::fail_task(&conn, &retry.id, "err", "bob")
            .unwrap()
            .attempts,
        1
    );

    // cancel: losing the receipt must keep the task active.
    let cancel = fleet_tasks::create_task(&conn, "cancel", "work", "alice", None, None).unwrap();
    set_fail_event(Some("fleet_task_cancel"));
    assert!(fleet_tasks::cancel_task(&conn, &cancel.id, "alice").is_err());
    assert_eq!(status_of(&conn, &cancel.id), "queued");
    set_fail_event(None);
    assert_eq!(
        fleet_tasks::cancel_task(&conn, &cancel.id, "alice")
            .unwrap()
            .status,
        "cancelled"
    );
}

// ── Scheduler: receipt failure releases the claim ───────────────────────────

fn receipt_count(db: &std::path::Path) -> i64 {
    let conn = Connection::open(db).unwrap();
    conn.query_row("SELECT COUNT(*) FROM audit_events", [], |row| row.get(0))
        .unwrap()
}

fn last_run(db: &std::path::Path, id: &str) -> Option<String> {
    let conn = Connection::open(db).unwrap();
    conn.query_row(
        "SELECT last_run_at FROM evidence_export_schedules WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn failed_schedule_receipt_restores_claim_and_next_tick_retries() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("scheduler.db");
    let conn = Connection::open(&db).unwrap();
    audit_logger::ensure_table(&conn).unwrap();
    let schedule = evidence::create_export_schedule(
        &conn,
        "json",
        1,
        "auditor@example.com",
        "admin@example.com",
    )
    .unwrap();
    let old = (Utc::now() - ChronoDuration::hours(3)).to_rfc3339();
    conn.execute(
        "UPDATE evidence_export_schedules SET last_run_at = ?1 WHERE id = ?2",
        params![old, schedule.id],
    )
    .unwrap();
    conn.execute_batch(
        "CREATE TRIGGER fail_scheduled_receipt BEFORE INSERT ON audit_events
         WHEN NEW.event_type = 'evidence.scheduled_export_generated'
         BEGIN
             SELECT RAISE(ABORT, 'forced receipt failure');
         END;",
    )
    .unwrap();
    let before = receipt_count(&db);

    // The tick logs the error and returns no run; the claim must be handed back.
    let runs = evidence::run_due_schedules_once(&db).unwrap();
    assert!(runs.is_empty(), "a run without a receipt must not be reported: {runs:?}");
    assert_eq!(last_run(&db, &schedule.id), Some(old.clone()));
    assert_eq!(receipt_count(&db), before);
    assert_eq!(evidence::list_due_schedules(&conn).unwrap().len(), 1);

    // Once signing works again the same schedule is still due and completes.
    conn.execute_batch("DROP TRIGGER fail_scheduled_receipt;").unwrap();
    let runs = evidence::run_due_schedules_once(&db).unwrap();
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert_ne!(last_run(&db, &schedule.id), Some(old));
    assert_eq!(receipt_count(&db), before + 1);
    assert_eq!(evidence::list_due_schedules(&conn).unwrap().len(), 0);
}

// ── Promotion binding: verified intake, persisted fields, signed receipt ────

fn promotion_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    rbac::ensure_gateway_receipt_binding_schema(&conn).unwrap();
    audit_logger::ensure_table(&conn).unwrap();
    conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))
        .unwrap();
    conn
}

fn insert_intake(conn: &Connection, id: &str, status: &str) {
    conn.execute(
        "INSERT INTO use_cases (id, owner, use_case, data_class, traffic, model_preference, status, created_at, updated_at)
         VALUES (?1, 'alice@example.com', 'support', 'internal', 'low', 'local', ?2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        params![id, status],
    )
    .unwrap();
}

fn key_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM gateway_client_keys", [], |row| row.get(0))
        .unwrap()
}

fn receipt_rows(conn: &Connection) -> Vec<(String, Option<String>, String)> {
    let mut stmt = conn
        .prepare("SELECT event_type, correlation_id, details FROM audit_events")
        .unwrap();
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap();
    rows.collect::<Result<Vec<_>, _>>().unwrap()
}

#[test]
fn promoted_key_is_bound_to_an_approved_intake_with_a_signed_receipt() {
    let conn = promotion_db();
    insert_intake(&conn, "intake-ok", "approved");
    let approval = r#"{"intake_id":"intake-ok","decision":"approved","approver":"admin@example.com"}"#;
    let created = rbac::create_gateway_client_key_bound(
        &conn,
        Some("admin@example.com"),
        "promoted-key".to_string(),
        None,
        Some(10_000),
        Some(60),
        Some("intake-ok".to_string()),
        Some(approval.to_string()),
        Some("team-a".to_string()),
        Some(30),
    )
    .unwrap();

    let row: (Option<String>, Option<String>, Option<String>, Option<i64>) = conn
        .query_row(
            "SELECT intake_id, approval_json, namespace, retention_days FROM gateway_client_keys WHERE id = ?1",
            params![created.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(row.0.as_deref(), Some("intake-ok"));
    assert_eq!(row.1.as_deref(), Some(approval));
    assert_eq!(row.2.as_deref(), Some("team-a"));
    assert_eq!(row.3, Some(30));

    let receipts = receipt_rows(&conn);
    assert_eq!(receipts.len(), 1, "{receipts:?}");
    assert_eq!(receipts[0].0, "gateway_key_issued");
    assert_eq!(receipts[0].1.as_deref(), Some("intake-ok"));
    let details: serde_json::Value = serde_json::from_str(&receipts[0].2).unwrap();
    assert_eq!(details["namespace"], "team-a");
    assert_eq!(details["retention_days"], 30);
    let expected = hex::encode(Sha256::digest(approval.as_bytes()));
    assert_eq!(details["approval_sha256"], expected);

    // The receipt is genuinely signed, not just a text row.
    let signed: Vec<_> = audit_logger::query_audit_events(&conn, None).unwrap();
    assert!(signed[0].receipt_sig.is_some());
    assert!(signed[0].integrity_hash.is_some());
}

#[test]
fn unapproved_or_missing_intake_is_rejected_without_issuing_a_key() {
    let conn = promotion_db();
    insert_intake(&conn, "intake-pending", "triaged");
    let before_keys = key_count(&conn);
    let before_receipts = receipt_rows(&conn).len();

    for (id, label) in [
        (Some("intake-pending".to_string()), "unapproved"),
        (Some("does-not-exist".to_string()), "missing"),
    ] {
        let error = rbac::create_gateway_client_key_bound(
            &conn,
            Some("admin@example.com"),
            format!("bad-{label}"),
            None,
            None,
            None,
            id,
            Some(r#"{"intake_id":"x","decision":"approved"}"#.to_string()),
            None,
            None,
        )
        .unwrap_err();
        assert!(error.to_string().contains("approved") || error.to_string().contains("not found"), "{error}");
    }
    assert_eq!(key_count(&conn), before_keys);
    assert_eq!(receipt_rows(&conn).len(), before_receipts);
}

#[test]
fn legacy_unbound_key_still_works_without_a_receipt() {
    let conn = promotion_db();
    let created = rbac::create_gateway_client_key_bound(
        &conn,
        Some("admin@example.com"),
        "legacy".to_string(),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let bound: Option<String> = conn
        .query_row(
            "SELECT intake_id FROM gateway_client_keys WHERE id = ?1",
            params![created.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bound, None);
    assert!(receipt_rows(&conn).is_empty());
}

#[test]
fn receipt_failure_rolls_back_the_promoted_key() {
    let conn = promotion_db();
    insert_intake(&conn, "intake-atomic", "approved");
    conn.execute_batch(
        "CREATE TRIGGER fail_promotion_receipt BEFORE INSERT ON audit_events
         WHEN NEW.event_type = 'gateway_key_issued'
         BEGIN
             SELECT RAISE(ABORT, 'forced receipt failure');
         END;",
    )
    .unwrap();
    let before = key_count(&conn);
    assert!(rbac::create_gateway_client_key_bound(
        &conn,
        Some("admin@example.com"),
        "atomic".to_string(),
        None,
        None,
        None,
        Some("intake-atomic".to_string()),
        Some(r#"{"intake_id":"intake-atomic","decision":"approved"}"#.to_string()),
        Some("team-a".to_string()),
        Some(7),
    )
    .is_err());
    assert_eq!(key_count(&conn), before, "no key may exist without its receipt");
    assert!(receipt_rows(&conn).is_empty());
}
