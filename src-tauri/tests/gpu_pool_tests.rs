//! GPU capacity pool — integration tests.
//!
//! The production source is included by path so these tests exercise exactly
//! the same code the Tauri commands call, without depending on `lib.rs` module
//! registration. Pure logic runs against in-memory SQLite; one test uses a
//! tempfile-backed database to confirm the ledger survives a reopen.

#[path = "../src/gpu_pool.rs"]
mod gpu_pool;

use gpu_pool::{
    ensure_tables, heartbeat, list_nodes, pool_stats, record_usage, register_node, schedule_job,
    set_healthy, verify_model_sync,
};
use rusqlite::Connection;

fn fresh_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    ensure_tables(&conn).expect("ensure tables");
    conn
}

#[test]
fn scheduling_picks_node_with_most_free_vram() {
    let conn = fresh_db();
    let big = register_node(&conn, "big", 48.0, &[], "alice").expect("register big");
    let small = register_node(&conn, "small", 24.0, &[], "alice").expect("register small");

    // Reserve 40 GB on the 48 GB node: only 8 GB is actually free.
    let reserved = schedule_job(&conn, "model-a", 40.0, "alice").expect("reserve big node");
    assert_eq!(reserved.node_id, big.id);
    assert_eq!(reserved.kind, "scheduled");

    // A 12 GB job cannot fit on `big` but fits on `small` — the scheduler must
    // compare *free* VRAM, not total VRAM.
    let job = schedule_job(&conn, "model-b", 12.0, "alice").expect("schedule job");
    assert_eq!(job.node_id, small.id, "expected the node with more free VRAM");

    // Unhealthy nodes are never selected even when they have the most VRAM.
    set_healthy(&conn, &small.id, false, "alice").unwrap();
    let err = schedule_job(&conn, "model-c", 12.0, "alice").unwrap_err();
    assert!(err.contains("No healthy node"), "unexpected error: {err}");

    // A small job fits on the still-healthy big node's 8 GB of free VRAM.
    let last = schedule_job(&conn, "model-c", 6.0, "alice").expect("small job");
    assert_eq!(last.node_id, big.id);
}

#[test]
fn scheduling_is_deterministic_on_ties() {
    let conn = fresh_db();
    register_node(&conn, "zeta", 24.0, &[], "alice").unwrap();
    register_node(&conn, "alpha", 24.0, &[], "alice").unwrap();
    // Equal free VRAM: the documented tie-break (node id ascending) makes the
    // placement stable across runs for a given set of registered nodes.
    let mut ids: Vec<String> = list_nodes(&conn)
        .unwrap()
        .into_iter()
        .map(|n| n.id)
        .collect();
    ids.sort();
    let first = schedule_job(&conn, "model", 8.0, "alice").unwrap();
    let second = schedule_job(&conn, "model", 8.0, "alice").unwrap();
    assert_eq!(first.node_id, ids[0]);
    assert_eq!(second.node_id, ids[1]);
}

#[test]
fn verified_model_sync_detects_missing_and_unexpected_hashes() {
    let conn = fresh_db();
    let node = register_node(
        &conn,
        "worker-1",
        24.0,
        &["hash-a".into(), "hash-b".into()],
        "alice",
    )
    .unwrap();

    assert!(verify_model_sync(&conn, &node.id, &["hash-b".into(), "hash-a".into()])
        .unwrap()
        .is_empty());

    let drift = verify_model_sync(
        &conn,
        &node.id,
        &["hash-a".into(), "hash-c".into()],
    )
    .unwrap();
    assert_eq!(drift, vec!["hash-b".to_string(), "hash-c".to_string()]);

    // Heartbeat refreshes the recorded hashes and the mismatch disappears.
    heartbeat(&conn, &node.id, Some(&["hash-a".into(), "hash-c".into()]), None, "bob").unwrap();
    assert!(verify_model_sync(&conn, &node.id, &["hash-a".into(), "hash-c".into()])
        .unwrap()
        .is_empty());
}

#[test]
fn chargeback_accumulates_per_department() {
    let conn = fresh_db();
    let node = register_node(&conn, "worker-1", 24.0, &[], "alice").unwrap();
    record_usage(&conn, &node.id, 1_000, 60.0, "healthcare", "alice").unwrap();
    record_usage(&conn, &node.id, 250, 12.5, "healthcare", "alice").unwrap();
    record_usage(&conn, &node.id, 40, 3.0, "legal", "alice").unwrap();

    let stats = pool_stats(&conn).unwrap();
    assert_eq!(stats.node_count, 1);
    assert_eq!(stats.healthy_nodes, 1);
    assert_eq!(stats.usage_events, 3);
    assert_eq!(stats.total_tokens, 1_290);
    assert_eq!(stats.total_seconds, 75.5);
    assert_eq!(stats.chargeback.len(), 2);
    let healthcare = stats.chargeback.iter().find(|c| c.department == "healthcare").unwrap();
    assert_eq!(healthcare.tokens, 1_250);
    assert_eq!(healthcare.seconds, 72.5);
    assert_eq!(healthcare.events, 2);
}

#[test]
fn mutations_fail_closed_without_an_actor() {
    let conn = fresh_db();
    let node = register_node(&conn, "worker-1", 24.0, &[], "alice").unwrap();
    assert!(register_node(&conn, "worker-2", 24.0, &[], "  ").is_err());
    assert!(heartbeat(&conn, &node.id, None, None, "").is_err());
    assert!(schedule_job(&conn, "model", 4.0, "").is_err());
    assert!(record_usage(&conn, &node.id, 1, 1.0, "eng", "").is_err());
}

#[test]
fn ledger_survives_reopen() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("pool.db");
    let node_id;
    {
        let conn = Connection::open(&path).expect("open file db");
        ensure_tables(&conn).unwrap();
        let node = register_node(&conn, "persisted", 24.0, &["hash".into()], "alice").unwrap();
        node_id = node.id;
        record_usage(&conn, &node_id, 99, 9.0, "finance", "alice").unwrap();
    }
    let conn = Connection::open(&path).expect("reopen file db");
    assert_eq!(list_nodes(&conn).unwrap().len(), 1);
    assert!(verify_model_sync(&conn, &node_id, &["hash".into()])
        .unwrap()
        .is_empty());
    let stats = pool_stats(&conn).unwrap();
    assert_eq!(stats.total_tokens, 99);
    assert_eq!(stats.chargeback[0].department, "finance");
}
