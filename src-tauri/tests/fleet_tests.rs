//! Fleet background task queue — integration tests.
//!
//! The module is included by path so these tests exercise the exact production
//! source without depending on `lib.rs` module registration. Pure queue logic
//! runs against in-memory SQLite; one test uses a tempfile-backed database to
//! verify RFC 3339 timestamps survive a reopen.

#[path = "../src/fleet_tasks.rs"]
mod fleet_tasks;

use fleet_tasks::{
    cancel_task, claim_task, complete_task, create_task, ensure_tables, fail_task, list_tasks,
    set_receipt_logger, task_stats, FleetTask,
};
use rusqlite::Connection;
use std::sync::{Mutex, OnceLock};

fn fresh_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    ensure_tables(&conn).expect("ensure tables");
    conn
}

fn titles(tasks: &[FleetTask]) -> Vec<&str> {
    tasks.iter().map(|t| t.title.as_str()).collect()
}

#[test]
fn create_list_claim_complete() {
    let conn = fresh_db();

    let first = create_task(&conn, "index workspace", "index the repo", "alice", None, None)
        .expect("create first task");
    let second = create_task(&conn, "summarize logs", "summarize nightly logs", "alice", None, None)
        .expect("create second task");

    assert_eq!(first.status, "queued");
    assert_eq!(first.attempts, 0);
    assert_eq!(first.max_attempts, 3);
    assert_eq!(first.created_by, "alice");
    assert!(first.assigned_node.is_none());
    assert!(first.idempotency_key.is_none());
    assert!(first.lease_until.is_none());

    let all = list_tasks(&conn, None, None).expect("list tasks");
    assert_eq!(titles(&all), vec!["index workspace", "summarize logs"]);

    // Oldest queued task is claimed first.
    let claimed = claim_task(&conn, "node-1", "worker-bob")
        .expect("claim")
        .expect("a queued task exists");
    assert_eq!(claimed.id, first.id);
    assert_eq!(claimed.status, "running");
    assert_eq!(claimed.assigned_node.as_deref(), Some("node-1"));
    assert!(claimed.lease_until.is_some(), "claim must install a lease");

    // It no longer shows up in the queued view.
    let queued = list_tasks(&conn, Some("queued"), None).expect("list queued");
    assert_eq!(titles(&queued), vec!["summarize logs"]);

    let done = complete_task(&conn, &claimed.id, "indexed 42 files", "worker-bob")
        .expect("complete");
    assert_eq!(done.status, "completed");
    assert_eq!(done.result.as_deref(), Some("indexed 42 files"));
    assert!(done.lease_until.is_none(), "terminal state clears the lease");

    let completed = list_tasks(&conn, Some("completed"), None).expect("list completed");
    assert_eq!(titles(&completed), vec!["index workspace"]);

    let stats = task_stats(&conn).expect("stats");
    assert_eq!(stats.queued, 1);
    assert_eq!(stats.completed, 1);
    assert_eq!(stats.total, 2);
}

#[test]
fn fail_then_retry_then_exhaust() {
    let conn = fresh_db();
    let task = create_task(&conn, "flaky job", "do work", "alice", Some(2), None).expect("create");

    let claimed = claim_task(&conn, "node-1", "bob").expect("claim").unwrap();
    assert_eq!(claimed.id, task.id);

    let retried = fail_task(&conn, &task.id, "network timeout", "bob").expect("first fail");
    assert_eq!(retried.status, "queued", "attempt 1 < max 2 must requeue");
    assert_eq!(retried.attempts, 1);
    assert!(retried.assigned_node.is_none(), "retry must release the node");
    assert!(retried.lease_until.is_none(), "retry must clear the lease");
    assert_eq!(retried.error.as_deref(), Some("network timeout"));

    // Requeued task can be claimed again.
    let reclaimed = claim_task(&conn, "node-2", "bob").expect("reclaim").unwrap();
    assert_eq!(reclaimed.id, task.id);

    let exhausted = fail_task(&conn, &task.id, "timeout again", "bob").expect("second fail");
    assert_eq!(exhausted.status, "failed", "attempt 2 == max 2 must stop retrying");
    assert_eq!(exhausted.attempts, 2);

    // Exhausted tasks must not be claimable.
    assert!(claim_task(&conn, "node-3", "bob").expect("claim after exhaustion").is_none());

    let stats = task_stats(&conn).expect("stats");
    assert_eq!(stats.failed, 1);
    assert_eq!(stats.queued, 0);
}

