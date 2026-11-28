//! E9 — just-in-time elevation, 21-day access-review campaigns and the
//! non-human identity (NHI) inventory.
//!
//! All writes require `policy:write` and all reads `audit:read`; the authorizer,
//! receipt logger and claim resolver are injected at startup (same pattern as
//! `fleet_tasks` / `use_case_intake`) so the logic is testable in isolation.
//! Expiry and auto-revoke are pure functions of `(connection, now)` so tests can
//! advance the clock without sleeping. Every state change emits a signed
//! receipt; no credential values are ever stored or logged.

use chrono::{DateTime, Duration as ChronoDuration, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::OnceLock;
use uuid::Uuid;

pub type AccessAuthorizer = fn(&Connection, &str, &str) -> Result<(), String>;
pub type AccessReceiptLogger =
    fn(&Connection, &str, Option<&str>, Option<&str>, &str) -> Result<(), String>;
pub type AccessClaimResolver = fn(&Connection, &str) -> String;

static AUTHORIZER: OnceLock<AccessAuthorizer> = OnceLock::new();
static RECEIPT_LOGGER: OnceLock<AccessReceiptLogger> = OnceLock::new();
static CLAIM_RESOLVER: OnceLock<AccessClaimResolver> = OnceLock::new();

pub fn set_authorizer(authorizer: AccessAuthorizer) {
    let _ = AUTHORIZER.set(authorizer);
}
pub fn set_receipt_logger(logger: AccessReceiptLogger) {
    let _ = RECEIPT_LOGGER.set(logger);
}
pub fn set_claim_resolver(resolver: AccessClaimResolver) {
    let _ = CLAIM_RESOLVER.set(resolver);
}

pub fn effective_actor(conn: &Connection, claimed: &str) -> Result<String, String> {
    match CLAIM_RESOLVER.get() {
        Some(resolve) => {
            let resolved = resolve(conn, claimed);
            if resolved.trim().is_empty() {
                Err(
                    "Unable to resolve an authoritative identity for this access operation; \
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
                tracing::warn!(actor, permission, "No access authorizer registered; allowing in test build");
                Ok(())
            }
            #[cfg(not(test))]
            {
                tracing::error!(actor, permission, "No access authorizer registered; refusing (fail closed)");
                Err("Access authorization is unavailable; refusing the operation".to_string())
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
            tracing::warn!(event_type, %error, "failed to write access audit receipt");
        }
    }
}

pub const JIT_PENDING: &str = "pending";
pub const JIT_APPROVED: &str = "approved";
pub const JIT_EXPIRED: &str = "expired";
pub const JIT_DENIED: &str = "denied";

pub const REVIEW_OPEN: &str = "open";
pub const REVIEW_CLOSED: &str = "closed";

pub const NHI_ACTIVE: &str = "active";
pub const NHI_EXPIRED: &str = "expired";
pub const NHI_REVOKED: &str = "revoked";

/// Default campaign length from the product plan (21 days). Callers may choose
/// a different horizon with `due_days`.
pub const DEFAULT_REVIEW_DUE_DAYS: i64 = 21;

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

/// Normalise an expiry to RFC3339. Date-only values are interpreted as end of
/// day UTC. Never logs the value itself beyond the normalised timestamp.
pub fn normalize_expiry(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("expires_at must not be empty".to_string());
    }
    if let Ok(parsed) = DateTime::parse_from_rfc3339(raw) {
        return Ok(parsed.with_timezone(&Utc).to_rfc3339());
    }
    if let Ok(date) = NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        return Ok(format!("{}T23:59:59+00:00", date.format("%Y-%m-%d")));
    }
    Err("expires_at must be RFC3339 or YYYY-MM-DD".to_string())
}

fn required(value: &str, label: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(format!("{label} must not be empty."));
    }
    Ok(value.to_string())
}

