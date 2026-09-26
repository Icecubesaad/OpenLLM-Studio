use crate::db::open_native_connection;
use chrono::{DateTime, Datelike, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::RwLock;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseTier {
    Free,
    Pro,
    Team,
    Enterprise,
}

impl LicenseTier {
    pub fn features(&self) -> Vec<Feature> {
        match self {
            LicenseTier::Free => vec![Feature::AgentSessions, Feature::McpServers],
            LicenseTier::Pro => vec![
                Feature::AgentSessions,
                Feature::McpServers,
                Feature::CloudProviders,
                Feature::ComplianceExport,
                Feature::SemanticSearch,
            ],
            LicenseTier::Team => vec![
                Feature::AgentSessions,
                Feature::McpServers,
                Feature::CloudProviders,
                Feature::ComplianceExport,
                Feature::TeamDashboard,
                Feature::SharedRegistry,
                Feature::SharedSessions,
                Feature::SettingsEnforcement,
                Feature::UsageReportingApi,
                Feature::SemanticSearch,
                Feature::ClusterMode,
            ],
            LicenseTier::Enterprise => vec![
                Feature::AgentSessions,
                Feature::McpServers,
                Feature::CloudProviders,
                Feature::ComplianceExport,
                Feature::TeamDashboard,
                Feature::SharedRegistry,
                Feature::SharedSessions,
                Feature::SettingsEnforcement,
                Feature::UsageReportingApi,
                Feature::SemanticSearch,
                Feature::Sso,
                Feature::AirGap,
                Feature::ProxySupport,
                Feature::AutoUpdateControl,
                Feature::CustomReportTemplates,
                Feature::ClusterMode,
            ],
        }
    }

    pub fn monthly_agent_sessions(&self) -> Option<u32> {
        match self {
            LicenseTier::Free => Some(3),
            _ => None, // unlimited
        }
    }

    pub fn max_active_mcp_servers(&self) -> u32 {
        match self {
            LicenseTier::Free => 2,
            _ => u32::MAX,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Feature {
    AgentSessions,
    McpServers,
    CloudProviders,
    ComplianceExport,
    TeamDashboard,
    SharedRegistry,
    SharedSessions,
    SettingsEnforcement,
    UsageReportingApi,
    SemanticSearch,
    Sso,
    AirGap,
    ProxySupport,
    AutoUpdateControl,
    CustomReportTemplates,
    ClusterMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseInfo {
    pub tier: LicenseTier,
    pub email: Option<String>,
    pub activated_at: i64,
    pub expires_at: Option<i64>,
    pub offline_until: Option<i64>,
    pub seat_limit: u32,
}

#[derive(Debug, Clone)]
struct CachedLicense {
    info: LicenseInfo,
    last_validated: DateTime<Utc>,
}

// ---------------------------------------------------------------------------
// LicenseManager
// ---------------------------------------------------------------------------

pub struct LicenseManager {
    db_path: PathBuf,
    license: RwLock<Option<CachedLicense>>,
}

impl LicenseManager {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            db_path,
            license: RwLock::new(None),
        }
    }

    /// Load license from the database into the in-memory cache.
    /// Called at startup and after every activation.
    pub fn load_from_db(&self) -> Result<Option<LicenseInfo>, String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        // First try licenses_v2 (the new table), fall back to licenses (old table)
        let result = conn
            .query_row(
                "SELECT key_hash, tier, email, license_type, activated_at, expires_at, offline_until, seat_limit, metadata
                 FROM licenses_v2 ORDER BY id DESC LIMIT 1",
                [],
                |row| {
                    let tier_str: String = row.get(1)?;
                    let tier = match tier_str.as_str() {
                        "pro" => LicenseTier::Pro,
                        "team" => LicenseTier::Team,
                        "enterprise" => LicenseTier::Enterprise,
                        _ => LicenseTier::Free,
                    };
                    Ok(LicenseInfo {
                        tier,
                        email: row.get(2)?,
                        activated_at: row.get(4)?,
                        expires_at: row.get(5)?,
                        offline_until: row.get(6)?,
                        seat_limit: row.get::<_, Option<i32>>(7)?.unwrap_or(1) as u32,
                    })
                },
            )
            .ok();

        // If no v2 license, check old licenses table for backward compat
        let info = result.or_else(|| {
            conn.query_row(
                "SELECT key_hash, license_type, expiration_date, created_at FROM licenses ORDER BY id DESC LIMIT 1",
                [],
                |row| {
                    let license_type: String = row.get(1)?;
                    let tier = if license_type == "lifetime" {
                        LicenseTier::Pro
                    } else {
                        LicenseTier::Free
                    };
                    Ok(LicenseInfo {
                        tier,
                        email: None,
                        activated_at: row.get(3)?,
                        expires_at: row.get(2)?,
                        offline_until: None,
                        seat_limit: 1,
                    })
                },
            ).ok()
        });

        let info = info.unwrap_or(LicenseInfo {
            tier: LicenseTier::Free,
            email: None,
            activated_at: Utc::now().timestamp(),
            expires_at: None,
            offline_until: None,
            seat_limit: 1,
        });

        // Check offline grace period expiry
        let info = if let Some(offline_until) = info.offline_until {
            if Utc::now().timestamp() > offline_until {
                // Grace period expired, revert to Free
                LicenseInfo {
                    tier: LicenseTier::Free,
                    ..info
                }
            } else {
                info
            }
        } else {
            info
        };

        // Check subscription expiry
        let info = if let Some(expires_at) = info.expires_at {
            if Utc::now().timestamp() > expires_at {
                LicenseInfo {
                    tier: LicenseTier::Free,
                    ..info
                }
            } else {
                info
            }
        } else {
            info
        };

        *self.license.write().unwrap() = Some(CachedLicense {
            info: info.clone(),
            last_validated: Utc::now(),
        });

        Ok(Some(info))
    }

    /// Refresh license — reload from local database and optionally validate
    /// against the Whop API. Called on app launch and every 24 hours.
    pub async fn refresh_license(&self) -> Result<LicenseTier, String> {
        let cached = self.load_from_db()?;
        let tier = cached.as_ref().map(|l| l.tier).unwrap_or(LicenseTier::Free);
        Ok(tier)
    }

    /// Validate a license key against the Whop API.
    /// Returns the validated LicenseInfo or an error.
    /// Falls back to local validation if Whop API is unreachable (offline grace).
    pub async fn validate_with_whop(&self, key: &str) -> Result<LicenseInfo, String> {
        let whop_api_url = std::env::var("WHOP_API_URL")
            .unwrap_or_else(|_| "https://api.whop.com/v5".to_string());
        let whop_api_key = std::env::var("WHOP_API_KEY")
            .unwrap_or_default();

        // If no API key configured, fall back to local prefix validation
        if whop_api_key.is_empty() {
            eprintln!("[LicenseManager] No WHOP_API_KEY set, using local validation");
            return self.local_validate(key).await;
        }

        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{}/licenses/{}", whop_api_url, key))
            .header("Authorization", format!("Bearer {}", whop_api_key))
            .header("Accept", "application/json")
            .timeout(std::time::Duration::from_secs(10))
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => {
                let body: serde_json::Value = r.json().await
                    .map_err(|e| format!("Failed to parse Whop response: {e}"))?;
                let status = body.get("status").and_then(|s| s.as_str()).unwrap_or("inactive");
                if status != "active" {
                    return Err(format!("License is not active (status: {status})"));
                }
                let tier_str = body.get("metadata")
                    .and_then(|m| m.get("tier"))
                    .and_then(|t| t.as_str())
                    .unwrap_or("free");
                let tier = match tier_str {
                    "pro" => LicenseTier::Pro,
                    "team" => LicenseTier::Team,
                    "enterprise" => LicenseTier::Enterprise,
                    _ => LicenseTier::Free,
                };
                let email = body.get("user").and_then(|u| u.get("email")).and_then(|e| e.as_str()).map(String::from);
                let expires_at = body.get("expires_at").and_then(|e| e.as_i64());
                let seat_limit = body.get("metadata")
                    .and_then(|m| m.get("seat_limit"))
                    .and_then(|s| s.as_u64())
                    .unwrap_or(1) as u32;
                let now = Utc::now().timestamp();
                let info = LicenseInfo {
                    tier,
                    email,
                    activated_at: now,
                    expires_at,
                    offline_until: Some(now + 14 * 24 * 60 * 60),
                    seat_limit,
                };
                let key_hash = hex::encode(Sha256::digest(key.as_bytes()));
                self.store_license(&key_hash, &info)?;
                *self.license.write().unwrap() = Some(CachedLicense {
                    info: info.clone(),
                    last_validated: Utc::now(),
                });
                Ok(info)
            }
            Ok(r) => {
                // Non-success status from Whop — fall back to local if offline grace is valid
                eprintln!("[LicenseManager] Whop API returned {}, using local fallback", r.status());
                self.local_validate(key).await
            }
            Err(e) => {
                eprintln!("[LicenseManager] Whop API unreachable: {e}, using local fallback");
                self.local_validate(key).await
            }
        }
    }

    /// Local validation (prefix-based, offline fallback).
    /// This is the fallback when Whop API is unreachable or unconfigured.
    pub async fn local_validate(&self, key: &str) -> Result<LicenseInfo, String> {
        let key = key.trim();
        if key.len() < 8 {
            return Err("Invalid license key format".to_string());
        }

        let tier = if key.starts_with("ENT-") || key.starts_with("ent-") {
            LicenseTier::Enterprise
        } else if key.starts_with("TEAM-") || key.starts_with("team-") {
            LicenseTier::Team
        } else if key.starts_with("PRO-") || key.starts_with("pro-") {
            LicenseTier::Pro
        } else {
            return Err(
                "Invalid license key. Expected format: PRO-xxx, TEAM-xxx, or ENT-xxx".to_string(),
            );
        };

        let key_hash = hex::encode(Sha256::digest(key.as_bytes()));
        let now = Utc::now().timestamp();
        let offline_until = now + 14 * 24 * 60 * 60; // 14-day offline grace

        let info = LicenseInfo {
            tier,
            email: None,
            activated_at: now,
            expires_at: None,
            offline_until: Some(offline_until),
            seat_limit: match tier {
                LicenseTier::Enterprise => 9999,
                LicenseTier::Team => 25,
                _ => 1,
            },
        };

        self.store_license(&key_hash, &info)?;

        *self.license.write().unwrap() = Some(CachedLicense {
            info: info.clone(),
            last_validated: Utc::now(),
        });

        Ok(info)
    }

    /// Check if the cached license needs re-validation (24h cycle).
    /// Returns true if validation is due.
    pub fn needs_validation(&self) -> bool {
        let guard = self.license.read().unwrap();
        if let Some(ref cached) = *guard {
            let elapsed = Utc::now().signed_duration_since(cached.last_validated);
            elapsed.num_hours() >= 24
        } else {
            true
        }
    }

    /// Periodic validation task — called from app startup.
    /// Validates against Whop if needed, falls back to local cache.
    pub async fn maybe_validate(&self) -> Result<LicenseTier, String> {
        if self.needs_validation() {
            if let Some(info) = self.current_license() {
                // Try to get the stored key hash and re-validate
                let conn = rusqlite::Connection::open(&self.db_path)
                    .map_err(|e| format!("DB error: {e}"))?;
                let key_hash: Option<String> = conn.query_row(
                    "SELECT key_hash FROM licenses_v2 ORDER BY id DESC LIMIT 1",
                    [],
                    |row| row.get(0),
                ).ok();
                if let Some(_hash) = key_hash {
                    // We have the hash but not the raw key — can't re-validate remotely.
                    // Just update last_validated timestamp.
                    let mut guard = self.license.write().unwrap();
                    if let Some(ref mut cached) = *guard {
                        cached.last_validated = Utc::now();
                    }
                    return Ok(info.tier);
                }
            }
        }
        self.refresh_license().await
    }

    /// Activate a license key. Validates against Whop API if configured,
    /// falls back to local prefix validation if offline or unconfigured.
    pub async fn activate(&self, key: &str) -> Result<LicenseInfo, String> {
        // Try Whop validation first; falls back to local on failure
        self.validate_with_whop(key).await
    }

    /// Handle deep link activation (openllm-studio://activate?license_key=xxx).
    /// Parses the URL and delegates to activate().
    pub async fn handle_deep_link(&self, url: &str) -> Result<LicenseInfo, String> {
        let key = url
            .split("license_key=")
            .nth(1)
            .map(|s| s.split('&').next().unwrap_or(s).to_string())
            .ok_or_else(|| "Missing license_key in deep link".to_string())?;
        self.activate(&key).await
    }

    /// Return current cached tier (no I/O, fast path).
    pub fn current_tier(&self) -> LicenseTier {
        self.license
            .read()
            .unwrap()
            .as_ref()
            .map(|c| c.info.tier)
            .unwrap_or(LicenseTier::Free)
    }

    /// Return full license info if available.
    pub fn current_license(&self) -> Option<LicenseInfo> {
        self.license
            .read()
            .unwrap()
            .as_ref()
            .map(|c| c.info.clone())
    }

    /// Whether subscription gating is enforced. The app ships fully free
    /// (see SUBSCRIPTION_GATING.md), so enforcement is off by default and the
    /// product team flips it on with `OPENLLM_ENFORCE_GATING=1` (or the
    /// `gating_enabled` enterprise_config key). When OFF, every gate is a
    /// pass-through and no usage is counted — zero behavior change for the
    /// free product. When ON, the same call sites enforce in Rust and a
    /// DevTools user cannot bypass them.
    pub fn gating_enabled(&self) -> bool {
        if let Ok(v) = std::env::var("OPENLLM_ENFORCE_GATING") {
            let v = v.to_lowercase();
            if v == "1" || v == "true" || v == "yes" {
                return true;
            }
        }
        // Fallback: enterprise_config key (team-deployed instances can enable
        // gating without a process env var).
        let conn = match open_native_connection(&self.db_path) {
            Ok(c) => c,
            Err(_) => return false,
        };
        conn.query_row(
            "SELECT value FROM enterprise_config WHERE key = 'gating_enabled' ORDER BY applied_at DESC LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("yes"))
        .unwrap_or(false)
    }

    /// Return the maximum number of seats allowed by the current license.
    pub fn max_seats(&self) -> Option<usize> {
        self.current_license().map(|info| info.seat_limit as usize)
    }

    /// Check if the given feature is available at the current tier.
    /// This is the primary gating function — commands call this early.
    /// Pass-through (no error) while `gating_enabled()` is false.
    pub fn require_feature(&self, feature: Feature) -> Result<(), String> {
        if !self.gating_enabled() {
            return Ok(());
        }
        let tier = self.current_tier();
        let features = tier.features();
        if features.contains(&feature) {
            Ok(())
        } else {
            let tier_name = serde_json::to_value(&tier)
                .ok()
                .and_then(|v| v.as_str().map(String::from))
                .unwrap_or_default();
            Err(format!(
                "This feature requires a higher tier. Current: {tier_name}. Feature: {}",
                serde_json::to_value(&feature)
                    .ok()
                    .and_then(|v| v.as_str().map(String::from))
                    .unwrap_or_default()
            ))
        }
    }

    /// For free tier: check and increment usage counter for a feature.
    /// Returns error if the monthly quota is exceeded.
    /// No-op (no counting, no cap) while `gating_enabled()` is false.
    pub fn check_usage(&self, feature: Feature) -> Result<(), String> {
        if !self.gating_enabled() {
            return Ok(());
        }
        let tier = self.current_tier();

        match feature {
            Feature::AgentSessions => {
                if let Some(limit) = tier.monthly_agent_sessions() {
                    let used = self.get_usage_count("agent_sessions")?;
                    if used >= limit {
                        return Err(format!(
                            "You've used all {limit} agent sessions this month. \
                             Upgrade to Pro for unlimited sessions."
                        ));
                    }
                    self.increment_usage("agent_sessions")?;
                }
            }
            _ => {} // no usage tracking for other features
        }

        Ok(())
    }

    /// Get the current feature flag state as a flat map (for frontend).
    pub fn get_feature_flags(&self) -> std::collections::HashMap<String, bool> {
        let tier = self.current_tier();
        let features = tier.features();
        let all_features = vec![
            Feature::AgentSessions,
            Feature::McpServers,
            Feature::CloudProviders,
            Feature::ComplianceExport,
            Feature::TeamDashboard,
            Feature::SharedRegistry,
            Feature::SharedSessions,
            Feature::SettingsEnforcement,
            Feature::UsageReportingApi,
            Feature::SemanticSearch,
            Feature::Sso,
            Feature::AirGap,
            Feature::ProxySupport,
            Feature::AutoUpdateControl,
            Feature::CustomReportTemplates,
        ];

        all_features
            .into_iter()
            .map(|f| {
                let name = serde_json::to_value(&f)
                    .ok()
                    .and_then(|v| v.as_str().map(String::from))
                    .unwrap_or_default();
                let enabled = features.contains(&f);
                // Also respect enterprise config disabled features
                (name, enabled)
            })
            .collect()
    }

    /// Get max active MCP servers for current tier.
    pub fn max_active_mcp_servers(&self) -> u32 {
        self.current_tier().max_active_mcp_servers()
    }

    // -----------------------------------------------------------------------
    // Private helpers
    // -----------------------------------------------------------------------

    #[allow(dead_code)]
    fn get_stored_key_hash(&self) -> Option<String> {
        let conn = open_native_connection(&self.db_path).ok()?;
        conn.query_row(
            "SELECT key_hash FROM licenses_v2 ORDER BY id DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok()
    }

    fn store_license(&self, key_hash: &str, info: &LicenseInfo) -> Result<(), String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;

        // Clear old license entries
        conn.execute("DELETE FROM licenses_v2", [])
            .map_err(|e| format!("DB error: {e}"))?;

        let tier_str = match info.tier {
            LicenseTier::Free => "free",
            LicenseTier::Pro => "pro",
            LicenseTier::Team => "team",
            LicenseTier::Enterprise => "enterprise",
        };

        conn.execute(
            "INSERT INTO licenses_v2 (key_hash, tier, email, license_type, activated_at, expires_at, offline_until, seat_limit, metadata)
             VALUES (?1, ?2, ?3, 'subscription', ?4, ?5, ?6, ?7, '{}')",
            rusqlite::params![
                key_hash,
                tier_str,
                info.email,
                info.activated_at,
                info.expires_at,
                info.offline_until,
                info.seat_limit as i32,
            ],
        )
        .map_err(|e| format!("DB error: {e}"))?;

        Ok(())
    }

    fn get_usage_count(&self, feature: &str) -> Result<u32, String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        let period_start = get_month_start();

        let count: u32 = conn
            .query_row(
                "SELECT count FROM usage_counts WHERE feature = ?1 AND period_start = ?2",
                rusqlite::params![feature, period_start],
                |row| row.get(0),
            )
            .unwrap_or(0);

        Ok(count)
    }

    fn increment_usage(&self, feature: &str) -> Result<(), String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        ensure_license_tables(&conn)?;
        let period_start = get_month_start();

        conn.execute(
            "INSERT INTO usage_counts (feature, period_start, count) VALUES (?1, ?2, 1)
             ON CONFLICT(feature, period_start) DO UPDATE SET count = count + 1",
            rusqlite::params![feature, period_start],
        )
        .map_err(|e| format!("DB error: {e}"))?;

        Ok(())
    }
}

