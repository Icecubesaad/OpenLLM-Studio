//! Seat and role rules for team deployments.
//!
//! Plain SQLite logic (no Tauri state) so the rules can be unit tested; the
//! `#[tauri::command]` wrappers in `commands.rs` open the connection and call
//! in here.

use crate::commands::{InviteMemberRequest, TeamMember, TeamRole};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};

pub const ADMIN_ONLY: &str = "Only team admins can manage seats and roles.";
const LAST_ADMIN: &str = "A team needs at least one admin. Make someone else an admin first.";
const INVITE_TTL_SECS: i64 = 7 * 24 * 60 * 60;

pub fn ensure_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_members (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            status TEXT NOT NULL DEFAULT 'active',
            invite_token TEXT,
            joined_at TEXT NOT NULL,
            last_active TEXT
        );
        CREATE TABLE IF NOT EXISTS seat_invites (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL DEFAULT 'member',
            token TEXT NOT NULL UNIQUE,
            invited_by TEXT,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );",
    )
    .map_err(|e| format!("DB error: {e}"))
}

/// `joined_at` is stored as RFC 3339 text; older rows may hold a unix timestamp.
pub fn parse_joined_at(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw)
        .map(|d| d.timestamp())
        .ok()
        .or_else(|| raw.trim().parse::<i64>().ok())
}

pub fn normalize_email(raw: &str) -> Result<String, String> {
    let email = raw.trim().to_lowercase();
    let valid = email.len() <= 254
        && email
            .split_once('@')
            .map(|(local, domain)| !local.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.'))
            .unwrap_or(false)
        && !email.contains(char::is_whitespace);
    if valid {
        Ok(email)
    } else {
        Err("Enter a valid email address, like name@company.com.".to_string())
    }
}

fn row_to_member(row: &rusqlite::Row<'_>) -> rusqlite::Result<TeamMember> {
    let role: String = row.get(3)?;
    let joined: String = row.get(6)?;
    Ok(TeamMember {
        id: row.get(0)?,
        email: row.get(1)?,
        name: row.get(2)?,
        role: role.parse().unwrap_or_default(),
        status: row.get(4)?,
        invited_by: None,
        joined_at: parse_joined_at(&joined),
    })
}

const MEMBER_COLS: &str = "id, email, name, role, status, invite_token, joined_at, last_active";

pub fn list_members(conn: &Connection) -> Result<Vec<TeamMember>, String> {
    ensure_tables(conn)?;
    let mut stmt = conn
        .prepare(&format!("SELECT {MEMBER_COLS} FROM team_members ORDER BY joined_at DESC"))
        .map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt.query_map([], row_to_member).map_err(|e| format!("Query error: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Row error: {e}"))
}

pub fn member_by_id(conn: &Connection, id: &str) -> Result<TeamMember, String> {
    conn.query_row(
        &format!("SELECT {MEMBER_COLS} FROM team_members WHERE id = ?1"),
        params![id],
        row_to_member,
    )
    .map_err(|_| "That member no longer exists.".to_string())
}

fn active_admins(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM team_members WHERE role = 'admin' AND status = 'active'",
        [],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn is_last_active_admin(conn: &Connection, member_id: &str) -> bool {
    let is_active_admin: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM team_members WHERE id = ?1 AND role = 'admin' AND status = 'active'",
            params![member_id],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n > 0)
        .unwrap_or(false);
    is_active_admin && active_admins(conn) <= 1
}

/// Seats in use: people who are active or holding a pending invite.
pub fn used_seats(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM team_members WHERE status IN ('active', 'invited')",
        [],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

/// (licensed, active, available) for the seat meter.
pub fn seat_summary(conn: &Connection, licensed: u32) -> (u32, u32, u32) {
    let active: i64 = conn
        .query_row("SELECT COUNT(*) FROM team_members WHERE status = 'active'", [], |r| r.get(0))
        .unwrap_or(0);
    let used = used_seats(conn);
    (licensed, active as u32, (licensed as i64 - used).max(0) as u32)
}

/// A brand-new team has no admin, so nobody could ever invite anyone. The
/// first person to manage seats — the profile owner — becomes the admin.
fn bootstrap_first_admin(conn: &Connection) -> Result<(), String> {
    let members: i64 = conn
        .query_row("SELECT COUNT(*) FROM team_members", [], |r| r.get(0))
        .unwrap_or(0);
    if members > 0 {
        return Err(ADMIN_ONLY.to_string());
    }
    let profile: Option<(String, String)> = conn
        .query_row(
            "SELECT name, email FROM user_profile ORDER BY id DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let (name, email) = profile.unwrap_or_default();
    let email = normalize_email(&email).map_err(|_| {
        "Add your name and email in Settings > General first. You become the team's first admin.".to_string()
    })?;
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, invite_token, joined_at, last_active)
         VALUES (?1, ?2, ?3, 'admin', 'active', NULL, ?4, ?4)",
        params![uuid::Uuid::new_v4().to_string(), &email, if name.trim().is_empty() { &email } else { name.trim() }, &now],
    )
    .map_err(|e| format!("Insert member error: {e}"))?;
    Ok(())
}

/// Active admin, or the first person on a brand-new team.
pub fn require_admin(conn: &Connection) -> Result<(), String> {
    ensure_tables(conn)?;
    if crate::commands::is_team_admin(conn)? {
        return Ok(());
    }
    bootstrap_first_admin(conn)
}

pub fn invite_member(conn: &Connection, seat_limit: usize, request: &InviteMemberRequest) -> Result<TeamMember, String> {
    require_admin(conn)?;
    let email = normalize_email(&request.email)?;

    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, status FROM team_members WHERE lower(email) = ?1",
            params![&email],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    if let Some((id, status)) = existing {
        if status == "revoked" {
            conn.execute("DELETE FROM seat_invites WHERE id = ?1", params![&id]).ok();
            conn.execute("DELETE FROM team_members WHERE id = ?1", params![&id])
                .map_err(|e| format!("Delete member error: {e}"))?;
        } else {
            return Err(format!("{email} is already on the team."));
        }
    }

    if used_seats(conn) as usize >= seat_limit {
        return Err(format!(
            "Your plan includes {seat_limit} seat{}, and all are in use. Remove a member or upgrade to add more.",
            if seat_limit == 1 { "" } else { "s" }
        ));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let token = uuid::Uuid::new_v4().to_string();
    let now = Utc::now();
    let role = request.role.to_string();
    let name = request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or(&email)
        .to_string();

    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, invite_token, joined_at, last_active)
         VALUES (?1, ?2, ?3, ?4, 'invited', ?5, ?6, NULL)",
        params![&id, &email, &name, &role, &token, now.to_rfc3339()],
    )
    .map_err(|e| format!("Insert member error: {e}"))?;
    conn.execute(
        "INSERT OR REPLACE INTO seat_invites (id, email, role, token, invited_by, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6)",
        params![&id, &email, &role, &token, now.timestamp() + INVITE_TTL_SECS, now.timestamp()],
    )
    .map_err(|e| format!("Insert invite error: {e}"))?;

    Ok(TeamMember {
        id,
        email,
        name,
        role: request.role.clone(),
        status: "invited".to_string(),
        invited_by: None,
        joined_at: Some(now.timestamp()),
    })
}