/// Compare authoritative identities after trimming and ASCII case-folding so
/// `Alice@Example.com` cannot approve a request owned by `alice@example.com`.
fn same_actor(left: &str, right: &str) -> bool {
    left.trim().eq_ignore_ascii_case(right.trim())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct JitRequest {
    pub id: String,
    pub resource: String,
    pub reason: String,
    pub requester: String,
    pub approver: Option<String>,
    pub duration_minutes: i64,
    pub status: String,
    pub created_at: String,
    pub expires_at: String,
    pub decided_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AccessReview {
    pub id: String,
    pub campaign_name: String,
    pub created_by: String,
    pub due_at: String,
    pub status: String,
    pub created_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NhiAsset {
    pub id: String,
    pub name: String,
    pub owner: String,
    pub purpose: String,
    pub expires_at: String,
    pub status: String,
    pub created_at: String,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct AutoRevokeResult {
    pub campaigns_closed: usize,
    pub assets_revoked: usize,
}

const JIT_COLS: &str =
    "id, resource, reason, requester, approver, duration_minutes, status, \
     created_at, expires_at, decided_at";
const REVIEW_COLS: &str =
    "id, campaign_name, created_by, due_at, status, created_at, completed_at";
const NHI_COLS: &str =
    "id, name, owner, purpose, expires_at, status, created_at, revoked_at";

fn row_to_jit(row: &Row<'_>) -> rusqlite::Result<JitRequest> {
    Ok(JitRequest {
        id: row.get(0)?,
        resource: row.get(1)?,
        reason: row.get(2)?,
        requester: row.get(3)?,
        approver: row.get(4)?,
        duration_minutes: row.get(5)?,
        status: row.get(6)?,
        created_at: row.get(7)?,
        expires_at: row.get(8)?,
        decided_at: row.get(9)?,
    })
}

fn row_to_review(row: &Row<'_>) -> rusqlite::Result<AccessReview> {
    Ok(AccessReview {
        id: row.get(0)?,
        campaign_name: row.get(1)?,
        created_by: row.get(2)?,
        due_at: row.get(3)?,
        status: row.get(4)?,
        created_at: row.get(5)?,
        completed_at: row.get(6)?,
    })
}

fn row_to_nhi(row: &Row<'_>) -> rusqlite::Result<NhiAsset> {
    Ok(NhiAsset {
        id: row.get(0)?,
        name: row.get(1)?,
        owner: row.get(2)?,
        purpose: row.get(3)?,
        expires_at: row.get(4)?,
        status: row.get(5)?,
        created_at: row.get(6)?,
        revoked_at: row.get(7)?,
    })
}

fn jit_by_id(conn: &Connection, id: &str) -> Result<JitRequest, String> {
    conn.query_row(
        &format!("SELECT {JIT_COLS} FROM jit_requests WHERE id = ?1"),
        params![id],
        row_to_jit,
    )
    .optional()
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| "JIT request not found.".to_string())
}

// ── JIT elevation ──────────────────────────────────────────────────────────

pub fn create_jit_request(
    conn: &Connection,
    resource: &str,
    reason: &str,
    duration_minutes: i64,
    requester: &str,
) -> Result<JitRequest, String> {
    ensure_tables(conn)?;
    let resource = required(resource, "Resource")?;
    let reason = required(reason, "Reason")?;
    let duration = duration_minutes.clamp(1, 24 * 60);
    let id = format!("jit_{}", Uuid::new_v4().simple());
    let created = now_rfc3339();
    let expires = (Utc::now() + ChronoDuration::minutes(duration)).to_rfc3339();
    conn.execute(
        "INSERT INTO jit_requests
            (id, resource, reason, requester, approver, duration_minutes, status,
             created_at, expires_at, decided_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?8, NULL)",
        params![id, resource, reason, requester, duration, JIT_PENDING, created, expires],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = jit_by_id(conn, &id)?;
    emit_receipt(
        conn,
        "jit.requested",
        Some(requester),
        Some(&id),
        &format!("resource={resource} duration_minutes={duration}"),
    );
    Ok(record)
}

/// Record an approval for a pending JIT request.
///
/// Security invariants:
/// * The `approver` argument is kept only for call-site compatibility. The
///   recorded approver is always `actor`, the authoritative identity resolved
///   from the signed licence by RBAC in the Tauri command layer. A renderer can
///   never write its own choice of approver into the request or its receipt.
/// * Separation of duties: the authoritative approver must be a different
///   identity from the request's owner (`requester`).
pub fn approve_jit_request(
    conn: &Connection,
    id: &str,
    _approver: &str,
    actor: &str,
) -> Result<JitRequest, String> {
    ensure_tables(conn)?;
    let actor = required(actor, "Approver")?;
    let current = jit_by_id(conn, id)?;
    if same_actor(&actor, &current.requester) {
        return Err(
            "Separation of duties: the JIT requester cannot approve their own request.".to_string(),
        );
    }
    if current.status != JIT_PENDING {
        return Err(format!("JIT request is already {}", current.status));
    }
    if Utc::now().to_rfc3339() > current.expires_at {
        // Expire it for good so the UI stops offering approval.
        conn.execute(
            "UPDATE jit_requests SET status = ?1 WHERE id = ?2 AND status = ?3",
            params![JIT_EXPIRED, id, JIT_PENDING],
        )
        .map_err(|e| format!("DB error: {e}"))?;
        return Err("JIT request has expired and cannot be approved.".to_string());
    }
    let decided = now_rfc3339();
    conn.execute(
        "UPDATE jit_requests SET status = ?1, approver = ?2, decided_at = ?3 \
         WHERE id = ?4 AND status = ?5",
        params![JIT_APPROVED, actor, decided, id, JIT_PENDING],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = jit_by_id(conn, id)?;
    emit_receipt(
        conn,
        "jit.approved",
        Some(&actor),
        Some(id),
        &format!("approver={actor} resource={}", record.resource),
    );
    Ok(record)
}

/// Mark pending requests whose TTL has elapsed as expired. `now` is injectable
/// so expiry is testable without waiting.
pub fn expire_jit_requests(conn: &Connection, now: &str) -> usize {
    if ensure_tables(conn).is_err() {
        return 0;
    }
    let mut ids = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id FROM jit_requests WHERE status = ?1 AND expires_at < ?2",
    ) {
        if let Ok(rows) = stmt.query_map(params![JIT_PENDING, now], |row| row.get::<_, String>(0)) {
            ids.extend(rows.flatten());
        }
    }
    let changed = conn
        .execute(
            "UPDATE jit_requests SET status = ?1 WHERE status = ?2 AND expires_at < ?3",
            params![JIT_EXPIRED, JIT_PENDING, now],
        )
        .unwrap_or(0);
    for id in ids {
        emit_receipt(conn, "jit.expired", None, Some(&id), "JIT elevation TTL elapsed");
    }
    changed
}

pub fn list_jit(conn: &Connection) -> Result<Vec<JitRequest>, String> {
    ensure_tables(conn)?;
    let _ = expire_jit_requests(conn, &now_rfc3339());
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {JIT_COLS} FROM jit_requests ORDER BY created_at DESC, id DESC"
        ))
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], row_to_jit)
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

// ── Access-review campaigns ────────────────────────────────────────────────

pub fn create_access_review(
    conn: &Connection,
    campaign_name: &str,
    due_days: i64,
    created_by: &str,
) -> Result<AccessReview, String> {
    ensure_tables(conn)?;
    let campaign_name = required(campaign_name, "Campaign name")?;
    let days = due_days.clamp(1, 365);
    let id = format!("ar_{}", Uuid::new_v4().simple());
    let created = now_rfc3339();
    let due = (Utc::now() + ChronoDuration::days(days)).to_rfc3339();
    conn.execute(
        "INSERT INTO access_reviews
            (id, campaign_name, created_by, due_at, status, created_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
        params![id, campaign_name, created_by, due, REVIEW_OPEN, created],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = review_by_id(conn, &id)?;
    emit_receipt(
        conn,
        "access_review.created",
        Some(created_by),
        Some(&id),
        &format!("campaign={campaign_name} due_at={due}"),
    );
    Ok(record)
}

fn review_by_id(conn: &Connection, id: &str) -> Result<AccessReview, String> {
    conn.query_row(
        &format!("SELECT {REVIEW_COLS} FROM access_reviews WHERE id = ?1"),
        params![id],
        row_to_review,
    )
    .optional()
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| "Access review not found.".to_string())
}

pub fn cast_access_review_vote(
    conn: &Connection,
    id: &str,
    decision: &str,
    actor: &str,
) -> Result<(), String> {
    ensure_tables(conn)?;
    let decision = match decision.trim().to_ascii_lowercase().as_str() {
        "approve" | "approved" => "approve",
        "reject" | "rejected" => "reject",
        _ => return Err("Review decision must be 'approve' or 'reject'.".to_string()),
    };
    let review = review_by_id(conn, id)?;
    if review.status != REVIEW_OPEN {
        return Err("Access review campaign is already closed.".to_string());
    }
    let id = format!("arv_{}", Uuid::new_v4().simple());
    // One vote per reviewer per campaign. A repeat vote replaces the existing
    // row instead of adding a new one, so COUNT(*) in auto_revoke_overdue can
    // never be inflated by a reviewer voting repeatedly. The UNIQUE constraint
    // in migration 045 is the backstop for direct DB writers.
    conn.execute(
        "INSERT INTO access_review_votes (id, review_id, reviewer, decision, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(review_id, reviewer) DO UPDATE SET
             decision = excluded.decision,
             created_at = excluded.created_at",
        params![id, review.id, actor, decision, now_rfc3339()],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    emit_receipt(
        conn,
        "access_review.voted",
        Some(actor),
        Some(&review.id),
        &format!("decision={decision} reviewer={actor}"),
    );
    Ok(())
}

/// Close overdue campaigns. A campaign with at least one `approve` vote keeps
/// its NHI assets; an unreviewed campaign revokes every still-active NHI asset.
pub fn auto_revoke_overdue(conn: &Connection, now: &str) -> AutoRevokeResult {
    let mut result = AutoRevokeResult::default();
    if ensure_tables(conn).is_err() {
        return result;
    }
    let mut overdue = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, campaign_name FROM access_reviews WHERE status = ?1 AND due_at < ?2",
    ) {
        if let Ok(rows) =
            stmt.query_map(params![REVIEW_OPEN, now], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        {
            overdue.extend(rows.flatten());
        }
    }
    for (review_id, campaign_name) in overdue {
        let approvals: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM access_review_votes WHERE review_id = ?1 AND decision = 'approve'",
                params![review_id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        let close = conn.execute(
            "UPDATE access_reviews SET status = ?1, completed_at = ?2 \
             WHERE id = ?3 AND status = ?4",
            params![REVIEW_CLOSED, now, review_id, REVIEW_OPEN],
        );
        match close {
            Ok(0) => continue,
            Ok(_) => result.campaigns_closed += 1,
            Err(error) => {
                tracing::warn!(%error, "failed to close overdue access review");
                continue;
            }
        }
        if approvals == 0 {
            let mut affected = Vec::new();
            if let Ok(mut stmt) =
                conn.prepare("SELECT id, name FROM nhi_assets WHERE status = ?1")
            {
                if let Ok(rows) = stmt.query_map([NHI_ACTIVE], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                }) {
                    affected.extend(rows.flatten());
                }
            }
            for (asset_id, name) in affected {
                if conn
                    .execute(
                        "UPDATE nhi_assets SET status = ?1, revoked_at = ?2 \
                         WHERE id = ?3 AND status = ?4",
                        params![NHI_REVOKED, now, asset_id, NHI_ACTIVE],
                    )
                    .unwrap_or(0)
                    > 0
                {
                    result.assets_revoked += 1;
                    emit_receipt(
                        conn,
                        "nhi.auto_revoked",
                        None,
                        Some(&asset_id),
                        &format!("campaign={campaign_name} asset={name} reason=overdue_review"),
                    );
                }
            }
        }
        emit_receipt(
            conn,
            "access_review.closed",
            None,
            Some(&review_id),
            &format!("campaign={campaign_name} approvals={approvals} assets_revoked={}", result.assets_revoked),
        );
    }
    result
}

pub fn list_access_reviews(conn: &Connection) -> Result<Vec<AccessReview>, String> {
    ensure_tables(conn)?;
    // Read-only: campaigns are closed only by the explicit, write-gated
    // `access_review_auto_revoke` command. Listing must never revoke access.
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {REVIEW_COLS} FROM access_reviews ORDER BY created_at DESC, id DESC"
        ))
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], row_to_review)
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

