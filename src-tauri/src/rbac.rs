//! CONNECT + GOVERN: database-backed RBAC, identity hardening and gateway
//! client-key management commands.
//!
//! No `app.manage` state is required: every check opens the app database and
//! reads `team_members`, `licenses_v2`, `sso_sessions` and the new
//! `team_identity` table. A local `user_profile` email is treated as an
//! *untrusted claim* and is never sufficient on its own to grant power.

use crate::audit_logger::AuditSeverity;
use crate::error::AppError;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use uuid::Uuid;

use crate::team_host::gateway;

/// Schema for the recorded owner identity / SSO enforcement switch. Also in
/// migrations/041_gateway_rbac.sql.
pub const RBAC_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS team_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner_email TEXT NOT NULL DEFAULT '',
    enforce_sso INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO team_identity (id, owner_email, enforce_sso, updated_at)
VALUES (1, '', 0, 0);
";

pub fn ensure_rbac_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(RBAC_SCHEMA_SQL).map_err(|e| format!("RBAC schema error: {e}"))
}

/// Defensively add the promotion-receipt binding columns to `gateway_client_keys`.
///
/// SQLite has no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, so the live schema
/// is inspected first. This runs on every startup (and on every governance DB
/// open) so databases created by older builds converge without a destructive
/// migration. Mirrored by `migrations/046_promotion_atomic.sql`.
pub fn ensure_gateway_receipt_binding_schema(conn: &Connection) -> Result<(), String> {
    gateway::ensure_gateway_schema(conn)?;

    let mut stmt = conn
        .prepare("PRAGMA table_info(gateway_client_keys)")
        .map_err(|e| format!("DB error: {e}"))?;
    let present: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("DB error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))?;
    drop(stmt);

    for (name, definition) in [
        ("intake_id", "TEXT"),
        ("approval_json", "TEXT"),
        ("namespace", "TEXT"),
        ("retention_days", "INTEGER"),
    ] {
        if !present.iter().any(|column| column == name) {
            conn.execute(
                &format!("ALTER TABLE gateway_client_keys ADD COLUMN {name} {definition}"),
                [],
            )
            .map_err(|e| format!("DB error: {e}"))?;
        }
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_gateway_client_keys_intake \
             ON gateway_client_keys(intake_id);",
    )
    .map_err(|e| format!("DB error: {e}"))
}

/// Approval state of a use-case intake. Kept local so this module stays
/// self-contained when compiled outside the migration path.
const APPROVED_STATUS: &str = "approved";

/// Deployment environment selector. Only `production`/`prod` turns on the
/// mandatory key↔intake binding; everything else (including unset) keeps the
/// historical sandbox behaviour where unbound developer keys are allowed.
pub const ENVIRONMENT_ENV: &str = "OPENLLM_ENVIRONMENT";

pub fn is_production_environment() -> bool {
    std::env::var(ENVIRONMENT_ENV)
        .ok()
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "production" | "prod"
            )
        })
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Roles & permissions
// ---------------------------------------------------------------------------

/// Extended role set. `Owner` is new; the three legacy roles convert to/from
/// `commands::TeamRole` so existing call sites keep working.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeamRole {
    Owner,
    Admin,
    Member,
    Viewer,
}

impl Default for TeamRole {
    fn default() -> Self {
        TeamRole::Member
    }
}

impl TeamRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            TeamRole::Owner => "owner",
            TeamRole::Admin => "admin",
            TeamRole::Member => "member",
            TeamRole::Viewer => "viewer",
        }
    }
}

impl std::fmt::Display for TeamRole {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TeamRole {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "owner" => Ok(TeamRole::Owner),
            "admin" => Ok(TeamRole::Admin),
            "member" => Ok(TeamRole::Member),
            "viewer" => Ok(TeamRole::Viewer),
            other => Err(format!("Unknown role: {other}")),
        }
    }
}

impl From<crate::commands::TeamRole> for TeamRole {
    fn from(role: crate::commands::TeamRole) -> Self {
        match role {
            crate::commands::TeamRole::Admin => TeamRole::Admin,
            crate::commands::TeamRole::Member => TeamRole::Member,
            crate::commands::TeamRole::Viewer => TeamRole::Viewer,
        }
    }
}

impl TryFrom<TeamRole> for crate::commands::TeamRole {
    type Error = String;
    fn try_from(role: TeamRole) -> Result<Self, Self::Error> {
        match role {
            TeamRole::Admin => Ok(crate::commands::TeamRole::Admin),
            TeamRole::Member => Ok(crate::commands::TeamRole::Member),
            TeamRole::Viewer => Ok(crate::commands::TeamRole::Viewer),
            TeamRole::Owner => Err(
                "Owner is a governance role recorded in team_identity, not a seat role".to_string(),
            ),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    AuditRead,
    ComplianceExport,
    SeatManage,
    PolicyWrite,
    GatewayKeyManage,
    ToolApprove,
    FleetTaskCreate,
    FleetTaskRead,
}

impl Permission {
    pub fn all() -> [Permission; 8] {
        [
            Permission::AuditRead,
            Permission::ComplianceExport,
            Permission::SeatManage,
            Permission::PolicyWrite,
            Permission::GatewayKeyManage,
            Permission::ToolApprove,
            Permission::FleetTaskCreate,
            Permission::FleetTaskRead,
        ]
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Permission::AuditRead => "audit:read",
            Permission::ComplianceExport => "compliance:export",
            Permission::SeatManage => "seat:manage",
            Permission::PolicyWrite => "policy:write",
            Permission::GatewayKeyManage => "gateway:key_manage",
            Permission::ToolApprove => "tool:approve",
            Permission::FleetTaskCreate => "fleet:task_create",
            Permission::FleetTaskRead => "fleet:task_read",
        }
    }
}

impl FromStr for Permission {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Permission::all()
            .into_iter()
            .find(|p| p.as_str() == s)
            .ok_or_else(|| format!("Unknown permission: {s}"))
    }
}

