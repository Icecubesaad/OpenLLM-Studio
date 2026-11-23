//! FINAL ROUND 9 — backend / security defect regression tests.
//!
//! Production sources are `#[path]`-included so these tests exercise the exact
//! shipped code, not a copy. Coverage:
//!   * JIT approval uses the authoritative actor and enforces separation of
//!     duties (the requester can never approve their own request);
//!   * read paths never mutate campaigns or NHI TTLs;
//!   * one vote per reviewer, so approval COUNT cannot be inflated;
//!   * deployment bundles require an approved intake;
//!   * intake decisions require a triaged intake.

#[path = "../src/use_case_intake.rs"]
mod use_case_intake;
#[path = "../src/access_reviews.rs"]
mod access_reviews;
#[path = "../src/deploy_bundle.rs"]
mod deploy_bundle;

use rusqlite::{params, Connection};
use std::path::PathBuf;

fn access_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory access db");
    access_reviews::ensure_tables(&conn).expect("access tables");
    conn
}

fn intake_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory intake db");
    use_case_intake::ensure_tables(&conn).expect("intake tables");
    conn
}

// ── 1. Authoritative JIT approver + separation of duties ───────────────────

#[test]
fn final9_jit_approver_is_authoritative_and_separation_of_duties_enforced() {
    let conn = access_db();
    let request = access_reviews::create_jit_request(
        &conn,
        "prod-db",
        "incident 42",
        30,
        "alice@example.com",
    )
    .unwrap();
    assert_eq!(request.status, access_reviews::JIT_PENDING);

    // The renderer may pass any `approver` string. The command ignores it and
    // passes only the authoritative actor, which is what the core records.
    let approved = access_reviews::approve_jit_request(
        &conn,
        &request.id,
        "spoofed-renderer-value",
        "bob@example.com",
    )
    .unwrap();
    assert_eq!(approved.status, access_reviews::JIT_APPROVED);
    assert_eq!(approved.approver.as_deref(), Some("bob@example.com"));
    assert_ne!(approved.approver.as_deref(), Some("spoofed-renderer-value"));
    assert!(approved.decided_at.is_some());

    // The request owner cannot approve their own request, including with a
    // case/whitespace variation of the same identity.
    let own = access_reviews::create_jit_request(
        &conn,
        "prod-db",
        "self approval",
        30,
        "carol@example.com",
    )
    .unwrap();
    let error = access_reviews::approve_jit_request(
        &conn,
        &own.id,
        "carol@example.com",
        "  CAROL@EXAMPLE.COM ",
    )
    .unwrap_err();
    assert!(error.contains("Separation of duties"), "{error}");
    let still_pending = access_reviews::list_jit(&conn)
        .unwrap()
        .into_iter()
        .find(|r| r.id == own.id)
        .unwrap();
    assert_eq!(still_pending.status, access_reviews::JIT_PENDING);
    assert!(still_pending.approver.is_none());

    // A genuinely different authoritative actor may still approve it.
    let approved_by_other =
        access_reviews::approve_jit_request(&conn, &own.id, "ignored", "dave@example.com").unwrap();
    assert_eq!(approved_by_other.approver.as_deref(), Some("dave@example.com"));
}

// ── 2. Reads must not mutate ───────────────────────────────────────────────

#[test]
fn final9_list_paths_do_not_revoke_or_expire() {
    let conn = access_db();
    let asset = access_reviews::register_nhi(
        &conn,
        "stale-agent",
        "platform",
        "ci",
        "2020-01-01T00:00:00+00:00",
        "admin",
    )
    .unwrap();
    let campaign = access_reviews::create_access_review(&conn, "overdue", 21, "admin").unwrap();
    conn.execute(
        "UPDATE access_reviews SET due_at = ?1 WHERE id = ?2",
        params!["2000-01-01T00:00:00+00:00", campaign.id],
    )
    .unwrap();

    // Both records are overdue/expired, but listing them must be side-effect
    // free: the asset stays active and the campaign stays open.
    let listed = access_reviews::list_nhi(&conn).unwrap();
    assert_eq!(
        listed.iter().find(|a| a.id == asset.id).unwrap().status,
        access_reviews::NHI_ACTIVE
    );
    let reviews = access_reviews::list_access_reviews(&conn).unwrap();
    assert_eq!(
        reviews.iter().find(|r| r.id == campaign.id).unwrap().status,
        access_reviews::REVIEW_OPEN
    );

    // The explicit write-gated helpers are what actually mutate state.
    assert_eq!(
        access_reviews::expire_nhi_assets(&conn, "2999-01-01T00:00:00+00:00"),
        1
    );
    let swept = access_reviews::auto_revoke_overdue(&conn, "2999-01-01T00:00:00+00:00");
    assert_eq!(swept.campaigns_closed, 1);

    let after = access_reviews::list_nhi(&conn).unwrap();
    assert_eq!(
        after.iter().find(|a| a.id == asset.id).unwrap().status,
        access_reviews::NHI_EXPIRED
    );
    let after = access_reviews::list_access_reviews(&conn).unwrap();
    assert_eq!(
        after.iter().find(|r| r.id == campaign.id).unwrap().status,
        access_reviews::REVIEW_CLOSED
    );

    // Reads after the sweep are still pure.
    assert_eq!(
        access_reviews::list_nhi(&conn).unwrap().len(),
        access_reviews::list_nhi(&conn).unwrap().len()
    );
}

// ── 3. Vote de-duplication ─────────────────────────────────────────────────

