// Verification harness for the agentic-tab project-management fixes.
// Run with: cargo run --example project_crud
// Exercises the real `coding_commands` core logic against a temp SQLite DB.
// This sidesteps `cargo test --lib` (which crashes on a webview2 loader
// in this environment) while still proving the persistence behavior.

use std::path::PathBuf;

use openllm_studio_lib::coding_commands::{
    create_agent_session_db, delete_project_db, ensure_schema_db, list_agent_sessions_db,
    list_projects_db, upsert_project_db,
};

fn tmp_db() -> PathBuf {
    let mut p = std::env::temp_dir();
    let name = format!("openllm_audit_{}.db", std::process::id());
    p.push(name);
    let _ = std::fs::remove_file(&p);
    p
}

fn main() {
    let mut failures = 0;
    let check = |label: &str, ok: bool| {
        if ok {
            println!("PASS: {}", label);
        } else {
            println!("FAIL: {}", label);
        }
    };
    let mut assert = |label: &str, ok: bool| {
        if !ok {
            failures += 1;
        }
        check(label, ok);
    };

    // --- Case-insensitive delete (symptom #1: "comes back after restart") ---
    {
        let db = tmp_db();
        ensure_schema_db(&db).expect("ensure schema");
        // Stored with Windows-style mixed casing, as older builds did.
        upsert_project_db(&db, "C:\\Users\\saadq\\MyProject".into(), "MyProject".into())
            .expect("upsert");
        // Frontend passes the fully-lowercased normalized root.
        delete_project_db(&db, "c:/users/saadq/myproject".into()).expect("delete");
        let remaining = list_projects_db(&db).expect("list");
        assert("delete removes project despite casing mismatch", remaining.is_empty());
        let _ = std::fs::remove_file(&db);
    }

    // --- Cascade delete of a project's sessions (gap #1) ---
    {
        let db = tmp_db();
        ensure_schema_db(&db).expect("ensure schema");
        upsert_project_db(&db, "C:\\Proj".into(), "Proj".into()).expect("upsert");
        create_agent_session_db(&db, "New Chat".into(), "qwen".into(), "c:/proj".into())
            .expect("create session");
        delete_project_db(&db, "c:/proj".into()).expect("delete");
        let sessions = list_agent_sessions_db(&db, "c:/proj".into()).expect("list sessions");
        assert("deleting a project cascades its sessions", sessions.is_empty());
        let _ = std::fs::remove_file(&db);
    }

    // --- Upsert normalizes casing (gap #2/#4: no duplicate rows) ---
    {
        let db = tmp_db();
        ensure_schema_db(&db).expect("ensure schema");
        upsert_project_db(&db, "C:\\Proj".into(), "Proj".into()).expect("upsert 1");
        upsert_project_db(&db, "c:/proj".into(), "Proj".into()).expect("upsert 2");
        let all = list_projects_db(&db).expect("list");
        assert("upsert of same path (diff casing) yields one row", all.len() == 1);
        let _ = std::fs::remove_file(&db);
    }

    // --- Startup dedupe/normalize of pre-existing mixed-case rows ---
    {
        let db = tmp_db();
        ensure_schema_db(&db).expect("ensure schema");
        // Simulate legacy rows written before the fix with inconsistent casing.
        {
            let conn = rusqlite::Connection::open(&db).unwrap();
            conn.execute(
                "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1,?2,?3)",
                rusqlite::params!["C:\\SameProj", "A", "2026-01-01T00:00:00Z"],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO projects (workspace_root, name, last_opened_at) VALUES (?1,?2,?3)",
                rusqlite::params!["c:/sameproj", "B", "2026-02-01T00:00:00Z"],
            )
            .unwrap();
        }
        // Re-run the startup normalization pass.
        ensure_schema_db(&db).expect("re-normalize");
        let all = list_projects_db(&db).expect("list");
        assert("pre-existing mixed-case dupes collapse to one row", all.len() == 1);
        assert(
            "normalized row is fully lowercased",
            all.first().map(|p| p.workspace_root == "c:/sameproj").unwrap_or(false),
        );
        let _ = std::fs::remove_file(&db);
    }

    if failures == 0 {
        println!("\nALL CHECKS PASSED");
    } else {
        println!("\n{} CHECK(S) FAILED", failures);
        std::process::exit(1);
    }
}
