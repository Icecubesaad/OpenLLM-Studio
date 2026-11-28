//! E2 — use-case intake, risk-tier SLA clock and approval state machine.
//!
//! Pure SQLite helpers live beside thin `#[tauri::command]` wrappers, matching
//! the `fleet_tasks` pattern: the authorizer / receipt logger / claim resolver
//! are injected at startup so this module can also be `#[path]`-included by
//! hermetic integration tests. No renderer-supplied identity is ever trusted —
//! commands resolve the authoritative claim (signed licence / validated
//! identity) through the injected resolver.
//!
//! State machine: `submitted -> triaged -> approved | rejected`. Tier 1 with a
//! low-sensitivity data class is auto-approved at triage time when policy
//! permits; every transition emits a signed receipt.

use chrono::{Datelike, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::OnceLock;
use uuid::Uuid;

/// Authorizer signature: `(connection, authoritative actor, permission name)`.
pub type IntakeAuthorizer = fn(&Connection, &str, &str) -> Result<(), String>;
/// Receipt logger: `(connection, event_type, actor, correlation_id, details)`.
pub type IntakeReceiptLogger =
    fn(&Connection, &str, Option<&str>, Option<&str>, &str) -> Result<(), String>;
/// Authoritative claim resolver: `(connection, renderer claim) -> actor`.
pub type IntakeClaimResolver = fn(&Connection, &str) -> String;

static AUTHORIZER: OnceLock<IntakeAuthorizer> = OnceLock::new();
static RECEIPT_LOGGER: OnceLock<IntakeReceiptLogger> = OnceLock::new();
static CLAIM_RESOLVER: OnceLock<IntakeClaimResolver> = OnceLock::new();

pub fn set_authorizer(authorizer: IntakeAuthorizer) {
    let _ = AUTHORIZER.set(authorizer);
}
pub fn set_receipt_logger(logger: IntakeReceiptLogger) {
    let _ = RECEIPT_LOGGER.set(logger);
}
pub fn set_claim_resolver(resolver: IntakeClaimResolver) {
    let _ = CLAIM_RESOLVER.set(resolver);
}

/// Resolve the actor for a command. A registered resolver that yields nothing
/// denies the operation rather than trusting the renderer's claim.
pub fn effective_actor(conn: &Connection, claimed: &str) -> Result<String, String> {
    match CLAIM_RESOLVER.get() {
        Some(resolve) => {
            let resolved = resolve(conn, claimed);
            if resolved.trim().is_empty() {
                Err(
                    "Unable to resolve an authoritative identity for this intake operation; \
                     refusing to trust the renderer-supplied actor"
                        .to_string(),
                )
            } else {
                Ok(resolved)
            }
        }
        None => Ok(claimed.to_string()),
    }
}

pub fn authorize(conn: &Connection, actor: &str, permission: &str) -> Result<(), String> {
    match AUTHORIZER.get() {
        Some(check) => check(conn, actor, permission),
        None => {
            #[cfg(test)]
            {
                tracing::warn!(actor, permission, "No intake authorizer registered; allowing in test build");
                Ok(())
            }
            #[cfg(not(test))]
            {
                tracing::error!(actor, permission, "No intake authorizer registered; refusing (fail closed)");
                Err("Intake authorization is unavailable; refusing the operation".to_string())
            }
        }
    }
}

fn emit_receipt(
    conn: &Connection,
    event_type: &str,
    actor: Option<&str>,
    correlation_id: Option<&str>,
    details: &str,
) {
    if let Some(logger) = RECEIPT_LOGGER.get() {
        if let Err(error) = logger(conn, event_type, actor, correlation_id, details) {
            tracing::warn!(event_type, %error, "failed to write intake audit receipt");
        }
    }
}

pub const STATUS_SUBMITTED: &str = "submitted";
pub const STATUS_TRIAGED: &str = "triaged";
pub const STATUS_APPROVED: &str = "approved";
pub const STATUS_REJECTED: &str = "rejected";

pub const TIER_1: &str = "tier1";
pub const TIER_2: &str = "tier2";
pub const TIER_3: &str = "tier3";

/// Per-tier SLA in business days (plan §3: 5 / 15 / 30).
pub fn sla_business_days(tier: &str) -> Option<i64> {
    match tier {
        TIER_1 => Some(5),
        TIER_2 => Some(15),
        TIER_3 => Some(30),
        _ => None,
    }
}

/// Normalise the tier argument. Accepts `1`, `tier1`, `tier-1`, `T1`.
pub fn normalize_tier(raw: &str) -> Result<String, String> {
    let t = raw.trim().to_ascii_lowercase().replace([' ', '_'], "-");
    match t.as_str() {
        "1" | "tier1" | "tier-1" | "t1" => Ok(TIER_1.to_string()),
        "2" | "tier2" | "tier-2" | "t2" => Ok(TIER_2.to_string()),
        "3" | "tier3" | "tier-3" | "t3" => Ok(TIER_3.to_string()),
        _ => Err("Tier must be 1, 2 or 3".to_string()),
    }
}

/// Add `days` business days to `from`, skipping Saturdays and Sundays.
/// Deliberately simple weekday math (no holiday calendar), as allowed by the
/// product plan.
pub fn add_business_days(from: NaiveDate, days: i64) -> NaiveDate {
    let mut date = from;
    let mut remaining = days.max(0);
    while remaining > 0 {
        date = date.succ_opt().unwrap_or(date);
        // weekday(): Mon=0 .. Sun=6
        if date.weekday().num_days_from_monday() < 5 {
            remaining -= 1;
        }
    }
    date
}

/// Format an SLA due timestamp at end-of-day UTC for the given tier.
pub fn sla_due_at(tier: &str, from: NaiveDate) -> Option<String> {
    let days = sla_business_days(tier)?;
    let due = add_business_days(from, days);
    Some(format!("{}T23:59:59+00:00", due.format("%Y-%m-%d")))
}

/// Policy-as-code for low-risk auto approval. Tier 1 with public/internal data
/// is auto-approved; confidential/regulated data always enters review. The
/// `OPENLLM_INTAKE_NO_AUTO_APPROVE=1` override lets an administrator disable the
/// shortcut without code changes.
pub fn tier_auto_approval_allowed(tier: &str, data_class: &str) -> bool {
    let class = data_class.trim().to_ascii_lowercase();
    tier == TIER_1 && matches!(class.as_str(), "public" | "internal" | "")
}

pub fn auto_approval_enabled() -> bool {
    !std::env::var("OPENLLM_INTAKE_NO_AUTO_APPROVE")
        .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

/// Create the intake tables defensively. The canonical DDL lives in migration
/// 045; embedding the same idempotent script keeps this module independently
/// testable (integration tests open a bare in-memory database).
pub fn ensure_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))
        .map_err(|e| format!("DB error: {e}"))
}