fn vote_count(conn: &Connection, review_id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM access_review_votes WHERE review_id = ?1",
        params![review_id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn final9_repeated_votes_cannot_inflate_approval_count() {
    let conn = access_db();
    let campaign = access_reviews::create_access_review(&conn, "dedup", 21, "admin").unwrap();
    let asset = access_reviews::register_nhi(&conn, "agent", "platform", "ci", "2030-01-01", "admin")
        .unwrap();

    for _ in 0..5 {
        access_reviews::cast_access_review_vote(&conn, &campaign.id, "approve", "bob").unwrap();
    }
    assert_eq!(vote_count(&conn, &campaign.id), 1);

    // The database itself enforces one vote per (review, reviewer), even for a
    // writer that bypasses the helper.
    let direct = conn.execute(
        "INSERT INTO access_review_votes (id, review_id, reviewer, decision, created_at)
         VALUES ('dup', ?1, 'bob', 'approve', 'now')",
        params![campaign.id],
    );
    assert!(direct.is_err(), "unique(review_id, reviewer) must be enforced");

    // Changing a decision replaces the existing vote instead of adding one.
    access_reviews::cast_access_review_vote(&conn, &campaign.id, "reject", "bob").unwrap();
    assert_eq!(vote_count(&conn, &campaign.id), 1);
    let decision: String = conn
        .query_row(
            "SELECT decision FROM access_review_votes WHERE review_id = ?1 AND reviewer = 'bob'",
            params![campaign.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(decision, "reject");

    // With no approval vote, the overdue campaign revokes its active asset.
    let swept = access_reviews::auto_revoke_overdue(&conn, "2999-01-01T00:00:00+00:00");
    assert_eq!(swept.campaigns_closed, 1);
    assert_eq!(swept.assets_revoked, 1);

    // Different reviewers still get distinct votes.
    let campaign2 = access_reviews::create_access_review(&conn, "multi", 21, "admin").unwrap();
    access_reviews::cast_access_review_vote(&conn, &campaign2.id, "approve", "bob").unwrap();
    access_reviews::cast_access_review_vote(&conn, &campaign2.id, "approve", "carol").unwrap();
    assert_eq!(vote_count(&conn, &campaign2.id), 2);
    let approvals: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM access_review_votes
             WHERE review_id = ?1 AND decision = 'approve'",
            params![campaign2.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(approvals, 2);
}

// ── 4. Deployment bundles require approval ────────────────────────────────

#[test]
fn final9_bundle_generation_requires_approved_intake() {
    let dir = tempfile::tempdir().unwrap();
    let db: PathBuf = dir.path().join("app.db");
    {
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))
            .unwrap();
        conn.execute(
            "INSERT INTO use_cases
                (id, owner, use_case, data_class, traffic, model_preference,
                 baseline_json, tier, status, created_at, updated_at)
             VALUES ('uc-1', 'alice', 'workflow', 'internal', 'low', 'model',
                     '{}', 'tier2', ?1, 'now', 'now')",
            params!["submitted"],
        )
        .unwrap();
    }

    for status in ["submitted", "triaged", "rejected"] {
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute(
                "UPDATE use_cases SET status = ?1 WHERE id = 'uc-1'",
                params![status],
            )
            .unwrap();
        }
        let error = deploy_bundle::generate_bundle(&db, "uc-1", "helm").unwrap_err();
        assert!(error.contains("approved"), "{error}");
        assert!(error.contains(status), "{error}");
    }

    // Rejected attempts must not leave a bundle directory behind.
    let bundles = dir.path().join("deploy-bundles");
    assert!(!bundles.exists() || std::fs::read_dir(&bundles).unwrap().next().is_none());

    {
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "UPDATE use_cases SET status = 'approved' WHERE id = 'uc-1'",
            [],
        )
        .unwrap();
    }
    let bundle = deploy_bundle::generate_bundle(&db, "uc-1", "helm").unwrap();
    assert_eq!(bundle.target, "helm");
    assert!(std::path::Path::new(&bundle.manifest_path).exists());
}

// ── 5. Intake decisions require triage ────────────────────────────────────

#[test]
fn final9_intake_decision_requires_triaged_status() {
    let conn = intake_db();
    let record = use_case_intake::create_intake(
        &conn,
        "alice@example.com",
        "PHI assistant",
        "confidential",
        "low",
        "local-model",
        "{}",
        "alice@example.com",
    )
    .unwrap();
    assert_eq!(record.status, use_case_intake::STATUS_SUBMITTED);

    // Neither approval nor rejection is legal straight from `submitted`.
    for decision in ["approve", "reject"] {
        let error = use_case_intake::decide_intake(
            &conn,
            &record.id,
            decision,
            r#"{"reason":"too soon"}"#,
            "reviewer@example.com",
        )
        .unwrap_err();
        assert!(error.contains("triaged"), "{error}");
    }
    let unchanged = use_case_intake::list_intakes(&conn)
        .unwrap()
        .into_iter()
        .find(|r| r.id == record.id)
        .unwrap();
    assert_eq!(unchanged.status, use_case_intake::STATUS_SUBMITTED);

    let triaged =
        use_case_intake::triage_intake(&conn, &record.id, "2", "reviewer@example.com").unwrap();
    assert_eq!(triaged.status, use_case_intake::STATUS_TRIAGED);
    let approved = use_case_intake::decide_intake(
        &conn,
        &record.id,
        "approve",
        r#"{"reason":"security review passed"}"#,
        "reviewer@example.com",
    )
    .unwrap();
    assert_eq!(approved.status, use_case_intake::STATUS_APPROVED);
    assert_eq!(
        approved.decision_reason.as_deref(),
        Some("security review passed")
    );
}
