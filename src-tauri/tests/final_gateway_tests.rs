//! FINAL ROUND — gateway budget/rate-limit/redirect residuals (fixes 6 & 7).
//!
//! Hermetic: SQLite temp databases and a loopback TCP stub. No external network.

use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::team_host::gateway;
use rusqlite::{params, Connection};
use std::io::{Read, Write};
use std::sync::Mutex;

static POLICY_LOCK: Mutex<()> = Mutex::new(());

fn key_db() -> (tempfile::TempDir, std::path::PathBuf, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("gateway.db");
    let conn = Connection::open(&db).expect("open db");
    gateway::ensure_gateway_schema(&conn).expect("gateway schema");
    (dir, db, conn)
}

fn insert_key(conn: &Connection, id: &str, budget: Option<i64>, used: i64, revoked: bool) {
    conn.execute(
        "INSERT INTO gateway_client_keys
             (id, name, key_hash, scopes, token_budget, tokens_used, rate_limit_per_min, created_at, revoked_at)
         VALUES (?1, 'test', ?2, '[\"inference:chat\"]', ?3, ?4, NULL, 'now', ?5)",
        params![
            id,
            format!("hash-{id}"),
            budget,
            used,
            if revoked { Some("now") } else { None }
        ],
    )
    .unwrap();
}

fn tokens_used(conn: &Connection, id: &str) -> i64 {
    conn.query_row(
        "SELECT tokens_used FROM gateway_client_keys WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

// ── Fix 6: atomic budget admission ──────────────────────────────────────────

#[test]
fn final_budget_reservation_is_atomic_and_settles() {
    let (_dir, db, conn) = key_db();
    insert_key(&conn, "k1", Some(10), 0, false);

    // 6 + 6 would exceed 10 — the second reservation must fail in SQL, not on a
    // stale in-memory value.
    assert!(gateway::reserve_gateway_tokens(&db, "k1", 6).is_ok());
    assert_eq!(tokens_used(&conn, "k1"), 6);
    assert_eq!(
        gateway::reserve_gateway_tokens(&db, "k1", 6).unwrap_err(),
        "budget_exceeded"
    );
    assert!(gateway::reserve_gateway_tokens(&db, "k1", 4).is_ok());
    assert_eq!(tokens_used(&conn, "k1"), 10);

    // Settle down to the real usage and confirm headroom returns.
    gateway::settle_gateway_tokens(&db, "k1", 4, 2);
    assert_eq!(tokens_used(&conn, "k1"), 8);
    assert!(gateway::reserve_gateway_tokens(&db, "k1", 3).is_err());
    assert!(gateway::reserve_gateway_tokens(&db, "k1", 2).is_ok());

    // Revoked keys are refused outright.
    insert_key(&conn, "revoked", Some(10), 0, true);
    assert!(gateway::reserve_gateway_tokens(&db, "revoked", 1).is_err());
}

#[test]
fn final_settle_never_underflows_usage() {
    let (_dir, db, conn) = key_db();
    insert_key(&conn, "k2", None, 1, false);
    gateway::settle_gateway_tokens(&db, "k2", 5, 0);
    assert_eq!(tokens_used(&conn, "k2"), 0);
}

#[test]
fn final_legacy_token_has_no_budget_row() {
    let (_dir, db, _conn) = key_db();
    assert!(gateway::reserve_gateway_tokens(&db, "legacy-shared-token", 999).is_ok());
}

#[test]
fn final_token_estimator_is_conservative() {
    assert_eq!(gateway::estimate_tokens(""), 0);
    assert!(gateway::estimate_tokens("abcdefgh") >= 2);
}

// ── Fix 7: redirect to a denied host is blocked ─────────────────────────────

#[tokio::test]
async fn final_redirect_to_denied_host_is_blocked() {
    let _guard = POLICY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let original = egress::get_egress_policy();

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let port = listener.local_addr().unwrap().port();
    let stub = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let response = "HTTP/1.1 302 Found\r\n\
                            Location: http://denied.example/steal\r\n\
                            Content-Length: 0\r\n\
                            Connection: close\r\n\r\n";
            let _ = stream.write_all(response.as_bytes());
        }
    });

    // Only the loopback stub is allowed; denied.example is not on the list.
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec![format!("127.0.0.1:{port}")],
        deny_all: false,
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .redirect(egress::egress_checked_redirect_policy())
        .build()
        .expect("build client");
    let result = client
        .get(format!("http://127.0.0.1:{port}/start"))
        .send()
        .await;

    egress::set_egress_policy(original);
    let _ = stub.join();

    let error = result.expect_err("the 302 to a denied host must not be followed");
    // reqwest wraps a custom redirect-policy error, so inspect the whole chain.
    let mut chain = String::new();
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(&error);
    while let Some(cause) = current {
        chain.push_str(&cause.to_string());
        chain.push_str(" | ");
        current = cause.source();
    }
    assert!(
        chain.contains("Egress policy blocked redirect") || chain.contains("Egress denied"),
        "unexpected error chain: {chain}"
    );
}
