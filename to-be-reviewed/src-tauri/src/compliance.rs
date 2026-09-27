use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkCall {
    pub url: String,
    pub direction: String, // "outbound" or "inbound"
    pub timestamp: i64,
    pub bytes: Option<u64>,
    pub blocked: bool, // true if this call was blocked by air-gap mode
}

#[derive(Debug, Serialize)]
pub struct DataResidencyReport {
    pub all_calls_local: bool,
    pub network_calls: Vec<NetworkCall>,
    pub external_domains: Vec<String>,
    pub note: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AirGapConfig {
    pub enabled: bool,
    pub allowed_domains: Vec<String>, // explicit allowlist
    pub block_all_external: bool,
    pub last_changed: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AccessControlEntry {
    pub user_id: String,
    pub resource_type: String, // "model", "session", "prompt", "config"
    pub resource_id: String,
    pub action: String,         // "read", "write", "delete", "share"
    pub timestamp: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AccessControlReport {
    pub entries: Vec<AccessControlEntry>,
    pub generated_at: i64,
    pub summary: AccessControlSummary,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AccessControlSummary {
    pub total_access_events: u64,
    pub unique_users: u64,
    pub by_resource_type: std::collections::HashMap<String, u64>,
    pub by_action: std::collections::HashMap<String, u64>,
}

pub struct ComplianceSuite {
    pub air_gapped_mode: AtomicBool,
    air_gap_config: Mutex<AirGapConfig>,
    network_calls: Mutex<Vec<NetworkCall>>,
    access_log: Mutex<Vec<AccessControlEntry>>,
}

impl ComplianceSuite {
    pub fn new() -> Self {
        Self {
            air_gapped_mode: AtomicBool::new(false),
            air_gap_config: Mutex::new(AirGapConfig {
                enabled: false,
                allowed_domains: vec![],
                block_all_external: false,
                last_changed: chrono::Utc::now().timestamp(),
            }),
            network_calls: Mutex::new(Vec::new()),
            access_log: Mutex::new(Vec::new()),
        }
    }

    pub fn toggle_air_gapped(&self, enabled: bool) {
        self.air_gapped_mode.store(enabled, Ordering::SeqCst);
        if let Ok(mut cfg) = self.air_gap_config.lock() {
            cfg.enabled = enabled;
            cfg.last_changed = chrono::Utc::now().timestamp();
        }
    }

    pub fn is_air_gapped(&self) -> bool {
        self.air_gapped_mode.load(Ordering::SeqCst)
    }

    /// Configure air-gap mode with an allowlist.
    pub fn set_air_gap_config(&self, config: AirGapConfig) {
        self.air_gapped_mode.store(config.enabled, Ordering::SeqCst);
        if let Ok(mut cfg) = self.air_gap_config.lock() {
            *cfg = config;
        }
    }

    /// Check if a URL is allowed under current air-gap configuration.
    /// Returns true if allowed, false if should be blocked.
    pub fn is_url_allowed(&self, url: &str) -> bool {
        if !self.is_air_gapped() {
            return true;
        }
        let cfg = match self.air_gap_config.lock() {
            Ok(c) => c,
            Err(_) => return false,
        };
        if !cfg.block_all_external {
            return true;
        }
        let domain = url.split('/').nth(2).unwrap_or(url);
        // Always allow local addresses
        if domain == "localhost" || domain.starts_with("127.")
            || domain.starts_with("192.168.") || domain.starts_with("10.")
            || domain.ends_with(".local") {
            return true;
        }
        cfg.allowed_domains.iter().any(|d| domain == d || domain.ends_with(&format!(".{}", d)))
    }

    /// Record a network call for data residency tracking.
    /// Returns true if the call was allowed, false if blocked.
    pub fn record_network_call(&self, url: &str, direction: &str) -> bool {
        let allowed = self.is_url_allowed(url);
        if let Ok(mut calls) = self.network_calls.lock() {
            calls.push(NetworkCall {
                url: url.to_string(),
                direction: direction.to_string(),
                timestamp: chrono::Utc::now().timestamp(),
                bytes: None,
                blocked: !allowed,
            });
            // Keep last 10k calls to bound memory
            let len = calls.len();
            if len > 10_000 {
                calls.drain(0..len - 10_000);
            }
        }
        allowed
    }

    /// Log an access control event.
    pub fn log_access(&self, entry: AccessControlEntry) {
        if let Ok(mut log) = self.access_log.lock() {
            log.push(entry);
            // Keep last 50k entries
            let len = log.len();
            if len > 50_000 {
                log.drain(0..len - 50_000);
            }
        }
    }

    /// Generate the data residency report.
    pub fn generate_data_residency_report(&self) -> DataResidencyReport {
        let calls = self.network_calls.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let blocked_count = calls.iter().filter(|c| c.blocked).count();
        let external_domains: Vec<String> = calls
            .iter()
            .filter(|c| !c.blocked)
            .filter_map(|c| {
                let domain = c.url.split('/').nth(2).unwrap_or(&c.url);
                if domain == "localhost" || domain.starts_with("127.")
                    || domain.starts_with("192.168.") || domain.starts_with("10.")
                    || domain.ends_with(".local") {
                    None
                } else {
                    Some(domain.to_string())
                }
            })
            .collect();
        DataResidencyReport {
            all_calls_local: external_domains.is_empty(),
            network_calls: calls,
            external_domains: external_domains.clone(),
            note: if self.is_air_gapped() {
                if external_domains.is_empty() {
                    format!("Air-gap mode active. All calls within local network. {} blocked attempts logged.", blocked_count)
                } else {
                    format!("Air-gap mode active but external calls detected: {}. Review immediately.", external_domains.join(", "))
                }
            } else if external_domains.is_empty() {
                "All network calls stayed within the local network.".to_string()
            } else {
                format!("External calls detected to: {}.", external_domains.join(", "))
            },
        }
    }

    /// Generate an access control report from the access log.
    pub fn generate_access_control_report(&self) -> AccessControlReport {
        let log = self.access_log.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let mut by_resource_type: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
        let mut by_action: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
        let mut unique_users: std::collections::HashSet<String> = std::collections::HashSet::new();
        for entry in &log {
            *by_resource_type.entry(entry.resource_type.clone()).or_insert(0) += 1;
            *by_action.entry(entry.action.clone()).or_insert(0) += 1;
            unique_users.insert(entry.user_id.clone());
        }
        AccessControlReport {
            summary: AccessControlSummary {
                total_access_events: log.len() as u64,
                unique_users: unique_users.len() as u64,
                by_resource_type,
                by_action,
            },
            entries: log,
            generated_at: chrono::Utc::now().timestamp(),
        }
    }
}
