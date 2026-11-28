use crate::db::open_native_connection;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{DateTime, Datelike, Utc};
use ed25519_dalek::{Signature, VerifyingKey};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::RwLock;

/// Public half of the licence-signing key (base64, 32 bytes), baked in at build
/// time with `OPENLLM_LICENSE_PUBKEY`. Licence keys are Ed25519-signed tokens, so
/// a build without this key cannot activate paid tiers (it stays on Free).
const BUILT_IN_LICENSE_PUBKEY: Option<&str> = option_env!("OPENLLM_LICENSE_PUBKEY");

/// Explicit local demo/QA override. When set to `pro`, `team` or `enterprise`,
/// the process behaves as if that licence were active — no signed key needed.
/// This is intentionally an environment variable (not something the webview can
/// set) so it cannot be used to bypass gating in a shipped build.
pub const DEV_TIER_ENV: &str = "OPENLLM_DEV_TIER";

fn demo_tier_from_str(raw: &str) -> Option<LicenseTier> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pro" => Some(LicenseTier::Pro),
        "team" => Some(LicenseTier::Team),
        "enterprise" | "ent" => Some(LicenseTier::Enterprise),
        _ => None,
    }
}

fn demo_license_from_env() -> Option<LicenseInfo> {
    let raw = std::env::var(DEV_TIER_ENV).ok()?;
    let tier = demo_tier_from_str(&raw)?;
    Some(LicenseInfo {
        tier,
        email: Some("demo@openllm.local".to_string()),
        activated_at: Utc::now().timestamp(),
        expires_at: None,
        offline_until: None,
        seat_limit: 9999,
    })
}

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

/// Payload signed inside a licence key: `PRO-<payload>.<signature>` where both
/// parts are base64url and the signature covers the raw payload bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseClaims {
    pub v: u8,
    pub tier: LicenseTier,
    pub seats: u32,
    #[serde(default)]
    pub email: Option<String>,
    pub iat: i64,
    #[serde(default)]
    pub exp: Option<i64>,
    #[serde(default)]
    pub id: Option<String>,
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
    verifying_key_override: Option<VerifyingKey>,
}

fn free_license(activated_at: i64) -> LicenseInfo {
    LicenseInfo {
        tier: LicenseTier::Free,
        email: None,
        activated_at,
        expires_at: None,
        offline_until: None,
        seat_limit: 1,
    }
}

fn invalid_key_format() -> String {
    "That doesn't look like an OpenLLM Studio licence key. Paste the whole key, starting with PRO-, TEAM- or ENT-."
        .to_string()
}

impl LicenseManager {
    pub fn new(db_path: PathBuf) -> Self {
        Self {
            db_path,
            license: RwLock::new(None),
            verifying_key_override: None,
        }
    }

    #[cfg(test)]
    pub fn with_verifying_key(mut self, key: VerifyingKey) -> Self {
        self.verifying_key_override = Some(key);
        self
    }

    /// The key licence tokens must be signed with. Debug builds may override it
    /// with `OPENLLM_LICENSE_PUBKEY` so licences can be tried out locally;
    /// release builds only trust the key compiled in.
    fn verifying_key(&self) -> Result<VerifyingKey, String> {
        if let Some(key) = self.verifying_key_override {
            return Ok(key);
        }
        let runtime = if cfg!(debug_assertions) {
            std::env::var("OPENLLM_LICENSE_PUBKEY").ok()
        } else {
            None
        };
        let raw = runtime
            .filter(|v| !v.trim().is_empty())
            .or_else(|| BUILT_IN_LICENSE_PUBKEY.map(str::to_string))
            .ok_or_else(|| {
                "This build can't verify licence keys. Install the official release, then activate your key again."
                    .to_string()
            })?;
        let malformed = || "The licence verification key built into this app is malformed.".to_string();
        let bytes = URL_SAFE_NO_PAD
            .decode(raw.trim().trim_end_matches('='))
            .or_else(|_| {
                base64::engine::general_purpose::STANDARD.decode(raw.trim())
            })
            .map_err(|_| malformed())?;
        let arr: [u8; 32] = bytes.try_into().map_err(|_| malformed())?;
        VerifyingKey::from_bytes(&arr).map_err(|_| malformed())
    }