fn open_connection(path: impl AsRef<Path>) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("DB error: {e}"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| format!("DB error: {e}"))?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(conn)
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UseCase {
    pub id: String,
    pub owner: String,
    pub use_case: String,
    pub data_class: String,
    pub traffic: String,
    pub model_preference: String,
    pub baseline_json: String,
    pub tier: Option<String>,
    pub status: String,
    pub decision_reason: Option<String>,
    pub review_json: Option<String>,
    pub sla_due_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

const USE_CASE_COLS: &str =
    "id, owner, use_case, data_class, traffic, model_preference, baseline_json, \
     tier, status, decision_reason, review_json, sla_due_at, created_at, updated_at";

fn row_to_use_case(row: &Row<'_>) -> rusqlite::Result<UseCase> {
    Ok(UseCase {
        id: row.get(0)?,
        owner: row.get(1)?,
        use_case: row.get(2)?,
        data_class: row.get(3)?,
        traffic: row.get(4)?,
        model_preference: row.get(5)?,
        baseline_json: row.get(6)?,
        tier: row.get(7)?,
        status: row.get(8)?,
        decision_reason: row.get(9)?,
        review_json: row.get(10)?,
        sla_due_at: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

fn use_case_by_id(conn: &Connection, id: &str) -> Result<UseCase, String> {
    conn.query_row(
        &format!("SELECT {USE_CASE_COLS} FROM use_cases WHERE id = ?1"),
        params![id],
        row_to_use_case,
    )
    .optional()
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| "Use case not found.".to_string())
}

fn required(value: &str, label: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(format!("{label} must not be empty."));
    }
    Ok(value.to_string())
}

/// Create a use-case record. The baseline is captured before anything is
/// issued, so it is validated as JSON at intake time.
pub fn create_intake(
    conn: &Connection,
    owner: &str,
    use_case: &str,
    data_class: &str,
    traffic: &str,
    model_preference: &str,
    baseline_json: &str,
    actor: &str,
) -> Result<UseCase, String> {
    ensure_tables(conn)?;
    let owner = required(owner, "Owner")?;
    let use_case = required(use_case, "Use case")?;
    let data_class = required(data_class, "Data classification")?;
    let traffic = required(traffic, "Expected traffic")?;
    let model_preference = required(model_preference, "Model preference")?;
    let baseline = if baseline_json.trim().is_empty() {
        "{}".to_string()
    } else {
        baseline_json.trim().to_string()
    };
    serde_json::from_str::<serde_json::Value>(&baseline)
        .map_err(|e| format!("Baseline must be valid JSON: {e}"))?;

    let id = format!("uc_{}", Uuid::new_v4().simple());
    let timestamp = now_rfc3339();
    conn.execute(
        "INSERT INTO use_cases
            (id, owner, use_case, data_class, traffic, model_preference, baseline_json,
             tier, status, decision_reason, review_json, sla_due_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, NULL, NULL, NULL, ?9, ?9)",
        params![
            id,
            owner,
            use_case,
            data_class,
            traffic,
            model_preference,
            baseline,
            STATUS_SUBMITTED,
            timestamp
        ],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = use_case_by_id(conn, &id)?;
    emit_receipt(
        conn,
        "intake.created",
        Some(actor),
        Some(&record.id),
        &format!("intake submitted by {owner} for {use_case}"),
    );
    Ok(record)
}

pub fn list_intakes(conn: &Connection) -> Result<Vec<UseCase>, String> {
    ensure_tables(conn)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {USE_CASE_COLS} FROM use_cases ORDER BY created_at DESC, id DESC"
        ))
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], row_to_use_case)
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

