//! FINAL ROUND 8 — backend product layer acceptance tests.
//!
//! Covers the exact features requested by the implementation brief:
//! intake state machine, JIT expiry, access-review auto-revoke, discovery of
//! the three known localhost ports, deployment-bundle manifest hashing and the
//! six-month audit retention floor. Production sources are `#[path]`-included
//! where possible so the shipped code (not a copy) is exercised.

#[path = "../src/use_case_intake.rs"]
mod use_case_intake;
#[path = "../src/access_reviews.rs"]
mod access_reviews;
#[path = "../src/deploy_bundle.rs"]
mod deploy_bundle;
#[path = "../src/discovery.rs"]
mod discovery;

use chrono::NaiveDate;
use openllm_studio_lib::evidence;
use rusqlite::{params, Connection};
use std::path::PathBuf;

fn intake_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory db");
    use_case_intake::ensure_tables(&conn).expect("intake tables");
    conn
}

fn access_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory db");
    access_reviews::ensure_tables(&conn).expect("access tables");
    conn
}

// ── E2: intake state machine ───────────────────────────────────────────────

#[test]
fn final8_intake_state_machine_and_sla() {
    let conn = intake_db();
    let record = use_case_intake::create_intake(
        &conn,
        "owner@example.com",
        "Claims triage copilot",
        "confidential",
        "25 req/s",
        "llama3.2:3b",
        r#"{"manual_hours":20,"latency_ms":1500}"#,
        "owner@example.com",
    )
    .expect("intake created");
    assert_eq!(record.status, use_case_intake::STATUS_SUBMITTED);
    assert!(record.sla_due_at.is_none());

    let triaged = use_case_intake::triage_intake(&conn, &record.id, "2", "reviewer@example.com")
        .expect("triaged");
    assert_eq!(triaged.status, use_case_intake::STATUS_TRIAGED);
    assert_eq!(triaged.tier.as_deref(), Some(use_case_intake::TIER_2));
    let due = triaged.sla_due_at.expect("SLA due date");
    assert!(due.contains('T'));

    let approved = use_case_intake::decide_intake(
        &conn,
        &record.id,
        "approve",
        r#"{"reason":"security review passed"}"#,
        "reviewer@example.com",
    )
    .expect("approved");
    assert_eq!(approved.status, use_case_intake::STATUS_APPROVED);
    assert_eq!(
        approved.decision_reason.as_deref(),
        Some("security review passed")
    );
    assert!(use_case_intake::decide_intake(&conn, &record.id, "reject", "{}", "r").is_err());
}

#[test]
fn final8_intake_tier1_auto_approve_and_business_days() {
    let conn = intake_db();
    let low = use_case_intake::create_intake(
        &conn,
        "owner@example.com",
        "Docs search",
        "public",
        "low",
        "local-model",
        "{}",
        "owner@example.com",
    )
    .unwrap();
    let auto = use_case_intake::triage_intake(&conn, &low.id, "tier-1", "policy").unwrap();
    assert_eq!(auto.status, use_case_intake::STATUS_APPROVED);

    let high = use_case_intake::create_intake(
        &conn,
        "owner@example.com",
        "PHI assistant",
        "confidential",
        "low",
        "local-model",
        "{}",
        "owner@example.com",
    )
    .unwrap();
    let review = use_case_intake::triage_intake(&conn, &high.id, "tier1", "policy").unwrap();
    assert_eq!(review.status, use_case_intake::STATUS_TRIAGED);

    // Friday -> +5 business days lands on the following Friday.
    let friday = NaiveDate::from_ymd_opt(2026, 11, 27).unwrap();
    assert_eq!(
        use_case_intake::add_business_days(friday, 5)
            .format("%Y-%m-%d")
            .to_string(),
        "2026-12-04"
    );
}

// ── E9: JIT expiry ─────────────────────────────────────────────────────────

#[test]
fn final8_jit_expiry_blocks_late_approval() {
    let conn = access_db();
    let request = access_reviews::create_jit_request(
        &conn,
        "prod-gateway",
        "incident response",
        15,
        "alice@example.com",
    )
    .unwrap();
    assert_eq!(request.status, access_reviews::JIT_PENDING);

    let approved =
        access_reviews::approve_jit_request(&conn, &request.id, "bob@example.com", "policy").unwrap();
    assert_eq!(approved.status, access_reviews::JIT_APPROVED);

    // A fresh request is expired by an injected clock without sleeping.
    let expiring = access_reviews::create_jit_request(&conn, "prod-db", "maintenance", 15, "alice")
        .unwrap();
    assert_eq!(
        access_reviews::expire_jit_requests(&conn, "2999-01-01T00:00:00+00:00"),
        1
    );
    let expired = access_reviews::list_jit(&conn).unwrap().into_iter()
        .find(|item| item.id == expiring.id)
        .expect("expired request is still listed");
    assert_eq!(expired.status, access_reviews::JIT_EXPIRED);
    assert!(access_reviews::approve_jit_request(&conn, &expiring.id, "bob", "policy").is_err());
}

// ── E9: access-review auto-revoke ──────────────────────────────────────────