pub fn revoke_member(conn: &Connection, member_id: &str) -> Result<(), String> {
    require_admin(conn)?;
    if is_last_active_admin(conn, member_id) {
        return Err(LAST_ADMIN.to_string());
    }
    conn.execute("DELETE FROM seat_invites WHERE id = ?1", params![member_id])
        .map_err(|e| format!("Delete invite error: {e}"))?;
    let removed = conn
        .execute("DELETE FROM team_members WHERE id = ?1", params![member_id])
        .map_err(|e| format!("Delete member error: {e}"))?;
    if removed == 0 {
        return Err("That member no longer exists.".to_string());
    }
    Ok(())
}

pub fn set_role(conn: &Connection, member_id: &str, role: &TeamRole) -> Result<TeamMember, String> {
    require_admin(conn)?;
    if *role != TeamRole::Admin && is_last_active_admin(conn, member_id) {
        return Err(LAST_ADMIN.to_string());
    }
    let updated = conn
        .execute(
            "UPDATE team_members SET role = ?1 WHERE id = ?2",
            params![role.to_string(), member_id],
        )
        .map_err(|e| format!("Update role error: {e}"))?;
    if updated == 0 {
        return Err("That member no longer exists.".to_string());
    }
    member_by_id(conn, member_id)
}

/// Accept an invite. Only a pending, unexpired invite can be accepted; a
/// revoked token can never bring someone back.
pub fn accept_invite(conn: &Connection, token: &str) -> Result<bool, String> {
    ensure_tables(conn)?;
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT id, status FROM team_members WHERE invite_token = ?1",
            params![token],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let Some((id, status)) = row else { return Ok(false) };
    match status.as_str() {
        "active" => return Ok(true),
        "invited" => {}
        _ => return Err("This invite is no longer valid. Ask your admin to send a new one.".to_string()),
    }
    let expires: Option<i64> = conn
        .query_row("SELECT expires_at FROM seat_invites WHERE token = ?1", params![token], |r| r.get(0))
        .ok();
    if expires.map(|e| Utc::now().timestamp() > e).unwrap_or(false) {
        return Err("This invite has expired. Ask your admin to send a new one.".to_string());
    }
    conn.execute(
        "UPDATE team_members SET status = 'active', last_active = ?1 WHERE id = ?2",
        params![Utc::now().to_rfc3339(), &id],
    )
    .map_err(|e| format!("Update error: {e}"))?;
    conn.execute("DELETE FROM seat_invites WHERE id = ?1", params![&id]).ok();
    Ok(true)
}