/// Triage sets the tier SLA clock. Tier 1 with low-sensitivity data is
/// auto-approved by policy and skips the review lane.
pub fn triage_intake(
    conn: &Connection,
    id: &str,
    tier: &str,
    actor: &str,
) -> Result<UseCase, String> {
    ensure_tables(conn)?;
    let tier = normalize_tier(tier)?;
    let current = use_case_by_id(conn, id)?;
    if current.status != STATUS_SUBMITTED {
        return Err(format!(
            "Only a submitted use case can be triaged (current status: {}).",
            current.status
        ));
    }
    let due = sla_due_at(&tier, Utc::now().date_naive())
        .ok_or_else(|| "Invalid tier".to_string())?;
    let auto_approve = auto_approval_enabled()
        && tier_auto_approval_allowed(&tier, &current.data_class);
    let (status, decision_reason, review_json) = if auto_approve {
        (
            STATUS_APPROVED,
            Some("Auto-approved by policy: Tier 1 with public/internal data classification".to_string()),
            Some(
                serde_json::json!({
                    "auto": true,
                    "tier": tier,
                    "policy": "tier1_low_data_class",
                    "actor": actor,
                })
                .to_string(),
            ),
        )
    } else {
        (STATUS_TRIAGED, None, None)
    };
    let timestamp = now_rfc3339();
    conn.execute(
        "UPDATE use_cases SET tier = ?1, status = ?2, decision_reason = ?3, \
         review_json = ?4, sla_due_at = ?5, updated_at = ?6 WHERE id = ?7",
        params![tier, status, decision_reason, review_json, due, timestamp, id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = use_case_by_id(conn, id)?;
    emit_receipt(
        conn,
        if auto_approve {
            "intake.auto_approved"
        } else {
            "intake.triaged"
        },
        Some(actor),
        Some(id),
        &format!("tier={tier} sla_due_at={due} status={status}"),
    );
    Ok(record)
}

/// Approve or reject a triaged use case. `review_json` is stored verbatim as
/// the security-review artifact; its optional `reason` field becomes the
/// human-readable decision reason.
pub fn decide_intake(
    conn: &Connection,
    id: &str,
    decision: &str,
    review_json: &str,
    actor: &str,
) -> Result<UseCase, String> {
    ensure_tables(conn)?;
    let decision = match decision.trim().to_ascii_lowercase().as_str() {
        "approve" | "approved" | "allow" => STATUS_APPROVED,
        "reject" | "rejected" | "deny" => STATUS_REJECTED,
        _ => return Err("Decision must be 'approve' or 'reject'.".to_string()),
    };
    let review = if review_json.trim().is_empty() {
        "{}".to_string()
    } else {
        review_json.trim().to_string()
    };
    serde_json::from_str::<serde_json::Value>(&review)
        .map_err(|e| format!("Review artifact must be valid JSON: {e}"))?;
    let reason = serde_json::from_str::<serde_json::Value>(&review)
        .ok()
        .and_then(|value| {
            value
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });

    let current = use_case_by_id(conn, id)?;
    // A decision is only legal after triage: `submitted` intakes still need a
    // tier and SLA clock, and approved/rejected decisions are terminal.
    if current.status != STATUS_TRIAGED {
        return Err(format!(
            "Only a triaged use case can be approved or rejected (current status: {}).",
            current.status
        ));
    }
    let timestamp = now_rfc3339();
    conn.execute(
        "UPDATE use_cases SET status = ?1, decision_reason = ?2, review_json = ?3, \
         updated_at = ?4 WHERE id = ?5",
        params![decision, reason, review, timestamp, id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = use_case_by_id(conn, id)?;
    emit_receipt(
        conn,
        if decision == STATUS_APPROVED {
            "intake.approved"
        } else {
            "intake.rejected"
        },
        Some(actor),
        Some(id),
        &format!("decision={decision} reason={}", reason.as_deref().unwrap_or("none")),
    );
    Ok(record)
}

// ── Tauri command wrappers ─────────────────────────────────────────────────

#[tauri::command(rename_all = "snake_case")]
pub fn intake_create(
    db_path: tauri::State<'_, std::path::PathBuf>,
    owner: String,
    use_case: String,
    data_class: String,
    traffic: String,
    model_preference: String,
    baseline_json: String,
) -> Result<UseCase, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "intake:write")?;
    create_intake(
        &conn,
        &owner,
        &use_case,
        &data_class,
        &traffic,
        &model_preference,
        &baseline_json,
        &actor,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn intake_list(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<UseCase>, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "intake:read")?;
    list_intakes(&conn)
}

#[tauri::command(rename_all = "snake_case")]
pub fn intake_triage(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    tier: String,
) -> Result<UseCase, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "intake:write")?;
    triage_intake(&conn, &id, &tier, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn intake_decide(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    decision: String,
    review_json: String,
) -> Result<UseCase, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "intake:write")?;
    decide_intake(&conn, &id, &decision, &review_json, &actor)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        conn
    }

    fn sample(conn: &Connection, class: &str) -> UseCase {
        create_intake(
            conn,
            "alice@example.com",
            "Support copilot",
            class,
            "10 req/s",
            "llama3.2:1b",
            r#"{"manual_hours_per_week":12,"current_latency_ms":900}"#,
            "alice@example.com",
        )
        .unwrap()
    }

    #[test]
    fn intake_state_machine_submitted_triage_approve() {
        let conn = db();
        let record = sample(&conn, "confidential");
        assert_eq!(record.status, STATUS_SUBMITTED);
        assert_eq!(record.tier, None);

        let triaged = triage_intake(&conn, &record.id, "tier-2", "bob@example.com").unwrap();
        assert_eq!(triaged.status, STATUS_TRIAGED);
        assert_eq!(triaged.tier.as_deref(), Some(TIER_2));
        assert!(triaged.sla_due_at.is_some());

        let approved = decide_intake(
            &conn,
            &record.id,
            "approve",
            r#"{"reason":"security review passed"}"#,
            "bob@example.com",
        )
        .unwrap();
        assert_eq!(approved.status, STATUS_APPROVED);
        assert_eq!(approved.decision_reason.as_deref(), Some("security review passed"));
        assert!(list_intakes(&conn).unwrap().iter().any(|r| r.id == record.id));
    }

    #[test]
    fn intake_reject_is_terminal_and_double_decide_fails() {
        let conn = db();
        let record = sample(&conn, "confidential");
        triage_intake(&conn, &record.id, "3", "bob").unwrap();
        let rejected = decide_intake(&conn, &record.id, "reject", r#"{"reason":"no owner"}"#, "bob").unwrap();
        assert_eq!(rejected.status, STATUS_REJECTED);
        assert!(decide_intake(&conn, &record.id, "approve", "{}", "bob").is_err());
        assert!(triage_intake(&conn, &record.id, "1", "bob").is_err());
    }

    #[test]
    fn tier1_low_data_class_auto_approves_with_sla() {
        let conn = db();
        let record = sample(&conn, "internal");
        let triaged = triage_intake(&conn, &record.id, "1", "policy-engine").unwrap();
        assert_eq!(triaged.status, STATUS_APPROVED);
        assert_eq!(triaged.tier.as_deref(), Some(TIER_1));
        let review: serde_json::Value =
            serde_json::from_str(triaged.review_json.as_deref().unwrap()).unwrap();
        assert_eq!(review["auto"], true);
        assert!(triaged.sla_due_at.unwrap().contains('T'));
    }

    #[test]
    fn business_day_math_and_sla_mapping() {
        // Monday 2026-11-23 -> +5 business days = Monday 2026-11-30.
        let monday = NaiveDate::from_ymd_opt(2026, 11, 23).unwrap();
        assert_eq!(
            add_business_days(monday, 5).format("%Y-%m-%d").to_string(),
            "2026-11-30"
        );
        assert!(sla_due_at(TIER_1, monday).unwrap().starts_with("2026-11-30"));
        assert_eq!(sla_business_days(TIER_2), Some(15));
        assert_eq!(sla_business_days(TIER_3), Some(30));
        assert_eq!(sla_business_days("bogus"), None);
        assert!(normalize_tier("Tier-3").unwrap() == TIER_3);
        assert!(normalize_tier("nope").is_err());
    }

    #[test]
    fn policy_refuses_confidential_auto_approval() {
        assert!(tier_auto_approval_allowed(TIER_1, "internal"));
        assert!(!tier_auto_approval_allowed(TIER_1, "confidential"));
        assert!(!tier_auto_approval_allowed(TIER_2, "public"));
    }

    #[test]
    fn intake_rejects_invalid_json_and_missing_fields() {
        let conn = db();
        assert!(create_intake(&conn, "", "x", "public", "low", "m", "{}", "a").is_err());
        assert!(create_intake(&conn, "a", "x", "public", "low", "m", "not json", "a").is_err());
    }
}