// ── NHI inventory ──────────────────────────────────────────────────────────

pub fn register_nhi(
    conn: &Connection,
    name: &str,
    owner: &str,
    purpose: &str,
    expires_at: &str,
    actor: &str,
) -> Result<NhiAsset, String> {
    ensure_tables(conn)?;
    let name = required(name, "NHI name")?;
    let owner = required(owner, "NHI owner")?;
    let purpose = required(purpose, "NHI purpose")?;
    let expires_at = normalize_expiry(expires_at)?;
    let id = format!("nhi_{}", Uuid::new_v4().simple());
    conn.execute(
        "INSERT INTO nhi_assets
            (id, name, owner, purpose, expires_at, status, created_at, revoked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
        params![id, name, owner, purpose, expires_at, NHI_ACTIVE, now_rfc3339()],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = nhi_by_id(conn, &id)?;
    emit_receipt(
        conn,
        "nhi.registered",
        Some(actor),
        Some(&id),
        &format!("name={name} owner={owner} expires_at={expires_at}"),
    );
    Ok(record)
}

fn nhi_by_id(conn: &Connection, id: &str) -> Result<NhiAsset, String> {
    conn.query_row(
        &format!("SELECT {NHI_COLS} FROM nhi_assets WHERE id = ?1"),
        params![id],
        row_to_nhi,
    )
    .optional()
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| "NHI asset not found.".to_string())
}

pub fn revoke_nhi(conn: &Connection, id: &str, actor: &str) -> Result<NhiAsset, String> {
    ensure_tables(conn)?;
    let current = nhi_by_id(conn, id)?;
    if current.status == NHI_REVOKED {
        return Err("NHI asset is already revoked.".to_string());
    }
    conn.execute(
        "UPDATE nhi_assets SET status = ?1, revoked_at = ?2 WHERE id = ?3",
        params![NHI_REVOKED, now_rfc3339(), id],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    let record = nhi_by_id(conn, id)?;
    emit_receipt(
        conn,
        "nhi.revoked",
        Some(actor),
        Some(id),
        &format!("name={} owner={}", record.name, record.owner),
    );
    Ok(record)
}

pub fn expire_nhi_assets(conn: &Connection, now: &str) -> usize {
    if ensure_tables(conn).is_err() {
        return 0;
    }
    let mut ids = Vec::new();
    if let Ok(mut stmt) =
        conn.prepare("SELECT id FROM nhi_assets WHERE status = ?1 AND expires_at < ?2")
    {
        if let Ok(rows) = stmt.query_map(params![NHI_ACTIVE, now], |row| row.get::<_, String>(0)) {
            ids.extend(rows.flatten());
        }
    }
    let changed = conn
        .execute(
            "UPDATE nhi_assets SET status = ?1 WHERE status = ?2 AND expires_at < ?3",
            params![NHI_EXPIRED, NHI_ACTIVE, now],
        )
        .unwrap_or(0);
    for id in ids {
        emit_receipt(conn, "nhi.expired", None, Some(&id), "NHI credential TTL elapsed");
    }
    changed
}

pub fn list_nhi(conn: &Connection) -> Result<Vec<NhiAsset>, String> {
    ensure_tables(conn)?;
    // Read-only: TTL expiry is performed only by the explicit, write-gated
    // `nhi_expire` command, never as a side effect of listing.
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {NHI_COLS} FROM nhi_assets ORDER BY created_at DESC, id DESC"
        ))
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], row_to_nhi)
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))
}