#[test]
fn final8_access_review_auto_revoke_and_vote_exemption() {
    let conn = access_db();
    let asset = access_reviews::register_nhi(
        &conn,
        "ci-agent",
        "platform@example.com",
        "deployments",
        "2030-01-01",
        "admin",
    )
    .unwrap();
    let campaign =
        access_reviews::create_access_review(&conn, "21-day review", 21, "admin").unwrap();
    assert_eq!(campaign.status, access_reviews::REVIEW_OPEN);

    let before = access_reviews::auto_revoke_overdue(&conn, "2020-01-01T00:00:00+00:00");
    assert_eq!(before.campaigns_closed, 0);
    assert_eq!(before.assets_revoked, 0);

    let result = access_reviews::auto_revoke_overdue(&conn, "2999-01-01T00:00:00+00:00");
    assert_eq!(result.campaigns_closed, 1);
    assert_eq!(result.assets_revoked, 1);
    let revoked = access_reviews::list_nhi(&conn).unwrap().into_iter()
        .find(|item| item.id == asset.id)
        .unwrap();
    assert_eq!(revoked.status, access_reviews::NHI_REVOKED);
    assert!(revoked.revoked_at.is_some());

    // A campaign with an approval vote keeps its assets.
    let asset2 = access_reviews::register_nhi(
        &conn,
        "second-agent",
        "platform@example.com",
        "reporting",
        "2030-01-01",
        "admin",
    )
    .unwrap();
    let campaign2 = access_reviews::create_access_review(&conn, "approved review", 21, "admin").unwrap();
    access_reviews::cast_access_review_vote(&conn, &campaign2.id, "approve", "reviewer").unwrap();
    let result2 = access_reviews::auto_revoke_overdue(&conn, "2999-01-01T00:00:00+00:00");
    assert_eq!(result2.assets_revoked, 0);
    let kept = access_reviews::list_nhi(&conn).unwrap().into_iter()
        .find(|item| item.id == asset2.id)
        .unwrap();
    assert_eq!(kept.status, access_reviews::NHI_ACTIVE);
}

// ── E6: discovery known ports ──────────────────────────────────────────────

#[test]
fn final8_discovery_known_ports_and_loopback_only() {
    let endpoints: Vec<(String, String, u16)> = discovery::KNOWN_ENDPOINTS
        .iter()
        .map(|(kind, name, port)| (kind.to_string(), name.to_string(), *port))
        .collect();
    assert_eq!(
        endpoints.iter().map(|item| item.2).collect::<Vec<_>>(),
        vec![11434, 8000, 12434]
    );

    let results = discovery::scan_local_endpoints();
    assert_eq!(results.len(), discovery::KNOWN_ENDPOINTS.len() + 3);
    for (_, _, port) in endpoints {
        let item = results
            .iter()
            .find(|item| item.base_url == format!("http://127.0.0.1:{port}"))
            .expect("known endpoint reported");
        assert!(item.auth_hint.len() < 200);
    }
    // No target outside loopback may ever be scanned.
    assert!(discovery::validate_scan_target("127.0.0.1:11434").is_ok());
    assert!(discovery::validate_scan_target("192.168.1.10:8000").is_err());
    assert!(discovery::validate_scan_target("[::1]:12434").is_ok());
}

// ── E7: bundle manifest hashes ─────────────────────────────────────────────

#[test]
fn final8_bundle_manifest_sha256_matches_written_files() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db: PathBuf = dir.path().join("app.db");
    {
        let conn = Connection::open(&db).expect("db");
        conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))
            .expect("tables");
        conn.execute(
            "INSERT INTO use_cases
                (id, owner, use_case, data_class, traffic, model_preference, baseline_json,
                 tier, status, created_at, updated_at)
             VALUES ('uc-final8', 'owner@example.com', 'Approved workflow', 'internal',
                     'high', 'local-model', ?1, 'tier2', 'approved', 'now', 'now')",
            params![r#"{"manual_hours":8,"ollm_live_secret":"ollm_live_do_not_export"}"#],
        )
        .unwrap();
    }

    for target in deploy_bundle::TARGETS {
        let bundle = deploy_bundle::generate_bundle(&db, "uc-final8", target)
            .expect("bundle generated");
        assert!(!bundle.files.is_empty());
        let manifest: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&bundle.manifest_path).unwrap()).unwrap();
        assert_eq!(manifest["deployment_id"], bundle.deployment_id);
        assert_eq!(manifest["target"], target);

        for file in &bundle.files {
            let bytes = std::fs::read(std::path::Path::new(&bundle.directory).join(&file.path))
                .unwrap();
            use sha2::{Digest, Sha256};
            let mut hasher = Sha256::new();
            hasher.update(&bytes);
            let digest = hex::encode(hasher.finalize());
            assert_eq!(digest, file.sha256, "hash mismatch for {}", file.path);
            assert_eq!(file.bytes, bytes.len());
            assert!(!String::from_utf8_lossy(&bytes).contains("ollm_live_do_not_export"));
        }
    }
}

// ── E8: retention floor ────────────────────────────────────────────────────

#[test]
fn final8_retention_refuses_under_six_months_and_records_schedule() {
    assert!(evidence::validate_retention_months(1).is_err());
    assert!(evidence::validate_retention_months(5).is_err());
    assert_eq!(evidence::validate_retention_months(6).unwrap(), 6);

    let conn = Connection::open_in_memory().unwrap();
    let default = evidence::effective_retention_policy(&conn).unwrap();
    assert_eq!(default.months, 6);
    assert!(evidence::set_retention_policy(&conn, 3, false, "admin").is_err());

    let schedule = evidence::create_export_schedule(
        &conn,
        "json",
        24,
        "auditor@example.com",
        "admin@example.com",
    )
    .unwrap();
    assert_eq!(schedule.interval_hours, 24);
    assert_eq!(evidence::list_export_schedules(&conn).unwrap().len(), 1);
}