#[test]
fn cancel_task_removes_from_queue() {
    let conn = fresh_db();
    let a = create_task(&conn, "cancel me", "x", "alice", None, None).expect("create a");
    create_task(&conn, "keep me", "y", "alice", None, None).expect("create b");

    let cancelled = cancel_task(&conn, &a.id, "alice").expect("cancel");
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(cancelled.result, None);

    assert_eq!(titles(&list_tasks(&conn, Some("cancelled"), None).unwrap()), vec!["cancel me"]);

    // Cancelling is idempotent-forbidden: an already cancelled task cannot be claimed.
    let claimed = claim_task(&conn, "node-1", "bob").expect("claim").unwrap();
    assert_eq!(claimed.title, "keep me");
}

#[test]
fn deterministic_ordering_and_actor_validation() {
    let conn = fresh_db();
    // Creating with distinct titles verifies stable oldest-first ordering.
    for title in ["alpha", "beta", "gamma"] {
        create_task(&conn, title, "work", "alice", None, None).expect("create");
    }
    let all = list_tasks(&conn, None, None).unwrap();
    assert_eq!(titles(&all), vec!["alpha", "beta", "gamma"]);

    // Empty actors are rejected (no trusting an unset local profile).
    assert!(create_task(&conn, "bad", "work", "   ", None, None).is_err());
    assert!(claim_task(&conn, "node-1", "").is_err());
    assert!(complete_task(&conn, &all[0].id, "ok", "").is_err());
}

#[test]
fn idempotency_key_dedupes_retried_create() {
    let conn = fresh_db();
    let first = create_task(&conn, "job", "work", "alice", None, Some("idem-1")).unwrap();
    let retry = create_task(&conn, "job", "work", "alice", None, Some("idem-1")).unwrap();
    assert_eq!(first.id, retry.id);
    assert_eq!(retry.idempotency_key.as_deref(), Some("idem-1"));
    assert_eq!(task_stats(&conn).unwrap().total, 1, "retry must not duplicate the task");

    // A different key is a different logical task.
    let other = create_task(&conn, "job", "work", "alice", None, Some("idem-2")).unwrap();
    assert_ne!(other.id, first.id);
    assert_eq!(task_stats(&conn).unwrap().total, 2);
}

#[test]
fn expired_leases_are_reclaimed_by_list_and_claim() {
    let conn = fresh_db();
    let task = create_task(&conn, "leased", "work", "alice", None, None).unwrap();
    claim_task(&conn, "node-1", "bob").unwrap().unwrap();

    // Simulate a crashed worker by backdating the lease.
    conn.execute(
        "UPDATE fleet_tasks SET lease_until = '2000-01-01T00:00:00+00:00'",
        [],
    )
    .unwrap();

    // list_tasks reclaims expired leases before returning.
    let running = list_tasks(&conn, Some("running"), None).unwrap();
    assert!(running.is_empty());
    let queued = list_tasks(&conn, Some("queued"), None).unwrap();
    assert_eq!(queued.len(), 1);
    assert!(queued[0].assigned_node.is_none());
    assert!(queued[0].lease_until.is_none());

    let reclaimed = claim_task(&conn, "node-2", "carol").unwrap().unwrap();
    assert_eq!(reclaimed.id, task.id);
    assert_eq!(reclaimed.assigned_node.as_deref(), Some("node-2"));
}

