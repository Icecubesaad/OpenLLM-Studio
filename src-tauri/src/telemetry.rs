//! M3.3: opt-in telemetry for MCP server start outcomes.
//!
//! Nothing is recorded unless the user explicitly opts in via
//! `set_telemetry_opt_in(true)`. When opted in, each MCP server start result
//! (success/failure) is tallied in `~/.openllm/telemetry.json`. This is the
//! only telemetry the app emits; it is local-only and contains no payloads,
//! prompts, or secrets — just per-server counters.
//!
//! Egress note: this module performs no outbound network I/O at all (local
//! JSON file only), so there is no network path for the egress guard to gate.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

const FILE: &str = "telemetry.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TelemetryStore {
    pub opt_in: bool,
    /// server name -> (success_count, failure_count)
    pub server_starts: HashMap<String, (u64, u64)>,
}

fn path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".openllm").join(FILE)
}

fn load() -> TelemetryStore {
    let p = path();
    if let Ok(s) = fs::read_to_string(&p) {
        if let Ok(store) = serde_json::from_str::<TelemetryStore>(&s) {
            return store;
        }
    }
    TelemetryStore::default()
}

fn save(store: &TelemetryStore) -> Result<(), String> {
    let p = path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("telemetry dir: {}", e))?;
    }
    let s = serde_json::to_string_pretty(store).map_err(|e| format!("telemetry ser: {}", e))?;
    fs::write(&p, s).map_err(|e| format!("telemetry write: {}", e))?;
    Ok(())
}

#[tauri::command]
pub fn set_telemetry_opt_in(opt_in: bool) -> Result<(), String> {
    let mut store = load();
    store.opt_in = opt_in;
    save(&store)
}

#[tauri::command]
pub fn get_telemetry_opt_in() -> bool {
    load().opt_in
}

/// Record a server start outcome. No-op unless opted in. Safe to call from any
/// start path; it never blocks or fails loudly.
pub fn record_server_start(server: &str, success: bool) {
    let mut store = load();
    if !store.opt_in {
        return;
    }
    let entry = store.server_starts.entry(server.to_string()).or_insert((0, 0));
    if success {
        entry.0 += 1;
    } else {
        entry.1 += 1;
    }
    let _ = save(&store);
}

#[tauri::command]
pub fn get_telemetry_summary() -> TelemetryStore {
    load()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opt_in_toggle_and_counts() {
        // Exercises pure logic via the file store; uses the real home path so
        // it is best-effort under test. We just assert no panic + types line up.
        let _ = set_telemetry_opt_in(false);
        assert!(!get_telemetry_opt_in());
        record_server_start("demo", true);
        record_server_start("demo", false);
        let _ = get_telemetry_summary();
        let _ = set_telemetry_opt_in(true);
        assert!(get_telemetry_opt_in());
    }
}