/// Whether `erase_user_data` may run: anyone on a team of one (or no team),
/// admins only once other people are involved.
pub fn require_admin_if_team(conn: &Connection) -> Result<(), String> {
    ensure_tables(conn)?;
    let members: i64 = conn
        .query_row("SELECT COUNT(*) FROM team_members WHERE status != 'revoked'", [], |r| r.get(0))
        .unwrap_or(0);
    if members <= 1 {
        return Ok(());
    }
    if crate::commands::is_team_admin(conn)? {
        Ok(())
    } else {
        Err(ADMIN_ONLY.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(profile_email: Option<&str>) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE user_profile (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL DEFAULT '',
                avatar_url TEXT,
                created_at TEXT NOT NULL
            );",
        )
        .unwrap();
        if let Some(email) = profile_email {
            conn.execute(
                "INSERT INTO user_profile (name, email, created_at) VALUES ('Ada', ?1, '2024-01-01T00:00:00Z')",
                [email],
            )
            .unwrap();
        }
        ensure_tables(&conn).unwrap();
        conn
    }

    fn invite(email: &str, role: TeamRole) -> InviteMemberRequest {
        InviteMemberRequest { email: email.to_string(), name: None, role }
    }

    #[test]
    fn first_invite_on_a_new_team_makes_the_profile_owner_admin() {
        let conn = db(Some("ada@corp.com"));
        let m = invite_member(&conn, 5, &invite("Bob@Corp.com ", TeamRole::Member)).unwrap();
        assert_eq!(m.email, "bob@corp.com");
        assert_eq!(m.status, "invited");
        let members = list_members(&conn).unwrap();
        assert_eq!(members.len(), 2);
        assert!(members.iter().any(|x| x.email == "ada@corp.com" && x.role == TeamRole::Admin && x.status == "active"));
        assert!(members.iter().all(|x| x.joined_at.is_some()), "joined_at must parse");
    }

    #[test]
    fn new_team_without_a_profile_email_gets_a_clear_error() {
        let conn = db(None);
        let err = invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Member)).unwrap_err();
        assert!(err.contains("Settings"), "{err}");
    }

    #[test]
    fn seat_limit_counts_active_and_pending_but_not_revoked() {
        let conn = db(Some("ada@corp.com"));
        invite_member(&conn, 2, &invite("bob@corp.com", TeamRole::Member)).unwrap();
        let err = invite_member(&conn, 2, &invite("cy@corp.com", TeamRole::Member)).unwrap_err();
        assert!(err.contains("2 seats"), "{err}");
        assert_eq!(seat_summary(&conn, 2), (2, 1, 0));

        conn.execute("UPDATE team_members SET status = 'revoked' WHERE email = 'bob@corp.com'", []).unwrap();
        assert!(invite_member(&conn, 2, &invite("cy@corp.com", TeamRole::Member)).is_ok());
    }

    #[test]
    fn duplicate_and_invalid_emails_are_rejected() {
        let conn = db(Some("ada@corp.com"));
        invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Member)).unwrap();
        assert!(invite_member(&conn, 5, &invite("BOB@corp.com", TeamRole::Member)).unwrap_err().contains("already"));
        assert!(invite_member(&conn, 5, &invite("not-an-email", TeamRole::Member)).is_err());
    }

    #[test]
    fn a_revoked_person_can_be_invited_again() {
        let conn = db(Some("ada@corp.com"));
        invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Member)).unwrap();
        conn.execute("UPDATE team_members SET status = 'revoked' WHERE email = 'bob@corp.com'", []).unwrap();
        let again = invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Viewer)).unwrap();
        assert_eq!(again.status, "invited");
    }

    #[test]
    fn the_last_admin_cannot_be_removed_or_demoted() {
        let conn = db(Some("ada@corp.com"));
        invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Member)).unwrap();
        let ada = list_members(&conn).unwrap().into_iter().find(|m| m.email == "ada@corp.com").unwrap();
        assert!(revoke_member(&conn, &ada.id).unwrap_err().contains("at least one admin"));
        assert!(set_role(&conn, &ada.id, &TeamRole::Member).unwrap_err().contains("at least one admin"));

        let bob = list_members(&conn).unwrap().into_iter().find(|m| m.email == "bob@corp.com").unwrap();
        conn.execute("UPDATE team_members SET status = 'active' WHERE id = ?1", [&bob.id]).unwrap();
        set_role(&conn, &bob.id, &TeamRole::Admin).unwrap();
        // Now Ada is no longer the only admin.
        assert!(set_role(&conn, &ada.id, &TeamRole::Member).is_ok());
    }

    #[test]
    fn only_admins_can_manage_an_existing_team() {
        let conn = db(Some("bob@corp.com"));
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at) VALUES ('a', 'ada@corp.com', 'Ada', 'admin', 'active', '2024-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO team_members (id, email, name, role, status, joined_at) VALUES ('b', 'bob@corp.com', 'Bob', 'member', 'active', '2024-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        assert_eq!(invite_member(&conn, 9, &invite("cy@corp.com", TeamRole::Member)).unwrap_err(), ADMIN_ONLY);
        assert_eq!(revoke_member(&conn, "a").unwrap_err(), ADMIN_ONLY);
        assert_eq!(set_role(&conn, "b", &TeamRole::Admin).unwrap_err(), ADMIN_ONLY);
    }

    #[test]
    fn invites_activate_once_and_revoked_or_expired_tokens_do_not() {
        let conn = db(Some("ada@corp.com"));
        invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Member)).unwrap();
        let token: String = conn
            .query_row("SELECT invite_token FROM team_members WHERE email = 'bob@corp.com'", [], |r| r.get(0))
            .unwrap();

        assert_eq!(accept_invite(&conn, "no-such-token").unwrap(), false);
        assert_eq!(accept_invite(&conn, &token).unwrap(), true);
        assert_eq!(accept_invite(&conn, &token).unwrap(), true, "accepting twice is harmless");

        conn.execute("UPDATE team_members SET status = 'revoked' WHERE email = 'bob@corp.com'", []).unwrap();
        assert!(accept_invite(&conn, &token).is_err(), "a revoked token must not reactivate");

        invite_member(&conn, 5, &invite("cy@corp.com", TeamRole::Member)).unwrap();
        let cy: String = conn
            .query_row("SELECT invite_token FROM team_members WHERE email = 'cy@corp.com'", [], |r| r.get(0))
            .unwrap();
        conn.execute("UPDATE seat_invites SET expires_at = 1 WHERE token = ?1", [&cy]).unwrap();
        assert!(accept_invite(&conn, &cy).unwrap_err().contains("expired"));
    }

    #[test]
    fn erase_requires_an_admin_only_once_the_team_has_other_people() {
        let conn = db(Some("ada@corp.com"));
        assert!(require_admin_if_team(&conn).is_ok());
        invite_member(&conn, 5, &invite("bob@corp.com", TeamRole::Member)).unwrap();
        conn.execute("UPDATE user_profile SET email = 'bob@corp.com'", []).unwrap();
        conn.execute("UPDATE team_members SET status = 'active' WHERE email = 'bob@corp.com'", []).unwrap();
        assert!(require_admin_if_team(&conn).is_err());
    }

    #[test]
    fn joined_at_parses_rfc3339_and_unix() {
        assert_eq!(parse_joined_at("2024-01-01T00:00:00Z"), Some(1_704_067_200));
        assert_eq!(parse_joined_at("1704067200"), Some(1_704_067_200));
        assert_eq!(parse_joined_at("garbage"), None);
    }
}