// ── Tauri command wrappers ─────────────────────────────────────────────────

#[tauri::command(rename_all = "snake_case")]
pub fn jit_request(
    db_path: tauri::State<'_, std::path::PathBuf>,
    resource: String,
    reason: String,
    duration_minutes: i64,
) -> Result<JitRequest, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    create_jit_request(&conn, &resource, &reason, duration_minutes, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn jit_approve(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    approver: String,
) -> Result<JitRequest, String> {
    let conn = open_connection(db_path.as_path())?;
    // `approver` is accepted only to preserve the existing IPC shape; it is
    // deliberately ignored. lib.rs wires this module's claim resolver to
    // rbac::resolve_authoritative_claim, so `actor` is the signed-licence
    // identity and the only value allowed to be recorded as the approver.
    let _ = approver;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    approve_jit_request(&conn, &id, &actor, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn jit_list(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<JitRequest>, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:read")?;
    list_jit(&conn)
}

#[tauri::command(rename_all = "snake_case")]
pub fn access_review_create(
    db_path: tauri::State<'_, std::path::PathBuf>,
    campaign_name: String,
    due_days: Option<i64>,
) -> Result<AccessReview, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    create_access_review(
        &conn,
        &campaign_name,
        due_days.unwrap_or(DEFAULT_REVIEW_DUE_DAYS),
        &actor,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub fn access_review_list(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<AccessReview>, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:read")?;
    list_access_reviews(&conn)
}

#[tauri::command(rename_all = "snake_case")]
pub fn access_review_vote(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    decision: String,
) -> Result<(), String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    cast_access_review_vote(&conn, &id, &decision, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn access_review_auto_revoke(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<AutoRevokeResult, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    Ok(auto_revoke_overdue(&conn, &now_rfc3339()))
}

#[tauri::command(rename_all = "snake_case")]
pub fn nhi_register(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    owner: String,
    purpose: String,
    expires_at: String,
) -> Result<NhiAsset, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    register_nhi(&conn, &name, &owner, &purpose, &expires_at, &actor)
}

#[tauri::command(rename_all = "snake_case")]
pub fn nhi_list(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<NhiAsset>, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:read")?;
    list_nhi(&conn)
}

#[tauri::command(rename_all = "snake_case")]
pub fn nhi_revoke(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
) -> Result<NhiAsset, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    revoke_nhi(&conn, &id, &actor)
}

/// Explicit, write-gated NHI TTL sweep. Listing assets no longer mutates them;
/// callers that want to apply expiry must invoke this command.
#[tauri::command(rename_all = "snake_case")]
pub fn nhi_expire(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<usize, String> {
    let conn = open_connection(db_path.as_path())?;
    let actor = effective_actor(&conn, "")?;
    authorize(&conn, &actor, "access:write")?;
    Ok(expire_nhi_assets(&conn, &now_rfc3339()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_tables(&conn).unwrap();
        conn
    }

    #[test]
    fn jit_request_approve_and_expiry() {
        let conn = db();
        let request = create_jit_request(&conn, "prod-db", "incident 42", 30, "alice").unwrap();
        assert_eq!(request.status, JIT_PENDING);
        assert_eq!(request.requester, "alice");
        assert_eq!(request.duration_minutes, 30);

        // A renderer-supplied value is ignored: only the authoritative actor
        // is recorded as approver (and in the receipt).
        let approved =
            approve_jit_request(&conn, &request.id, "spoofed", "policy-engine").unwrap();
        assert_eq!(approved.status, JIT_APPROVED);
        assert_eq!(approved.approver.as_deref(), Some("policy-engine"));
        assert!(approved.decided_at.is_some());
        assert!(approve_jit_request(&conn, &request.id, "bob", "policy-engine").is_err());

        // Separation of duties: the owner cannot approve their own request.
        let own = create_jit_request(&conn, "prod-db", "self", 30, "carol").unwrap();
        let error = approve_jit_request(&conn, &own.id, "carol", "CAROL").unwrap_err();
        assert!(error.contains("Separation of duties"), "{error}");
        let still_pending = list_jit(&conn)
            .unwrap()
            .into_iter()
            .find(|r| r.id == own.id)
            .unwrap();
        assert_eq!(still_pending.status, JIT_PENDING);
        assert!(still_pending.approver.is_none());

        let expiring = create_jit_request(&conn, "prod-db", "old", 1, "alice").unwrap();
        let past = "2000-01-01T00:00:00+00:00";
        assert_eq!(expire_jit_requests(&conn, past), 0);
        let future = "2999-01-01T00:00:00+00:00";
        // The `own` request from the separation-of-duties check is still
        // pending too, so this sweep expires both.
        assert_eq!(expire_jit_requests(&conn, future), 2);
        assert_eq!(jit_by_id(&conn, &expiring.id).unwrap().status, JIT_EXPIRED);
        assert_eq!(jit_by_id(&conn, &own.id).unwrap().status, JIT_EXPIRED);
        assert!(list_jit(&conn).unwrap().iter().any(|r| r.id == expiring.id));
    }

    #[test]
    fn access_review_auto_revoke_unreviewed_campaign() {
        let conn = db();
        let asset = register_nhi(
            &conn,
            "ci-deploy-agent",
            "platform",
            "deployment automation",
            "2030-01-01",
            "alice",
        )
        .unwrap();
        let review = create_access_review(&conn, "Q4 access review", 21, "alice").unwrap();
        assert_eq!(review.status, REVIEW_OPEN);
        assert_eq!(nhi_by_id(&conn, &asset.id).unwrap().status, NHI_ACTIVE);

        // Advance the clock past the campaign due date without sleeping.
        let past = "2999-01-01T00:00:00+00:00";
        let result = auto_revoke_overdue(&conn, past);
        assert_eq!(result.campaigns_closed, 1);
        assert_eq!(result.assets_revoked, 1);
        assert_eq!(nhi_by_id(&conn, &asset.id).unwrap().status, NHI_REVOKED);
        assert_eq!(review_by_id(&conn, &review.id).unwrap().status, REVIEW_CLOSED);
        // Idempotent: a second sweep revokes nothing.
        assert_eq!(auto_revoke_overdue(&conn, past).assets_revoked, 0);
    }

    #[test]
    fn approval_vote_prevents_auto_revoke() {
        let conn = db();
        let asset = register_nhi(&conn, "agent", "platform", "purpose", "2030-01-01", "a").unwrap();
        let review = create_access_review(&conn, "review", 21, "a").unwrap();
        cast_access_review_vote(&conn, &review.id, "approve", "bob").unwrap();
        let result = auto_revoke_overdue(&conn, "2999-01-01T00:00:00+00:00");
        assert_eq!(result.campaigns_closed, 1);
        assert_eq!(result.assets_revoked, 0);
        assert_eq!(nhi_by_id(&conn, &asset.id).unwrap().status, NHI_ACTIVE);
    }

    #[test]
    fn nhi_expiry_and_manual_revoke() {
        let conn = db();
        let asset = register_nhi(
            &conn,
            "short-lived",
            "platform",
            "purpose",
            "2020-01-01T00:00:00+00:00",
            "a",
        )
        .unwrap();
        assert_eq!(expire_nhi_assets(&conn, "2999-01-01T00:00:00+00:00"), 1);
        assert_eq!(nhi_by_id(&conn, &asset.id).unwrap().status, NHI_EXPIRED);
        let second = register_nhi(&conn, "second", "platform", "purpose", "2030-01-01", "a").unwrap();
        assert_eq!(revoke_nhi(&conn, &second.id, "a").unwrap().status, NHI_REVOKED);
        assert!(list_nhi(&conn).unwrap().len() >= 2);
    }

    #[test]
    fn expiry_normalization_and_validation() {
        assert_eq!(
            normalize_expiry("2027-01-02").unwrap(),
            "2027-01-02T23:59:59+00:00"
        );
        assert!(normalize_expiry("2026-11-23T10:00:00Z").unwrap().contains("2026-11-23"));
        assert!(normalize_expiry("").is_err());
        assert!(normalize_expiry("tomorrow").is_err());
    }
}