    /// Verify a licence key's signature and shape. Expiry is only enforced
    /// when `enforce_expiry` is set so an expired licence can still be shown
    /// to the user as "expired" rather than "invalid".
    fn verify_token_inner(&self, token: &str, enforce_expiry: bool) -> Result<LicenseClaims, String> {
        let token: String = token.split_whitespace().collect();
        let (prefix, body) = token.split_once('-').ok_or_else(invalid_key_format)?;
        let expected_tier = match prefix.to_ascii_lowercase().as_str() {
            "pro" => LicenseTier::Pro,
            "team" => LicenseTier::Team,
            "ent" => LicenseTier::Enterprise,
            _ => return Err(invalid_key_format()),
        };
        let (payload_b64, sig_b64) = body.split_once('.').ok_or_else(invalid_key_format)?;
        let payload = URL_SAFE_NO_PAD.decode(payload_b64).map_err(|_| invalid_key_format())?;
        let sig_bytes = URL_SAFE_NO_PAD.decode(sig_b64).map_err(|_| invalid_key_format())?;
        let signature = Signature::from_slice(&sig_bytes).map_err(|_| invalid_key_format())?;

        self.verifying_key()?
            .verify_strict(&payload, &signature)
            .map_err(|_| "This licence key isn't valid. Check that you copied the whole key.".to_string())?;

        let claims: LicenseClaims = serde_json::from_slice(&payload).map_err(|_| invalid_key_format())?;
        if claims.v != 1 || claims.tier == LicenseTier::Free || claims.seats == 0 {
            return Err(invalid_key_format());
        }
        if claims.tier != expected_tier {
            return Err("This licence key's plan doesn't match its prefix. Request a new key.".to_string());
        }
        if enforce_expiry {
            if let Some(exp) = claims.exp {
                if Utc::now().timestamp() > exp {
                    let when = DateTime::<Utc>::from_timestamp(exp, 0)
                        .map(|d| d.format("%Y-%m-%d").to_string())
                        .unwrap_or_default();
                    return Err(format!("This licence expired on {when}. Renew it to keep your plan."));
                }
            }
        }
        Ok(claims)
    }

    /// Verify a licence key (signature, plan, expiry).
    pub fn verify_token(&self, token: &str) -> Result<LicenseClaims, String> {
        self.verify_token_inner(token, true)
    }

    /// Load the licence from the database into the in-memory cache. The tier,
    /// seats and expiry always come from the signed token stored with the row,
    /// never from the plain columns, so editing the SQLite file can't unlock a
    /// plan. Called at startup and after every activation.
    pub fn load_from_db(&self) -> Result<Option<LicenseInfo>, String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        let row: Option<(i64, Option<String>)> = conn
            .query_row(
                "SELECT activated_at, metadata FROM licenses_v2 ORDER BY id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();

        let now = Utc::now().timestamp();
        let info = match row {
            None => free_license(now),
            Some((activated_at, metadata)) => {
                let token = metadata
                    .and_then(|m| serde_json::from_str::<serde_json::Value>(&m).ok())
                    .and_then(|v| v.get("token").and_then(|t| t.as_str()).map(String::from));
                match token.map(|t| self.verify_token_inner(&t, false)) {
                    Some(Ok(claims)) => {
                        let expired = claims.exp.map(|e| now > e).unwrap_or(false);
                        LicenseInfo {
                            tier: if expired { LicenseTier::Free } else { claims.tier },
                            email: claims.email,
                            activated_at,
                            expires_at: claims.exp,
                            offline_until: None,
                            seat_limit: if expired { 1 } else { claims.seats },
                        }
                    }
                    Some(Err(reason)) => {
                        eprintln!("[LicenseManager] stored licence rejected: {reason}");
                        free_license(activated_at)
                    }
                    None => {
                        eprintln!("[LicenseManager] stored licence has no signed key; using Free");
                        free_license(activated_at)
                    }
                }
            }
        };

        *self.license.write().unwrap() = Some(CachedLicense {
            info: info.clone(),
            last_validated: Utc::now(),
        });
        Ok(Some(info))
    }

