//! FINAL ROUND — fleet task authorization residuals (fix 5).
//!
//! The production source is `#[path]`-included so the exact hooks shipped in
//! the app are exercised. The hooks are process-global (first registration
//! wins), so all assertions live in a single test.

#[path = "../src/fleet_tasks.rs"]
mod fleet_tasks;

use rusqlite::Connection;

#[test]
fn final_fleet_actor_resolution_and_authorization() {
    let conn = Connection::open_in_memory().expect("in-memory db");

    // Simulate what startup wires: the authoritative claim ignores the renderer
    // claim, and the RBAC bridge grants create/read only to that identity.
    fleet_tasks::set_claim_resolver(|_conn, _renderer_claim| "licensed-owner@example.com".into());
    fleet_tasks::set_authorizer(|_conn, actor, action| {
        if actor == "licensed-owner@example.com"
            && matches!(action, "fleet:task_create" | "fleet:task_read")
        {
            Ok(())
        } else {
            Err(format!("denied {action} to {actor}"))
        }
    });

    // Renderer-supplied identity is replaced by the authoritative one.
    assert_eq!(
        fleet_tasks::effective_actor(&conn, "attacker@example.com").unwrap(),
        "licensed-owner@example.com"
    );
    // Empty claim (list/stats) still resolves to the authoritative identity.
    assert_eq!(
        fleet_tasks::effective_actor(&conn, "").unwrap(),
        "licensed-owner@example.com"
    );

    // The renderer claim is never what gets authorized.
    assert!(
        fleet_tasks::authorize(&conn, "attacker@example.com", "fleet:task_create").is_err()
    );
    assert!(fleet_tasks::authorize(&conn, "licensed-owner@example.com", "fleet:task_create").is_ok());
    assert!(fleet_tasks::authorize(&conn, "licensed-owner@example.com", "fleet:task_read").is_ok());
}

#[test]
fn final_fleet_empty_authoritative_claim_denies_instead_of_trusting_renderer() {
    let conn = Connection::open_in_memory().expect("in-memory db");

    // A registered resolver that returns nothing must deny — the renderer's
    // claimed email is never used as a fallback under governance.
    fn empty_resolver(_conn: &Connection, _claimed: &str) -> String {
        String::new()
    }
    let resolver: fleet_tasks::FleetClaimResolver = empty_resolver;
    assert!(
        fleet_tasks::resolve_actor_with(Some(&resolver), &conn, "attacker@example.com").is_err(),
        "empty authoritative resolution must deny"
    );
    assert!(
        fleet_tasks::resolve_actor_with(Some(&resolver), &conn, "").is_err(),
        "empty authoritative resolution must deny even for an empty claim"
    );

    // Without a resolver (local-only install) the raw claim is still allowed.
    assert_eq!(
        fleet_tasks::resolve_actor_with(None, &conn, "local@example.com").unwrap(),
        "local@example.com"
    );
}