#[test]
fn ownership_restricts_completion_fail_and_cancel() {
    let conn = fresh_db();
    let task = create_task(&conn, "guarded", "work", "alice", Some(2), None).unwrap();
    claim_task(&conn, "node-1", "bob").unwrap().unwrap();

    // An unrelated member cannot complete, fail or cancel another node's task.
    assert!(complete_task(&conn, &task.id, "stolen", "mallory").is_err());
    assert!(fail_task(&conn, &task.id, "stolen", "mallory").is_err());
    assert!(cancel_task(&conn, &task.id, "mallory").is_err());

    // The creator and the assigned node are both allowed.
    assert_eq!(
        complete_task(&conn, &task.id, "ok", "alice")
            .unwrap()
            .status,
        "completed"
    );

    let second = create_task(&conn, "guarded-2", "work", "alice", None, None).unwrap();
    claim_task(&conn, "node-2", "bob").unwrap().unwrap();
    assert_eq!(cancel_task(&conn, &second.id, "bob").unwrap().status, "cancelled");
}

static RECEIPTS: OnceLock<Mutex<Vec<(String, Option<String>, Option<String>)>>> = OnceLock::new();

fn capture_receipt(
    _conn: &Connection,
    event_type: &str,
    actor: Option<&str>,
    correlation_id: Option<&str>,
    _details: &str,
) -> Result<(), String> {
    RECEIPTS
        .get_or_init(|| Mutex::new(Vec::new()))
        .lock()
        .unwrap()
        .push((
            event_type.to_string(),
            actor.map(String::from),
            correlation_id.map(String::from),
        ));
    Ok(())
}

#[test]
fn every_transition_emits_an_audit_receipt() {
    set_receipt_logger(capture_receipt);
    let conn = fresh_db();

    let done = create_task(&conn, "receipt-done", "work", "alice", None, None).unwrap();
    claim_task(&conn, "node-1", "bob").unwrap().unwrap();
    complete_task(&conn, &done.id, "ok", "bob").unwrap();

    let failed = create_task(&conn, "receipt-failed", "work", "alice", Some(2), None).unwrap();
    claim_task(&conn, "node-2", "bob").unwrap().unwrap();
    fail_task(&conn, &failed.id, "err", "bob").unwrap();

    let cancelled = create_task(&conn, "receipt-cancelled", "work", "alice", None, None).unwrap();
    cancel_task(&conn, &cancelled.id, "alice").unwrap();

    let receipts = RECEIPTS.get_or_init(|| Mutex::new(Vec::new())).lock().unwrap().clone();
    for event in [
        "fleet_task_create",
        "fleet_task_claim",
        "fleet_task_complete",
        "fleet_task_fail",
        "fleet_task_cancel",
    ] {
        assert!(
            receipts
                .iter()
                .any(|(kind, actor, correlation)| kind == event && actor.is_some() && correlation.is_some()),
            "missing receipt for {event}: {receipts:?}"
        );
    }

    // Receipts are correlated to their task and carry the acting identity.
    assert!(
        receipts.iter().any(|(kind, actor, correlation)| {
            kind == "fleet_task_complete"
                && actor.as_deref() == Some("alice")
                && correlation.as_deref() == Some(done.id.as_str())
        }),
        "complete receipt must carry actor and task id: {receipts:?}"
    );
}

#[test]
fn timestamps_are_rfc3339_and_survive_reopen() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("fleet.db");
    {
        let conn = Connection::open(&path).expect("open file db");
        ensure_tables(&conn).unwrap();
        create_task(&conn, "persisted", "work", "alice", None, None).unwrap();
    }
    let conn = Connection::open(&path).expect("reopen file db");
    let tasks = list_tasks(&conn, None, None).unwrap();
    assert_eq!(tasks.len(), 1);
    assert!(
        chrono::DateTime::parse_from_rfc3339(&tasks[0].created_at).is_ok(),
        "created_at must be RFC 3339, got {}",
        tasks[0].created_at
    );
}