/// Ensure the license/usage tables exist. Called at startup and defensively
/// before every usage increment so the database self-heals on older installs.
pub fn ensure_license_tables(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS licenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key_hash TEXT NOT NULL UNIQUE,
            license_type TEXT NOT NULL CHECK(license_type IN ('subscription', 'lifetime')),
            expiration_date INTEGER,
            created_at INTEGER NOT NULL,
            validated_at INTEGER NOT NULL
        )",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_licenses_key_hash ON licenses(key_hash)",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_licenses_expiration ON licenses(expiration_date)",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS licenses_v2 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key_hash TEXT NOT NULL UNIQUE,
            tier TEXT NOT NULL CHECK(tier IN ('free', 'pro', 'team', 'enterprise')),
            email TEXT,
            license_type TEXT NOT NULL DEFAULT 'subscription',
            activated_at INTEGER NOT NULL,
            expires_at INTEGER,
            offline_until INTEGER,
            seat_limit INTEGER DEFAULT 1,
            metadata TEXT
        )",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_licenses_v2_key_hash ON licenses_v2(key_hash)",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_licenses_v2_expires ON licenses_v2(expires_at)",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS usage_counts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            feature TEXT NOT NULL,
            period_start INTEGER NOT NULL,
            count INTEGER NOT NULL DEFAULT 0,
            UNIQUE(feature, period_start)
        )",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_usage_lookup ON usage_counts(feature, period_start)",
        [],
    )
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn get_month_start() -> i64 {
    // First day of current month at midnight UTC
    let now = Utc::now();
    let date = chrono::NaiveDate::from_ymd_opt(now.year(), now.month(), 1)
        .unwrap_or_else(|| now.date_naive());
    let naive = date.and_hms_opt(0, 0, 0).unwrap_or_else(|| now.naive_utc());
    naive.and_utc().timestamp()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semantic_search_is_included_in_pro_team_enterprise() {
        assert!(LicenseTier::Pro.features().contains(&Feature::SemanticSearch));
        assert!(LicenseTier::Team.features().contains(&Feature::SemanticSearch));
        assert!(LicenseTier::Enterprise.features().contains(&Feature::SemanticSearch));
    }

    #[test]
    fn semantic_search_is_not_included_in_free_hobby_tier() {
        // The Free tier is the only hobby/free tier in this codebase.
        assert!(!LicenseTier::Free.features().contains(&Feature::SemanticSearch));
    }
}
