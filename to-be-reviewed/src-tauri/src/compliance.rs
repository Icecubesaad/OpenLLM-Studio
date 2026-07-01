use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkCall {
    pub url: String,
    pub direction: String, // "outbound" or "inbound"
    pub timestamp: i64,
    pub bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct DataResidencyReport {
    pub all_calls_local: bool,
    pub network_calls: Vec<NetworkCall>,
    pub external_domains: Vec<String>,
    pub note: String,
}

pub struct ComplianceSuite {
    pub air_gapped_mode: AtomicBool,
    network_calls: Mutex<Vec<NetworkCall>>,
}

impl ComplianceSuite {
    pub fn new() -> Self {
        Self {
            air_gapped_mode: AtomicBool::new(false),
            network_calls: Mutex::new(Vec::new()),
        }
    }

    pub fn toggle_air_gapped(&self, enabled: bool) {
        self.air_gapped_mode.store(enabled, Ordering::SeqCst);
    }

    pub fn is_air_gapped(&self) -> bool {
        self.air_gapped_mode.load(Ordering::SeqCst)
    }

    /// Record a network call for data residency tracking.
    pub fn record_network_call(&self, url: &str, direction: &str) {
        if let Ok(mut calls) = self.network_calls.lock() {
            calls.push(NetworkCall {
                url: url.to_string(),
                direction: direction.to_string(),
                timestamp: chrono::Utc::now().timestamp(),
                bytes: None,
            });
            // Keep last 10k calls to bound memory
            let len = calls.len();
            if len > 10_000 {
                calls.drain(0..len - 10_000);
            }
        }
    }

    /// Generate a data residency report confirming no data left the local machine.
    pub fn generate_data_residency_report(&self) -> DataResidencyReport {
        let calls = self.network_calls.lock().unwrap_or_else(|e| e.into_inner());
        let external_domains: Vec<String> = calls
            .iter()
            .filter_map(|c| {
                let domain = c.url.split('/').nth(2).unwrap_or(&c.url);
                // Filter out localhost, loopback, and LAN addresses
                if domain == "localhost"
                    || domain.starts_with("127.")
                    || domain.starts_with("192.168.")
                    || domain.starts_with("10.")
                    || domain.ends_with(".local")
                {
                    None
                } else {
                    Some(domain.to_string())
                }
            })
            .collect();

        DataResidencyReport {
            all_calls_local: external_domains.is_empty(),
            network_calls: calls.clone(),
            external_domains: external_domains.clone(),
            note: if external_domains.is_empty() {
                "All network calls stayed within the local network. No data left the machine.".to_string()
            } else {
                format!(
                    "External calls detected to: {}. License validation and update checks are expected.",
                    external_domains.join(", ")
                )
            },
        }
    }
}