impl std::fmt::Display for Permission {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The role → action matrix. Owner/Admin are full-power; Member can read audits
/// and create fleet tasks; Viewer is read-only (and notably cannot manage seats).
pub fn permission_matrix(role: TeamRole) -> Vec<Permission> {
    match role {
        TeamRole::Owner | TeamRole::Admin => Permission::all().to_vec(),
        TeamRole::Member => vec![
            Permission::AuditRead,
            Permission::FleetTaskCreate,
            Permission::FleetTaskRead,
        ],
        TeamRole::Viewer => vec![Permission::AuditRead, Permission::FleetTaskRead],
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorSource {
    TeamMember,
    OwnerIdentity,
    SsoSession,
}

#[derive(Debug, Clone, Serialize)]
pub struct Actor {
    pub email: String,
    pub role: TeamRole,
    pub source: ActorSource,
}

// ---------------------------------------------------------------------------
// Identity resolution
// ---------------------------------------------------------------------------

fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

pub fn get_owner_email(conn: &Connection) -> Option<String> {
    conn.query_row(
        "SELECT owner_email FROM team_identity WHERE id = 1",
        [],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .filter(|s| !s.trim().is_empty())
    .map(|s| normalize_email(&s))
}

pub fn get_enforce_sso(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT enforce_sso FROM team_identity WHERE id = 1",
        [],
        |r| r.get::<_, i64>(0),
    )
    .unwrap_or(0)
        != 0
}

/// Return the email bound to the **signed licence** stored by
/// `LicenseManager::activate`.
///
/// This is the only identity an administrator can actually prove: the email is
/// carried inside the Ed25519-signed licence key (or in the `email` column that
/// activation populated from the verified claims). A renderer-supplied
/// `claimed_email` can never influence this value, so an XSS payload or a
/// compromised webview cannot promote itself by simply claiming the owner's
/// address. Returns `None` on unsigned/absent licences.
pub fn signed_license_email(conn: &Connection) -> Option<String> {
    let (stored_email, metadata): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT email, metadata FROM licenses_v2
             WHERE expires_at IS NULL OR expires_at > ?1
             ORDER BY activated_at DESC LIMIT 1",
            params![chrono::Utc::now().timestamp()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    let metadata = metadata?;

    // Activation persists the verified signed key under metadata.token. Only
    // treat the row as a governance-grade identity if that token is present
    // and has the signed-key shape (`PRO-…`/`TEAM-…`/`ENT-…<payload>.<sig>`).
    let token = serde_json::from_str::<serde_json::Value>(&metadata)
        .ok()
        .and_then(|v| v.get("token").and_then(|t| t.as_str()).map(str::to_string))?;
    let upper = token.to_ascii_uppercase();
    let signed_shape = (upper.starts_with("PRO-")
        || upper.starts_with("TEAM-")
        || upper.starts_with("ENT-"))
        && token.split('.').count() >= 2;
    if !signed_shape {
        return None;
    }

    // Prefer the email from the re-verified signed claims. The verifying key is
    // the same one activation used (compile-time key, or debug runtime
    // override) and verification is read-only, so a dummy path is sufficient.
    let verified = crate::license_manager::LicenseManager::new(PathBuf::new())
        .verify_token(&token)
        .ok()
        .and_then(|claims| claims.email);
    // Fall back to the trusted column written from those same claims at
    // activation (e.g. an expired-but-still-signed key).
    let email = verified.or(stored_email)?;
    Some(normalize_email(&email))
}

fn has_valid_sso_session(conn: &Connection, email: &str) -> bool {
    let now = chrono::Utc::now().timestamp();
    // sso.rs treats a cached session as valid for 14 days past token expiry.
    conn.query_row(
        "SELECT 1 FROM sso_sessions
         WHERE lower(email) = ?1 AND expires_at + 1209600 > ?2 LIMIT 1",
        params![email, now],
        |_| Ok(()),
    )
    .is_ok()
}

fn active_member_rank(conn: &Connection, email: &str) -> Option<usize> {
    let mut stmt = conn
        .prepare("SELECT lower(email) FROM team_members WHERE status = 'active' ORDER BY joined_at ASC, id ASC")
        .ok()?;
    let emails = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .ok()?
        .filter_map(|r| r.ok())
        .collect::<Vec<_>>();
    emails.iter().position(|e| e == email)
}

/// Enforce a signed-licence seat limit when a valid signed licence is present.
/// Unsigned/legacy/freemium installs are intentionally not blocked here.
fn ensure_license_seat(conn: &Connection, email: &str) -> Result<(), AppError> {
    let now = chrono::Utc::now().timestamp();
    let license: Option<(i64, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT seat_limit, email, metadata FROM licenses_v2
             WHERE expires_at IS NULL OR expires_at > ?1
             ORDER BY activated_at DESC LIMIT 1",
            params![now],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .ok();

    let Some((seat_limit, license_email, metadata)) = license else {
        return Ok(());
    };

    // Signed tokens issued by license_manager start with "PRO-". If metadata
    // is absent/unsigned there is no cryptographic seat to enforce.
    let signed = metadata
        .as_deref()
        .map(|m| m.contains("PRO-"))
        .unwrap_or(false);
    if !signed {
        return Ok(());
    }

    if let Some(ref le) = license_email {
        if normalize_email(le) == email {
            return Ok(());
        }
    }

    if seat_limit <= 0 {
        return Err(AppError::InvalidLicense(
            "Signed licence has no seats".to_string(),
        ));
    }
    let rank = active_member_rank(conn, email).ok_or_else(|| {
        AppError::InvalidLicense("Email has no active team seat".to_string())
    })?;
    if rank as i64 >= seat_limit {
        return Err(AppError::InvalidLicense(format!(
            "Signed licence seat limit ({seat_limit}) exceeded"
        )));
    }
    Ok(())
}

/// Resolve the actor behind a *claimed* email. The claim is validated against
/// an active `team_members` row and a signed-licence seat where available; a
/// recorded `owner_email` is the out-of-band fallback. When SSO enforcement is
/// on, a valid SSO session for the same email is mandatory.
pub fn resolve_actor(conn: &Connection, claimed_email: &str) -> Result<Actor, AppError> {
    let email = normalize_email(claimed_email);
    if email.is_empty() {
        return Err(AppError::InvalidLicense(
            "No actor email was provided".to_string(),
        ));
    }

    let owner_email = get_owner_email(conn);
    let enforce_sso = get_enforce_sso(conn);

    if enforce_sso && !has_valid_sso_session(conn, &email) {
        return Err(AppError::InvalidLicense(format!(
            "SSO enforcement is active and no valid SSO session exists for '{email}'"
        )));
    }

    let member_role: Option<String> = conn
        .query_row(
            "SELECT role FROM team_members WHERE lower(email) = ?1 AND status = 'active'",
            params![email],
            |r| r.get::<_, String>(0),
        )
        .ok();

    if let Some(role_str) = member_role {
        ensure_license_seat(conn, &email)?;
        let mut role = TeamRole::from_str(&role_str).unwrap_or(TeamRole::Member);
        if owner_email.as_deref() == Some(email.as_str()) {
            role = TeamRole::Owner;
        }
        let source = if has_valid_sso_session(conn, &email) {
            ActorSource::SsoSession
        } else {
            ActorSource::TeamMember
        };
        return Ok(Actor {
            email,
            role,
            source,
        });
    }

    // Fallback: the out-of-band recorded owner. Still require independent
    // evidence (signed licence email, SSO session, or a fresh install with no
    // active members) so editing a local profile cannot mint an owner.
    if owner_email.as_deref() == Some(email.as_str()) {
        let has_license_email: bool = conn
            .query_row(
                "SELECT 1 FROM licenses_v2 WHERE lower(email) = ?1 LIMIT 1",
                params![email],
                |_| Ok(()),
            )
            .is_ok();
        let no_active_members: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM team_members WHERE status = 'active'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(1)
            == 0;

        if has_license_email || has_valid_sso_session(conn, &email) || no_active_members {
            return Ok(Actor {
                email,
                role: TeamRole::Owner,
                source: ActorSource::OwnerIdentity,
            });
        }
        return Err(AppError::InvalidLicense(
            "Recorded owner requires a signed licence seat or SSO session".to_string(),
        ));
    }

    Err(AppError::InvalidLicense(format!(
        "No active team membership for '{email}'"
    )))
}

/// Authorize an action for a claimed email. Used by every governance command.
pub fn require_permission(
    conn: &Connection,
    claimed_email: &str,
    action: Permission,
) -> Result<(), AppError> {
    let actor = resolve_actor(conn, claimed_email)?;
    if permission_matrix(actor.role).contains(&action) {
        Ok(())
    } else {
        Err(AppError::RuntimeError(format!(
            "Permission denied: {} requires {}",
            action.as_str(),
            actor.role
        )))
    }
}

/// Whether team governance has been configured at all. Fresh, standalone
/// installs keep their historical "local operator may do anything" UX; the
/// moment an owner, an active member, or SSO enforcement exists, permissions
/// are enforced strictly.
pub fn governance_configured(conn: &Connection) -> bool {
    if get_owner_email(conn).is_some() || get_enforce_sso(conn) {
        return true;
    }
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM team_members WHERE status = 'active')",
        [],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

/// A deployment is "governed" when an owner, an activated signed licence, or
/// SSO enforcement is configured (active seats imply an owner, but are checked
/// by [`governance_configured`] too). Startup uses this to decide whether a
/// fresh install receives the strict egress default.
pub fn governed_install(conn: &Connection) -> bool {
    governance_configured(conn) || signed_license_email(conn).is_some()
}

/// Single gate for governed commands when SSO enforcement is configured.
///
/// Returns `Ok(())` when SSO is not enforced (so local-only, ungoverned use is
/// never interrupted), or when a valid session exists for the authoritative
/// identity. Otherwise it fails closed with a message that explains exactly
/// why governed commands are refused. This is called at startup for a clear
/// warning and again on every RBAC check so a later SSO login unlocks the app
/// without a restart.
pub fn ensure_sso_enforced_session(conn: &Connection) -> Result<(), AppError> {
    if !get_enforce_sso(conn) {
        return Ok(());
    }
    let claim = normalize_email(&resolve_authoritative_claim(conn));
    if !claim.is_empty() && has_valid_sso_session(conn, &claim) {
        return Ok(());
    }
    let identity = if claim.is_empty() {
        "the signed-licence owner".to_string()
    } else {
        claim
    };
    Err(AppError::InvalidLicense(format!(
        "SSO enforcement is active but no valid SSO session exists for {identity}; \
         governed commands are refused until SSO login completes"
    )))
}

/// Startup diagnostic form of [`ensure_sso_enforced_session`]. Returns the
/// human-readable warning when enforcement is configured but no session is
/// cached; `None` on ungoverned installs or when a session is present.
pub fn sso_startup_warning(conn: &Connection) -> Option<String> {
    ensure_sso_enforced_session(conn).err().map(|error| error.to_string())
}

/// Permission check with a soft-fail for ungoverned installs.
///
/// Security events are still auditable: the allow is logged at WARN level so a
/// deployment that expected governance can spot a misconfiguration. Once any
/// governance exists this is exactly `require_permission` (fail closed).
pub fn require_actor_permission(
    conn: &Connection,
    claimed_email: &str,
    action: Permission,
) -> Result<(), AppError> {
    // Refuse governed commands up front when SSO enforcement is configured but
    // no valid session exists. Ungoverned installs (enforce_sso = 0) are a
    // no-op here and keep the local-operator UX.
    ensure_sso_enforced_session(conn)?;
    if !governance_configured(conn) {
        tracing::warn!(
            action = action.as_str(),
            claimed_email = %claimed_email,
            "No team governance configured; allowing action for the local operator"
        );
        return Ok(());
    }
    require_permission(conn, claimed_email, action)
}

/// Form for commands that have no explicit actor argument: the local profile
/// email is an *untrusted claim* that `resolve_actor` validates against the
/// active membership roster / recorded owner / SSO sessions.
pub fn require_actor_permission_from_profile(
    conn: &Connection,
    action: Permission,
) -> Result<(), AppError> {
    let claim = resolve_claim(conn, None);
    require_actor_permission(conn, &claim, action)
}

/// String-name bridge used by the fleet task authorizer hook (keeps
/// `fleet_tasks.rs` independently includable by integration tests).
pub fn authorize_action_by_name(
    conn: &Connection,
    claimed_email: &str,
    action: &str,
) -> Result<(), AppError> {
    let permission = Permission::from_str(action).map_err(AppError::RuntimeError)?;
    require_actor_permission(conn, claimed_email, permission)
}

/// Resolve the actor claim.
///
/// On a governed install the signed licence is authoritative: any email passed
/// by the renderer (`explicit`) and the local profile are ignored in favour of
/// the email baked into the signed key. Only on an ungoverned install (no
/// owner, no active members, no SSO enforcement, no signed licence) do we fall
/// back to the renderer claim / local profile for the historical local-operator
/// UX. `resolve_actor` still validates whatever claim survives this step.
fn resolve_claim(conn: &Connection, explicit: Option<String>) -> String {
    if governance_configured(conn) {
        if let Some(licensed) = signed_license_email(conn) {
            return licensed;
        }
    }
    explicit.unwrap_or_else(|| {
        conn.query_row(
            "SELECT email FROM user_profile ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_default()
    })
}

/// Public, renderer-independent claim resolver for trusted Rust callers (e.g.
/// the egress policy gate). Under governance this always returns the identity
/// derived from the signed licence, never a webview-supplied value.
pub fn resolve_authoritative_claim(conn: &Connection) -> String {
    resolve_claim(conn, None)
}

pub fn open_governance_db(db_path: &Path) -> Result<Connection, String> {
    let conn = crate::team_host::open_native_connection(db_path)
        .map_err(|e| format!("DB error: {e}"))?;
    ensure_rbac_schema(&conn)?;
    gateway::ensure_gateway_schema(&conn)?;
    ensure_gateway_receipt_binding_schema(&conn)?;
    Ok(conn)
}

// ---------------------------------------------------------------------------
// Response types
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct PermissionResponse {
    pub actor: Option<Actor>,
    pub role: TeamRole,
    pub permissions: Vec<String>,
    pub enforce_sso: bool,
}

#[derive(Debug, Serialize)]
pub struct RbacPolicy {
    pub owner_email: Option<String>,
    pub enforce_sso: bool,
    pub matrix: Vec<RolePermissionEntry>,
}

#[derive(Debug, Serialize)]
pub struct RolePermissionEntry {
    pub role: TeamRole,
    pub permissions: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SsoEnforcementStatus {
    pub enforced: bool,
    pub has_valid_session: bool,
    pub satisfied: bool,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct GatewayKeyCreated {
    pub id: String,
    pub name: String,
    /// The raw key. Returned exactly once; never persisted or listed again.
    pub key: String,
    pub scopes: Vec<String>,
    pub token_budget: Option<i64>,
    pub rate_limit_per_min: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct GatewayKeyInfo {
    pub id: String,
    pub name: String,
    pub key_prefix: String,
    pub scopes: Vec<String>,
    pub token_budget: Option<i64>,
    pub tokens_used: i64,
    pub rate_limit_per_min: Option<i64>,
    pub created_at: String,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GatewayKeyUsage {
    pub id: String,
    pub name: String,
    pub tokens_used: i64,
    pub token_budget: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct GatewayUsageReport {
    pub total_tokens_used: i64,
    pub keys: Vec<GatewayKeyUsage>,
}

// ---------------------------------------------------------------------------
// Tauri commands (register centrally in lib.rs::generate_handler!)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub fn rbac_my_permissions(
    db_path: tauri::State<'_, std::path::PathBuf>,
    claimed_email: Option<String>,
) -> Result<PermissionResponse, String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    let actor = resolve_actor(&conn, &claim).map_err(|e| e.to_string())?;
    Ok(PermissionResponse {
        role: actor.role,
        permissions: permission_matrix(actor.role)
            .into_iter()
            .map(|p| p.as_str().to_string())
            .collect(),
        actor: Some(actor),
        enforce_sso: get_enforce_sso(&conn),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub fn rbac_set_owner_email(
    db_path: tauri::State<'_, std::path::PathBuf>,
    email: String,
    claimed_email: Option<String>,
) -> Result<(), String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    let target = normalize_email(&email);
    if target.is_empty() {
        return Err("Owner email must not be empty".to_string());
    }

    match get_owner_email(&conn) {
        Some(_) => {
            require_permission(&conn, &claim, Permission::PolicyWrite).map_err(|e| e.to_string())?;
        }
        None => {
            // Bootstrap: only an already-active admin can claim the first owner.
            let role: Option<String> = conn
                .query_row(
                    "SELECT role FROM team_members WHERE lower(email) = ?1 AND status = 'active'",
                    params![claim],
                    |r| r.get::<_, String>(0),
                )
                .ok();
            if role.as_deref() != Some("admin") {
                return Err(
                    "Only an active admin may set the initial owner email".to_string()
                );
            }
        }
    }

    conn.execute(
        "UPDATE team_identity SET owner_email = ?1, updated_at = ?2 WHERE id = 1",
        params![target, chrono::Utc::now().timestamp()],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn rbac_enforce_sso(
    db_path: tauri::State<'_, std::path::PathBuf>,
    enforce: bool,
    claimed_email: Option<String>,
) -> Result<(), String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    require_permission(&conn, &claim, Permission::PolicyWrite).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE team_identity SET enforce_sso = ?1, updated_at = ?2 WHERE id = 1",
        params![if enforce { 1 } else { 0 }, chrono::Utc::now().timestamp()],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn rbac_get_policy(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<RbacPolicy, String> {
    let conn = open_governance_db(db_path.as_path())?;
    let matrix = [
        TeamRole::Owner,
        TeamRole::Admin,
        TeamRole::Member,
        TeamRole::Viewer,
    ]
    .into_iter()
    .map(|role| RolePermissionEntry {
        role,
        permissions: permission_matrix(role)
            .into_iter()
            .map(|p| p.as_str().to_string())
            .collect(),
    })
    .collect();
    Ok(RbacPolicy {
        owner_email: get_owner_email(&conn),
        enforce_sso: get_enforce_sso(&conn),
        matrix,
    })
}

/// SSO hardening status: report whether enforcement is on and whether a
/// locally cached session satisfies it. ID-token signature verification
/// against the provider JWKS is performed in `sso::verify_id_token_...` during
/// the OIDC code exchange; this command only reports the persisted state.
#[tauri::command(rename_all = "snake_case")]
pub fn check_sso_enforcement(
    db_path: tauri::State<'_, std::path::PathBuf>,
    claimed_email: Option<String>,
) -> Result<SsoEnforcementStatus, String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    let enforced = get_enforce_sso(&conn);
    let has_session = !claim.is_empty() && has_valid_sso_session(&conn, &normalize_email(&claim));
    let satisfied = !enforced || has_session;
    let reason = if !enforced {
        "SSO enforcement is disabled".to_string()
    } else if has_session {
        "Valid cached SSO session found".to_string()
    } else {
        "SSO is enforced but no valid cached session exists for this email".to_string()
    };
    Ok(SsoEnforcementStatus {
        enforced,
        has_valid_session: has_session,
        satisfied,
        reason,
    })
}

/// Create a client key with optional promotion-receipt binding.
///
/// This is the Tauri-free core of `gateway_create_client_key`: the caller has
/// already resolved and authorized the actor. When an intake/approval is
/// supplied, the intake must exist and be `approved`, and the key insert plus
/// the signed `gateway_key_issued` receipt share one DB transaction — a failure
/// rolls both back, so a promoted key can never exist without its receipt.
#[allow(clippy::too_many_arguments)]
pub fn create_gateway_client_key_bound(
    conn: &Connection,
    actor: Option<&str>,
    name: String,
    scopes: Option<Vec<String>>,
    token_budget: Option<i64>,
    rate_limit_per_min: Option<i64>,
    intake_id: Option<String>,
    approval_json: Option<String>,
    namespace: Option<String>,
    retention_days: Option<i64>,
) -> Result<GatewayKeyCreated, AppError> {
    create_gateway_client_key_bound_with_environment(
        conn,
        actor,
        name,
        scopes,
        token_budget,
        rate_limit_per_min,
        intake_id,
        approval_json,
        namespace,
        retention_days,
        is_production_environment(),
    )
}

/// Explicit-environment form used by tests and trusted embedders. Keeping the
/// environment as a parameter (instead of mutating a process-global env var)
/// makes the production binding rule deterministically testable.
#[allow(clippy::too_many_arguments)]
pub fn create_gateway_client_key_bound_with_environment(
    conn: &Connection,
    actor: Option<&str>,
    name: String,
    scopes: Option<Vec<String>>,
    token_budget: Option<i64>,
    rate_limit_per_min: Option<i64>,
    intake_id: Option<String>,
    approval_json: Option<String>,
    namespace: Option<String>,
    retention_days: Option<i64>,
    production: bool,
) -> Result<GatewayKeyCreated, AppError> {
    ensure_gateway_receipt_binding_schema(conn).map_err(AppError::RuntimeError)?;

    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::RuntimeError(
            "Client key name must not be empty".to_string(),
        ));
    }
    let scopes = scopes
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| vec!["inference:chat".to_string(), "models:read".to_string()]);
    let scopes_json = serde_json::to_string(&scopes)?;

    // Digest the approval payload without logging its contents. The signed
    // receipt carries the digest, not the potentially sensitive approval body.
    let approval_digest = match approval_json.as_deref() {
        Some(raw) => {
            let value: serde_json::Value = serde_json::from_str(raw)?;
            if !value.is_object() {
                return Err(AppError::RuntimeError(
                    "approval_json must be a JSON object".to_string(),
                ));
            }
            Some(hex::encode(Sha256::digest(raw.as_bytes())))
        }
        None => None,
    };

    let explicit_intake_id = intake_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let mut intake_id = explicit_intake_id.clone();
    // Allow a caller to send only approval_json when the approval record itself
    // identifies the intake (sandbox only — production requires both fields).
    if intake_id.is_none() {
        if let Some(raw) = approval_json.as_deref() {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) {
                intake_id = value
                    .get("intake_id")
                    .or_else(|| value.get("use_case_id"))
                    .or_else(|| value.get("id"))
                    .and_then(|entry| entry.as_str())
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty());
            }
        }
    }
    let has_approval = approval_json
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    if production && (explicit_intake_id.is_none() || !has_approval) {
        return Err(AppError::RuntimeError(
            "Production gateway keys must be bound to an approved use-case intake: \
             supply both intake_id and approval_json (set OPENLLM_ENVIRONMENT=sandbox \
             for local development keys)"
                .to_string(),
        ));
    }
    let binding_required = intake_id.is_some() || approval_json.is_some();

    if let Some(id) = intake_id.as_deref() {
        // Product tables may be missing on a partially upgraded install; the
        // migration is idempotent and never deletes intake data.
        conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))?;
        let status: Option<String> = conn
            .query_row(
                "SELECT status FROM use_cases WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let status = status.ok_or_else(|| {
            AppError::RuntimeError(format!("Intake '{id}' not found; refusing to issue a gateway key"))
        })?;
        if !status.trim().eq_ignore_ascii_case(APPROVED_STATUS) {
            return Err(AppError::RuntimeError(format!(
                "Intake '{id}' must be approved before a gateway key can be issued (current status: {status})"
            )));
        }
        // An approval payload that names a different intake must never be bound
        // to this key.
        if let Some(raw) = approval_json.as_deref() {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) {
                if let Some(embedded) = value.get("intake_id").and_then(|entry| entry.as_str()) {
                    if embedded.trim() != id {
                        return Err(AppError::RuntimeError(
                            "approval_json intake_id does not match intake_id".to_string(),
                        ));
                    }
                }
            }
        }
    } else if approval_json.is_some() {
        return Err(AppError::RuntimeError(
            "approval_json must identify an intake_id (directly or as 'id')".to_string(),
        ));
    }

    let raw = format!("ollm_live_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let id = Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO gateway_client_keys
         (id, name, key_hash, scopes, token_budget, tokens_used, rate_limit_per_min,
          created_at, revoked_at, intake_id, approval_json, namespace, retention_days)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, NULL, ?8, ?9, ?10, ?11)",
        params![
            id,
            name,
            gateway::hash_api_key(&raw),
            scopes_json,
            token_budget,
            rate_limit_per_min,
            created_at,
            intake_id,
            approval_json,
            namespace,
            retention_days
        ],
    )?;

    if binding_required {
        let details = serde_json::json!({
            "namespace": &namespace,
            "retention_days": &retention_days,
            "approval_sha256": &approval_digest,
            "intake_id": &intake_id,
            "key_id": &id,
            "key_name": &name,
        })
        .to_string();
        crate::evidence::emit_receipt_in_tx(
            &tx,
            "gateway_key_issued",
            AuditSeverity::Info,
            actor,
            intake_id.as_deref(),
            &details,
        )?;
    }
    tx.commit()?;

    Ok(GatewayKeyCreated {
        id,
        name,
        key: raw,
        scopes,
        token_budget,
        rate_limit_per_min,
        created_at,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_create_client_key(
    db_path: tauri::State<'_, std::path::PathBuf>,
    name: String,
    scopes: Option<Vec<String>>,
    token_budget: Option<i64>,
    rate_limit_per_min: Option<i64>,
    claimed_email: Option<String>,
    intake_id: Option<String>,
    approval_json: Option<String>,
    namespace: Option<String>,
    retention_days: Option<i64>,
) -> Result<GatewayKeyCreated, String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    require_permission(&conn, &claim, Permission::GatewayKeyManage).map_err(|e| e.to_string())?;

    create_gateway_client_key_bound(
        &conn,
        Some(&claim),
        name,
        scopes,
        token_budget,
        rate_limit_per_min,
        intake_id,
        approval_json,
        namespace,
        retention_days,
    )
    // AppError is the internal verification/error type; the IPC boundary keeps
    // the historical `String` error contract so existing callers are unchanged.
    .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_list_client_keys(
    db_path: tauri::State<'_, std::path::PathBuf>,
    claimed_email: Option<String>,
) -> Result<Vec<GatewayKeyInfo>, String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    require_permission(&conn, &claim, Permission::GatewayKeyManage).map_err(|e| e.to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT id, name, key_hash, scopes, token_budget, tokens_used,
                    rate_limit_per_min, created_at, revoked_at
             FROM gateway_client_keys ORDER BY created_at DESC",
        )
        .map_err(|e| format!("DB error: {e}"))?;
    let rows = stmt
        .query_map([], |r| {
            let hash: String = r.get(2)?;
            let scopes: String = r.get(3)?;
            Ok(GatewayKeyInfo {
                id: r.get(0)?,
                name: r.get(1)?,
                key_prefix: format!("{}…", hash.chars().take(12).collect::<String>()),
                scopes: serde_json::from_str(&scopes).unwrap_or_default(),
                token_budget: r.get(4)?,
                tokens_used: r.get(5)?,
                rate_limit_per_min: r.get(6)?,
                created_at: r.get(7)?,
                revoked_at: r.get(8)?,
            })
        })
        .map_err(|e| format!("DB error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("DB error: {e}"))
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_revoke_client_key(
    db_path: tauri::State<'_, std::path::PathBuf>,
    id: String,
    claimed_email: Option<String>,
) -> Result<(), String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    require_permission(&conn, &claim, Permission::GatewayKeyManage).map_err(|e| e.to_string())?;

    let changed = conn
        .execute(
            "UPDATE gateway_client_keys SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
            params![chrono::Utc::now().to_rfc3339(), id],
        )
        .map_err(|e| format!("DB error: {e}"))?;
    if changed == 0 {
        return Err("Client key not found or already revoked".to_string());
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_usage(
    db_path: tauri::State<'_, std::path::PathBuf>,
    claimed_email: Option<String>,
) -> Result<GatewayUsageReport, String> {
    let conn = open_governance_db(db_path.as_path())?;
    let claim = resolve_claim(&conn, claimed_email);
    require_permission(&conn, &claim, Permission::GatewayKeyManage).map_err(|e| e.to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT id, name, tokens_used, token_budget FROM gateway_client_keys ORDER BY tokens_used DESC",
        )
        .map_err(|e| format!("DB error: {e}"))?;
    let keys = stmt
        .query_map([], |r| {
            Ok(GatewayKeyUsage {
                id: r.get(0)?,
                name: r.get(1)?,
                tokens_used: r.get(2)?,
                token_budget: r.get(3)?,
            })
        })
        .map_err(|e| format!("DB error: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("DB error: {e}"))?;
    let total_tokens_used = keys.iter().map(|k| k.tokens_used).sum();
    Ok(GatewayUsageReport {
        total_tokens_used,
        keys,
    })
}

// ---------------------------------------------------------------------------
// Unit tests (run with cargo test --lib)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE team_identity (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                owner_email TEXT NOT NULL DEFAULT '',
                enforce_sso INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0
             );
             INSERT INTO team_identity (id, owner_email, enforce_sso, updated_at) VALUES (1, '', 0, 0);
             CREATE TABLE team_members (
                id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
                joined_at TEXT NOT NULL
             );
             CREATE TABLE user_profile (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
             CREATE TABLE sso_sessions (
                id INTEGER PRIMARY KEY, email TEXT, expires_at INTEGER NOT NULL
             );",
        )
        .unwrap();
        conn
    }

    #[test]
    fn permission_matrix_denies_viewer_seat_management() {
        assert!(!permission_matrix(TeamRole::Viewer).contains(&Permission::SeatManage));
        assert!(permission_matrix(TeamRole::Admin).contains(&Permission::SeatManage));
        assert!(permission_matrix(TeamRole::Owner).contains(&Permission::PolicyWrite));
    }

    #[test]
    fn require_permission_denies_viewer_seat_manage() {
        let conn = test_db();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'viewer@example.com', 'Viewer', 'viewer', 'active', '1')",
            [],
        )
        .unwrap();
        assert!(require_permission(&conn, "viewer@example.com", Permission::SeatManage).is_err());
        assert!(require_permission(&conn, "viewer@example.com", Permission::AuditRead).is_ok());
    }

    #[test]
    fn local_profile_cannot_mint_owner() {
        let conn = test_db();
        conn.execute(
            "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO user_profile (id, email) VALUES (1, 'attacker@evil.example')",
            [],
        )
        .unwrap();
        assert!(resolve_actor(&conn, "attacker@evil.example").is_err());
        assert!(require_permission(&conn, "attacker@evil.example", Permission::PolicyWrite).is_err());
    }

    #[test]
    fn recorded_owner_fallback_on_fresh_install() {
        let conn = test_db();
        conn.execute(
            "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
            [],
        )
        .unwrap();
        let actor = resolve_actor(&conn, "OWNER@example.com").unwrap();
        assert_eq!(actor.role, TeamRole::Owner);
    }

    #[test]
    fn sso_enforcement_requires_session() {
        let conn = test_db();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at)
             VALUES ('m1', 'admin@example.com', 'Admin', 'admin', 'active', '1')",
            [],
        )
        .unwrap();
        conn.execute("UPDATE team_identity SET enforce_sso = 1 WHERE id = 1", [])
            .unwrap();
        assert!(resolve_actor(&conn, "admin@example.com").is_err());
        conn.execute(
            "INSERT INTO sso_sessions (id, email, expires_at) VALUES (1, 'admin@example.com', ?1)",
            params![chrono::Utc::now().timestamp() + 3600],
        )
        .unwrap();
        assert_eq!(
            resolve_actor(&conn, "admin@example.com").unwrap().source,
            ActorSource::SsoSession
        );
    }

    #[test]
    fn signed_license_email_overrides_renderer_claim_under_governance() {
        let conn = test_db();
        conn.execute_batch(
            "CREATE TABLE licenses_v2 (
                 id INTEGER PRIMARY KEY, key_hash TEXT, tier TEXT, email TEXT,
                 license_type TEXT, activated_at INTEGER, expires_at INTEGER,
                 offline_until INTEGER, seat_limit INTEGER, metadata TEXT
             );",
        )
        .unwrap();
        conn.execute(
            "UPDATE team_identity SET owner_email = 'owner@example.com' WHERE id = 1",
            [],
        )
        .unwrap();
        // The signed licence belongs to a regular member, not the owner.
        conn.execute(
            "INSERT INTO licenses_v2 (email, activated_at, metadata)
             VALUES ('member@example.com', ?1, ?2)",
            params![
                chrono::Utc::now().timestamp(),
                r#"{"token":"PRO-signedpayload.sig"}"#
            ],
        )
        .unwrap();

        // A renderer claiming the owner is ignored while governance is configured.
        assert_eq!(
            resolve_claim(&conn, Some("owner@example.com".to_string())),
            "member@example.com"
        );
        // Without the signed-licence anchor the renderer claim would survive.
        conn.execute("DELETE FROM licenses_v2", []).unwrap();
        assert_eq!(
            resolve_claim(&conn, Some("owner@example.com".to_string())),
            "owner@example.com"
        );
    }

    #[test]
    fn role_conversion_keeps_legacy_variants() {
        use crate::commands::TeamRole as Legacy;
        assert_eq!(TeamRole::from(Legacy::Admin), TeamRole::Admin);
        assert_eq!(TeamRole::from(Legacy::Member), TeamRole::Member);
        assert_eq!(TeamRole::from(Legacy::Viewer), TeamRole::Viewer);
        assert!(crate::commands::TeamRole::try_from(TeamRole::Owner).is_err());
    }

    fn bound_key_args(intake: Option<String>, approval: Option<String>) -> (String, Option<String>, Option<String>) {
        let name = format!("key-{}", Uuid::new_v4().simple());
        (name, intake, approval)
    }

    #[test]
    fn production_keys_require_intake_and_approval_binding() {
        let conn = test_db();
        let (name, intake, approval) = bound_key_args(None, None);
        let error = create_gateway_client_key_bound_with_environment(
            &conn,
            Some("admin@example.com"),
            name,
            None,
            None,
            None,
            intake,
            approval,
            None,
            None,
            true,
        )
        .unwrap_err();
        assert!(
            error.to_string().contains("must be bound"),
            "{error}"
        );

        // An approval payload alone is not enough in production: the explicit
        // intake_id must also be supplied.
        let (name, intake, approval) = bound_key_args(
            None,
            Some(r#"{"intake_id":"intake-1","decision":"approved"}"#.to_string()),
        );
        let error = create_gateway_client_key_bound_with_environment(
            &conn,
            Some("admin@example.com"),
            name,
            None,
            None,
            None,
            intake,
            approval,
            None,
            None,
            true,
        )
        .unwrap_err();
        assert!(error.to_string().contains("must be bound"), "{error}");
    }

    #[test]
    fn production_key_with_approved_intake_succeeds() {
        let conn = test_db();
        conn.execute_batch(include_str!("../migrations/045_product_layer.sql"))
            .unwrap();
        conn.execute(
            "INSERT INTO use_cases (id, owner, use_case, data_class, traffic, model_preference, status, created_at, updated_at)
             VALUES ('intake-1', 'admin@example.com', 'test', 'internal', 'low', 'local', 'approved', '1', '1')",
            [],
        )
        .unwrap();
        let approval = r#"{"intake_id":"intake-1","decision":"approved"}"#.to_string();
        let (name, intake, approval) =
            bound_key_args(Some("intake-1".to_string()), Some(approval));
        let created = create_gateway_client_key_bound_with_environment(
            &conn,
            Some("admin@example.com"),
            name,
            None,
            None,
            None,
            intake,
            approval,
            None,
            None,
            true,
        )
        .unwrap();
        let bound: Option<String> = conn
            .query_row(
                "SELECT intake_id FROM gateway_client_keys WHERE id = ?1",
                params![created.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bound.as_deref(), Some("intake-1"));
    }

    #[test]
    fn sandbox_keys_remain_unbound() {
        let conn = test_db();
        let (name, intake, approval) = bound_key_args(None, None);
        let created = create_gateway_client_key_bound_with_environment(
            &conn,
            Some("dev@example.com"),
            name,
            None,
            None,
            None,
            intake,
            approval,
            None,
            None,
            false,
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
    }
}