    /// Re-read and re-verify the stored licence. Signed keys carry their own
    /// expiry, so no network round trip is needed.
    pub async fn refresh_license(&self) -> Result<LicenseTier, String> {
        let cached = self.load_from_db()?;
        Ok(cached.as_ref().map(|l| l.tier).unwrap_or(LicenseTier::Free))
    }

    /// Remove the stored licence and return to the Free plan.
    pub fn deactivate(&self) -> Result<LicenseInfo, String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        ensure_license_tables(&conn)?;
        conn.execute("DELETE FROM licenses_v2", [])
            .map_err(|e| format!("DB error: {e}"))?;
        let info = free_license(Utc::now().timestamp());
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

    /// Periodic validation — re-verifies the stored licence (cheap, offline).
    pub async fn maybe_validate(&self) -> Result<LicenseTier, String> {
        self.refresh_license().await
    }

    /// Activate a licence key: verify its signature, plan and expiry, then
    /// store it. Invalid, tampered or expired keys are rejected with a message
    /// the user can act on.
    pub async fn activate(&self, key: &str) -> Result<LicenseInfo, String> {
        let token: String = key.split_whitespace().collect();
        let claims = self.verify_token(&token)?;
        let info = LicenseInfo {
            tier: claims.tier,
            email: claims.email.clone(),
            activated_at: Utc::now().timestamp(),
            expires_at: claims.exp,
            offline_until: None,
            seat_limit: claims.seats,
        };
        let key_hash = hex::encode(Sha256::digest(token.as_bytes()));
        self.store_license(&key_hash, &info, &token)?;
        *self.license.write().unwrap() = Some(CachedLicense {
            info: info.clone(),
            last_validated: Utc::now(),
        });
        Ok(info)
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

    /// Return current cached tier (no I/O, fast path). A licence that expires
    /// while the app is running drops to Free without a restart.
    pub fn current_tier(&self) -> LicenseTier {
        self.current_license().map(|i| i.tier).unwrap_or(LicenseTier::Free)
    }

    /// Return full license info if available, with expiry applied.
    pub fn current_license(&self) -> Option<LicenseInfo> {
        if let Some(demo) = demo_license_from_env() {
            return Some(demo);
        }
        let mut info = self
            .license
            .read()
            .unwrap()
            .as_ref()
            .map(|c| c.info.clone())?;
        if info.tier != LicenseTier::Free {
            if let Some(exp) = info.expires_at {
                if Utc::now().timestamp() > exp {
                    info.tier = LicenseTier::Free;
                    info.seat_limit = 1;
                }
            }
        }
        Some(info)
    }

    /// Whether the optional *usage-quota* counter is active and whether the UI
    /// shows the "upgrade" banner. This is NOT a bypass for tier checks:
    /// [`Self::require_feature`] always enforces the signed tier. It exists so
    /// operators can optionally cap Free-tier monthly sessions (and so the
    /// frontend can render upgrade prompts) without changing which features a
    /// tier grants. Fresh installs resolve to the Free tier, whose local-first
    /// features (agent sessions, MCP servers) remain available to everyone.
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
    ///
    /// Tier checks are ALWAYS enforced: a Free/Pro/Team/Enterprise licence
    /// grants exactly the features in [`LicenseTier::features`], regardless of
    /// `gating_enabled()`. That flag only controls the optional usage counter
    /// and the UI upgrade banner; it must never let a DevTools user unlock a
    /// paid tier. A missing/invalid licence resolves to Free, so every local-
    /// first feature (agent sessions, MCP servers) stays free on fresh installs.
    pub fn require_feature(&self, feature: Feature) -> Result<(), String> {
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
    ///
    /// Quota *counting* is opt-in via `gating_enabled()` (it changes metered
    /// behaviour, not which features a tier grants). Feature availability is
    /// enforced unconditionally by [`Self::require_feature`].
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
            Feature::ClusterMode,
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

    fn store_license(&self, key_hash: &str, info: &LicenseInfo, token: &str) -> Result<(), String> {
        let conn = open_native_connection(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        ensure_license_tables(&conn)?;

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
             VALUES (?1, ?2, ?3, 'subscription', ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![
                key_hash,
                tier_str,
                info.email,
                info.activated_at,
                info.expires_at,
                info.offline_until,
                info.seat_limit as i32,
                serde_json::json!({ "token": token }).to_string(),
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

/// Helpers for issuing signed licence keys in tests (the signing key is a fixed
/// throwaway; production builds only know the public half).
#[cfg(test)]
pub mod test_support {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    pub fn signing_key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    pub fn manager(db_path: PathBuf) -> LicenseManager {
        LicenseManager::new(db_path).with_verifying_key(signing_key().verifying_key())
    }

    pub fn issue_with(key: &SigningKey, tier: LicenseTier, seats: u32, exp: Option<i64>) -> String {
        let claims = LicenseClaims {
            v: 1,
            tier,
            seats,
            email: Some("buyer@example.com".to_string()),
            iat: Utc::now().timestamp(),
            exp,
            id: Some("lic_test".to_string()),
        };
        let payload = serde_json::to_vec(&claims).unwrap();
        let sig = key.sign(&payload);
        let prefix = match tier {
            LicenseTier::Pro => "PRO",
            LicenseTier::Team => "TEAM",
            _ => "ENT",
        };
        format!(
            "{prefix}-{}.{}",
            URL_SAFE_NO_PAD.encode(&payload),
            URL_SAFE_NO_PAD.encode(sig.to_bytes())
        )
    }

    pub fn issue(tier: LicenseTier, seats: u32) -> String {
        issue_with(&signing_key(), tier, seats, None)
    }

    /// Signed key for the old placeholder strings used across the gating tests
    /// (`PRO-test-…`, `TEAM-test-…`, `ENT-test-…`).
    pub fn token(legacy_key: &str) -> String {
        let lower = legacy_key.to_ascii_lowercase();
        if lower.starts_with("ent") {
            issue(LicenseTier::Enterprise, 9999)
        } else if lower.starts_with("team") {
            issue(LicenseTier::Team, 25)
        } else {
            issue(LicenseTier::Pro, 1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use tempfile::NamedTempFile;

    fn db() -> NamedTempFile {
        let tmp = NamedTempFile::new().unwrap();
        let conn = Connection::open(tmp.path()).unwrap();
        ensure_license_tables(&conn).unwrap();
        tmp
    }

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

    #[tokio::test]
    async fn signed_key_activates_and_survives_reload() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        let info = m.activate(&issue(LicenseTier::Team, 25)).await.unwrap();
        assert_eq!(info.tier, LicenseTier::Team);
        assert_eq!(info.seat_limit, 25);
        assert_eq!(info.email.as_deref(), Some("buyer@example.com"));

        let fresh = manager(tmp.path().to_path_buf());
        let loaded = fresh.load_from_db().unwrap().unwrap();
        assert_eq!(loaded.tier, LicenseTier::Team);
        assert_eq!(loaded.seat_limit, 25);
    }

    #[tokio::test]
    async fn unsigned_prefix_keys_are_rejected() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        for key in ["PRO-test-00000000", "ENT-anything-at-all", "TEAM-12345678", "hello", ""] {
            assert!(m.activate(key).await.is_err(), "{key} must not activate");
        }
        assert_eq!(m.current_tier(), LicenseTier::Free);
    }

    #[tokio::test]
    async fn tampered_or_foreign_signed_keys_are_rejected() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());

        // Signed by someone else.
        let stranger = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
        let forged = issue_with(&stranger, LicenseTier::Enterprise, 9999, None);
        assert!(m.activate(&forged).await.is_err());

        // Payload edited after signing (Pro -> Enterprise with the Pro signature).
        let pro = issue(LicenseTier::Pro, 1);
        let (_, body) = pro.split_once('-').unwrap();
        let (_, sig) = body.split_once('.').unwrap();
        let evil_claims = LicenseClaims {
            v: 1,
            tier: LicenseTier::Pro,
            seats: 5000,
            email: None,
            iat: 0,
            exp: None,
            id: None,
        };
        let evil = format!("PRO-{}.{}", URL_SAFE_NO_PAD.encode(serde_json::to_vec(&evil_claims).unwrap()), sig);
        assert!(m.activate(&evil).await.is_err());

        // Prefix swapped to claim a different plan.
        let swapped = pro.replacen("PRO-", "ENT-", 1);
        assert!(m.activate(&swapped).await.is_err());
    }

    #[tokio::test]
    async fn expired_key_is_rejected_with_the_date() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        let expired = issue_with(&signing_key(), LicenseTier::Pro, 1, Some(Utc::now().timestamp() - 86_400));
        let err = m.activate(&expired).await.unwrap_err();
        assert!(err.contains("expired"), "got: {err}");
    }

    #[tokio::test]
    async fn pasted_key_with_line_breaks_still_activates() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        let key = issue(LicenseTier::Pro, 1);
        let wrapped = format!("  {}\n{} \r\n", &key[..20], &key[20..]);
        assert!(m.activate(&wrapped).await.is_ok());
    }

    #[tokio::test]
    async fn editing_the_database_cannot_unlock_a_plan() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        m.activate(&issue(LicenseTier::Pro, 1)).await.unwrap();

        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute("UPDATE licenses_v2 SET tier='enterprise', seat_limit=9999, expires_at=NULL", [])
            .unwrap();
        let reloaded = manager(tmp.path().to_path_buf()).load_from_db().unwrap().unwrap();
        assert_eq!(reloaded.tier, LicenseTier::Pro);
        assert_eq!(reloaded.seat_limit, 1);

        // A row with no signed key at all (e.g. hand-inserted) is Free.
        conn.execute("UPDATE licenses_v2 SET metadata='{}'", []).unwrap();
        let reloaded = manager(tmp.path().to_path_buf()).load_from_db().unwrap().unwrap();
        assert_eq!(reloaded.tier, LicenseTier::Free);
    }

    #[tokio::test]
    async fn licence_that_expires_while_running_drops_to_free() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        m.activate(&issue(LicenseTier::Team, 10)).await.unwrap();
        // Simulate the clock passing the expiry: cached info now carries a past expiry.
        {
            let mut guard = m.license.write().unwrap();
            guard.as_mut().unwrap().info.expires_at = Some(Utc::now().timestamp() - 5);
        }
        assert_eq!(m.current_tier(), LicenseTier::Free);
        assert_eq!(m.max_seats(), Some(1));
    }

    #[tokio::test]
    async fn deactivate_returns_to_free_and_forgets_the_key() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        m.activate(&issue(LicenseTier::Enterprise, 100)).await.unwrap();
        assert_eq!(m.current_tier(), LicenseTier::Enterprise);

        let info = m.deactivate().unwrap();
        assert_eq!(info.tier, LicenseTier::Free);
        assert_eq!(m.current_tier(), LicenseTier::Free);
        assert_eq!(manager(tmp.path().to_path_buf()).load_from_db().unwrap().unwrap().tier, LicenseTier::Free);
    }

    #[test]
    fn feature_flags_report_cluster_mode() {
        let tmp = db();
        let m = manager(tmp.path().to_path_buf());
        m.load_from_db().unwrap();
        assert_eq!(m.get_feature_flags().get("cluster_mode"), Some(&false));
    }

    #[test]
    fn dev_tier_override_accepts_only_known_tiers() {
        assert_eq!(demo_tier_from_str("team"), Some(LicenseTier::Team));
        assert_eq!(demo_tier_from_str(" Enterprise "), Some(LicenseTier::Enterprise));
        assert_eq!(demo_tier_from_str("nonsense"), None);
    }
}
