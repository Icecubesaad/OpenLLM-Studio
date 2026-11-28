//! Scheduled evidence delivery + retention floor integration tests.
//!
//! The scheduler writes a signed package under `<app_data>/scheduled-evidence`,
//! records the local delivery path in a signed receipt and advances
//! `last_run_at`. It never sends anything over the network.

use chrono::{Duration as ChronoDuration, Utc};
use openllm_studio_lib::audit_logger::{self, AuditSeverity};
use openllm_studio_lib::evidence;
use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn seeded_db(dir: &Path) -> PathBuf {
    let db = dir.join("scheduler.db");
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

fn mark_due(db: &Path, id: &str) -> String {
    let conn = Connection::open(db).unwrap();
    let old = (Utc::now() - ChronoDuration::hours(3)).to_rfc3339();
    conn.execute(
        "UPDATE evidence_export_schedules SET last_run_at = ?1 WHERE id = ?2",
        params![old, id],
    )
    .unwrap();
    old
}

fn receipt_count(db: &Path) -> usize {
    let conn = Connection::open(db).unwrap();
    audit_logger::query_audit_events(&conn, None).unwrap().len()
}

#[test]
fn due_schedule_writes_signed_package_updates_last_run_and_emits_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let conn = Connection::open(&db).unwrap();
    let schedule = evidence::create_export_schedule(
        &conn,
        "json",
        1,
        "auditor@example.com",
        "admin@example.com",
    )
    .unwrap();
    let old_run = mark_due(&db, &schedule.id);
    assert_eq!(evidence::list_due_schedules(&conn).unwrap().len(), 1);
    let before = receipt_count(&db);

    let runs = evidence::run_due_schedules_once(&db).unwrap();
    assert_eq!(runs.len(), 1, "{runs:?}");
    let run = &runs[0];
    assert_eq!(run.schedule_id, schedule.id);
    assert_eq!(run.format, "json");
    assert_eq!(run.delivery, "local_file");

    // File is written under <app_data>/scheduled-evidence/<id>/<timestamp>.json
    let path = Path::new(&run.path);
    assert!(path.is_file(), "missing {}", run.path);
    assert_eq!(path.extension().unwrap(), "json");
    assert_eq!(path.parent().unwrap().file_name().unwrap(), schedule.id.as_str());
    assert_eq!(
        path.parent().unwrap().parent().unwrap(),
        dir.path().join("scheduled-evidence").as_path()
    );
    let body = std::fs::read_to_string(path).unwrap();
    let passport: Value = serde_json::from_str(&body).unwrap();
    assert!(passport["signature"].is_string());
    let verified = evidence::verify_passport(&body).unwrap();
    assert!(verified.valid, "{:?}", verified.reasons);

    // The run ledger advanced and the schedule is no longer due.
    let new_run: String = conn
        .query_row(
            "SELECT last_run_at FROM evidence_export_schedules WHERE id = ?1",
            params![schedule.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_ne!(new_run, old_run);
    assert_eq!(evidence::list_due_schedules(&conn).unwrap().len(), 0);

    // The signed receipt records the local delivery path + digest.
    assert_eq!(receipt_count(&db), before + 1);
    let events = audit_logger::query_audit_events(&conn, None).unwrap();
    let receipt = events
        .iter()
        .find(|event| event.event_type == "evidence.scheduled_export_generated")
        .expect("scheduler receipt");
    assert!(receipt.receipt_sig.is_some());
    assert!(receipt.integrity_hash.is_some());
    assert!(receipt.details.contains(&run.path));
    assert!(receipt.details.contains(&run.sha256));
    assert_eq!(receipt.correlation_id.as_deref(), Some(schedule.id.as_str()));
}

#[test]
fn concurrent_ticks_never_run_the_same_schedule_twice() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let conn = Connection::open(&db).unwrap();
    let schedule = evidence::create_export_schedule(
        &conn,
        "trace",
        1,
        "auditor@example.com",
        "admin@example.com",
    )
    .unwrap();
    mark_due(&db, &schedule.id);
    let before = receipt_count(&db);

    let a = db.clone();
    let b = db.clone();
    let first = std::thread::spawn(move || evidence::run_due_schedules_once(&a).unwrap());
    let second = std::thread::spawn(move || evidence::run_due_schedules_once(&b).unwrap());
    let runs_a = first.join().expect("scheduler thread A panicked");
    let runs_b = second.join().expect("scheduler thread B panicked");

    assert_eq!(
        runs_a.len() + runs_b.len(),
        1,
        "two ticks claimed the same row: {runs_a:?} {runs_b:?}"
    );
    let run = if runs_a.is_empty() { &runs_b[0] } else { &runs_a[0] };
    let files: Vec<_> = std::fs::read_dir(dir.path().join("scheduled-evidence").join(&schedule.id))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0], Path::new(&run.path));
    assert_eq!(receipt_count(&db), before + 1);
    assert_eq!(evidence::list_due_schedules(&conn).unwrap().len(), 0);
}

#[test]
fn retention_policy_refuses_a_legal_but_shorter_request() {
    let conn = Connection::open_in_memory().unwrap();
    audit_logger::ensure_table(&conn).unwrap();
    let first = evidence::set_retention_policy(&conn, 24, true, "admin@example.com").unwrap();
    assert_eq!(first.months, 24);
    assert!(first.legal_hold);

    // 12 and 6 are valid in isolation but shorter than the existing 24.
    assert!(evidence::set_retention_policy(&conn, 12, false, "admin@example.com").is_err());
    assert!(evidence::set_retention_policy(&conn, 6, false, "admin@example.com").is_err());
    let unchanged = evidence::effective_retention_policy(&conn).unwrap();
    assert_eq!(unchanged.months, 24);
    assert!(unchanged.legal_hold);

    // Extending is allowed and legal_hold remains an explicit boolean.
    let extended = evidence::set_retention_policy(&conn, 36, false, "admin@example.com").unwrap();
    assert_eq!(extended.months, 36);
    assert!(!extended.legal_hold);
    assert!(evidence::validate_retention_months(5).is_err());
}

#[test]
fn due_list_excludes_future_disabled_and_invalid_interval_schedules() {
    let dir = tempfile::tempdir().unwrap();
    let db = seeded_db(dir.path());
    let conn = Connection::open(&db).unwrap();
    let due = evidence::create_export_schedule(&conn, "json", 1, "a@example.com", "admin").unwrap();
    let future =
        evidence::create_export_schedule(&conn, "csv", 24, "b@example.com", "admin").unwrap();
    mark_due(&db, &due.id);
    conn.execute(
        "UPDATE evidence_export_schedules SET last_run_at = ?1 WHERE id = ?2",
        params![Utc::now().to_rfc3339(), future.id],
    )
    .unwrap();

    let disabled =
        evidence::create_export_schedule(&conn, "pdf", 1, "c@example.com", "admin").unwrap();
    conn.execute(
        "UPDATE evidence_export_schedules SET enabled = 0 WHERE id = ?1",
        params![disabled.id],
    )
    .unwrap();
    // A hand-edited/bad row with interval_hours < 1 must never be scheduled.
    conn.execute(
        "INSERT INTO evidence_export_schedules
            (id, format, interval_hours, recipient, enabled, created_by, created_at)
         VALUES ('ees_bad', 'json', 0, 'd@example.com', 1, 'admin', ?1)",
        params![Utc::now().to_rfc3339()],
    )
    .unwrap();

    let list = evidence::list_due_schedules(&conn).unwrap();
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(list[0].id, due.id);
}
