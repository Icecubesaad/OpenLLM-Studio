use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::RwLock;
use std::collections::HashMap;

/// SSO provider configuration stored in enterprise_config.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SsoConfig {
    pub provider_type: String, // "oidc" or "saml"
    pub provider_name: String, // "Okta", "Azure AD", "Google Workspace", etc.
    pub issuer_url: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub redirect_uri: String,
    pub scopes: Vec<String>,
    /// Map SSO groups to OpenLLM Studio license tiers.
    pub group_tier_mapping: HashMap<String, String>,
    /// Whether to require SSO (block all access without valid SSO session).
    pub enforce_sso: bool,
}

/// OIDC discovery document fields we need.
#[derive(Debug, Deserialize)]
struct OidcDiscovery {
    authorization_endpoint: String,
    token_endpoint: String,
    userinfo_endpoint: String,
    jwks_uri: String,
}

/// OIDC token exchange response.
#[derive(Debug, Deserialize)]
struct OidcTokenResponse {
    access_token: String,
    id_token: String,
    refresh_token: Option<String>,
    expires_in: i64,
}

/// OIDC userinfo response.
#[derive(Debug, Deserialize)]
pub struct OidcUserInfo {
    pub sub: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub groups: Option<Vec<String>>,
}

/// SAML assertion fields we care about.
#[derive(Debug, Deserialize, Serialize)]
pub struct SamlAssertion {
    pub name_id: String,
    pub email: Option<String>,
    pub groups: Vec<String>,
    pub session_index: Option<String>,
    pub not_on_or_after: Option<i64>,
}

/// Cached SSO session for offline use (up to 14 days).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SsoSession {
    pub user_id: String,
    pub email: Option<String>,
    pub groups: Vec<String>,
    pub resolved_tier: String,
    pub token: String,
    pub expires_at: i64,
    pub provider_name: String,
}

pub struct SsoManager {
    config: RwLock<Option<SsoConfig>>,
    session: RwLock<Option<SsoSession>>,
    db_path: std::path::PathBuf,
}

impl SsoManager {
    pub fn new(db_path: std::path::PathBuf) -> Self {
        // Load cached session from DB on startup
        let session = Self::load_session_from_db(&db_path).ok().flatten();
        Self {
            config: RwLock::new(None),
            session: RwLock::new(session),
            db_path,
        }
    }

    /// Configure the SSO provider.
    pub fn set_config(&self, config: SsoConfig) {
        *self.config.write().unwrap() = Some(config);
    }

    /// Get the current SSO configuration.
    pub fn get_config(&self) -> Option<SsoConfig> {
        self.config.read().unwrap().clone()
    }

    /// Check if SSO is enabled.
    pub fn is_enabled(&self) -> bool {
        self.config.read().unwrap().is_some()
    }

    /// Check if there's a valid cached session (for offline use).
    pub fn has_valid_session(&self) -> bool {
        if let Some(session) = self.session.read().unwrap().as_ref() {
            let now = chrono::Utc::now().timestamp();
            // Session is valid for up to 14 days offline
            let offline_limit = 14 * 24 * 60 * 60;
            if now < session.expires_at + offline_limit {
                return true;
            }
        }
        false
    }

    /// Get the current session.
    pub fn current_session(&self) -> Option<SsoSession> {
        self.session.read().unwrap().clone()
    }

    /// Begin OIDC authentication by building the authorization URL.
    pub fn begin_oidc_auth(&self, state: &str) -> Result<String, String> {
        let config = self.config.read().unwrap().clone()
            .ok_or("SSO not configured")?;
        if config.provider_type != "oidc" {
            return Err("Provider type is not OIDC".to_string());
        }
        // Discover endpoints from .well-known/openid-configuration
        let discovery_url = format!("{}/.well-known/openid-configuration", config.issuer_url);
        let client = reqwest::blocking::Client::new();
        let discovery: OidcDiscovery = client.get(&discovery_url).send()
            .map_err(|e| format!("OIDC discovery failed: {e}"))?
            .json().map_err(|e| format!("OIDC discovery parse error: {e}"))?;

        let scopes = config.scopes.join(" ");
        let auth_url = format!(
            "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}",
            discovery.authorization_endpoint,
            urlencoding::encode(&config.client_id),
            urlencoding::encode(&config.redirect_uri),
            urlencoding::encode(&scopes),
            urlencoding::encode(state),
        );
        Ok(auth_url)
    }

    /// Complete OIDC authentication with the callback code.
    pub async fn complete_oidc_auth(&self, code: &str) -> Result<SsoSession, String> {
        let config = self.config.read().unwrap().clone()
            .ok_or("SSO not configured")?;
        let discovery_url = format!("{}/.well-known/openid-configuration", config.issuer_url);
        let client = reqwest::Client::new();
        let discovery: OidcDiscovery = client.get(&discovery_url).send().await
            .map_err(|e| format!("OIDC discovery failed: {e}"))?
            .json().await.map_err(|e| format!("OIDC discovery parse error: {e}"))?;

        // Exchange code for tokens
        let mut form = vec![
            ("grant_type", "authorization_code".to_string()),
            ("code", code.to_string()),
            ("redirect_uri", config.redirect_uri.clone()),
            ("client_id", config.client_id.clone()),
        ];
        if let Some(ref secret) = config.client_secret {
            form.push(("client_secret", secret.clone()));
        }
        let token_resp: OidcTokenResponse = client.post(&discovery.token_endpoint)
            .form(&form).send().await
            .map_err(|e| format!("Token exchange failed: {e}"))?
            .json().await.map_err(|e| format!("Token parse error: {e}"))?;

        // Fetch userinfo
        let userinfo: OidcUserInfo = client.get(&discovery.userinfo_endpoint)
            .bearer_auth(&token_resp.access_token).send().await
            .map_err(|e| format!("Userinfo failed: {e}"))?
            .json().await.map_err(|e| format!("Userinfo parse error: {e}"))?;

        let groups = userinfo.groups.clone().unwrap_or_default();
        let resolved_tier = self.resolve_tier(&groups, &config.group_tier_mapping);
        let now = chrono::Utc::now().timestamp();
        let session = SsoSession {
            user_id: userinfo.sub,
            email: userinfo.email,
            groups,
            resolved_tier,
            token: token_resp.access_token,
            expires_at: now + token_resp.expires_in,
            provider_name: config.provider_name,
        };
        self.store_session(&session)?;
        *self.session.write().unwrap() = Some(session.clone());
        Ok(session)
    }

    /// Process a SAML assertion (from the IdP's redirect POST).
    pub fn process_saml_assertion(&self, saml_response_b64: &str) -> Result<SsoSession, String> {
        let config = self.config.read().unwrap().clone()
            .ok_or("SSO not configured")?;
        let xml_bytes = base64_decode(saml_response_b64)?;
        let assertion = parse_saml_assertion(&xml_bytes)?;
        let resolved_tier = self.resolve_tier(&assertion.groups, &config.group_tier_mapping);
        let now = chrono::Utc::now().timestamp();
        let session = SsoSession {
            user_id: assertion.name_id,
            email: assertion.email,
            groups: assertion.groups,
            resolved_tier,
            token: saml_response_b64.to_string(),
            expires_at: assertion.not_on_or_after.unwrap_or(now + 8 * 3600),
            provider_name: config.provider_name,
        };
        self.store_session(&session)?;
        *self.session.write().unwrap() = Some(session.clone());
        Ok(session)
    }

    /// Map SSO groups to a license tier using the configured mapping.
    fn resolve_tier(&self, groups: &[String], mapping: &HashMap<String, String>) -> String {
        for group in groups {
            if let Some(tier) = mapping.get(group) {
                return tier.clone();
            }
        }
        "free".to_string() // default fallback
    }

    /// Sign out and clear the session.
    pub fn sign_out(&self) -> Result<(), String> {
        let conn = Connection::open(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        conn.execute("DELETE FROM sso_sessions", []).map_err(|e| format!("DB error: {e}"))?;
        *self.session.write().unwrap() = None;
        Ok(())
    }

    fn store_session(&self, session: &SsoSession) -> Result<(), String> {
        let conn = Connection::open(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS sso_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL,
                email TEXT,
                groups_json TEXT NOT NULL,
                resolved_tier TEXT NOT NULL,
                token TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                provider_name TEXT NOT NULL,
                created_at TEXT NOT NULL
            );"
        ).map_err(|e| format!("DB error: {e}"))?;
        let groups_json = serde_json::to_string(&session.groups).unwrap_or_else(|_| "[]".to_string());
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO sso_sessions (user_id, email, groups_json, resolved_tier, token, expires_at, provider_name, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![session.user_id, session.email, groups_json, session.resolved_tier, session.token, session.expires_at, session.provider_name, now],
        ).map_err(|e| format!("DB error: {e}"))?;
        Ok(())
    }

    fn load_session_from_db(db_path: &Path) -> Result<Option<SsoSession>, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        let _ = conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS sso_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL,
                email TEXT,
                groups_json TEXT NOT NULL,
                resolved_tier TEXT NOT NULL,
                token TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                provider_name TEXT NOT NULL,
                created_at TEXT NOT NULL
            );"
        );
        let result = conn.query_row(
            "SELECT user_id, email, groups_json, resolved_tier, token, expires_at, provider_name FROM sso_sessions ORDER BY id DESC LIMIT 1",
            [],
            |row| {
                let groups_json: String = row.get(2)?;
                let groups: Vec<String> = serde_json::from_str(&groups_json).unwrap_or_default();
                Ok(SsoSession {
                    user_id: row.get(0)?,
                    email: row.get(1)?,
                    groups,
                    resolved_tier: row.get(3)?,
                    token: row.get(4)?,
                    expires_at: row.get(5)?,
                    provider_name: row.get(6)?,
                })
            }
        );
        Ok(result.ok())
    }
}

/// Minimal base64 decode for SAML response.
fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    // URL-safe base64 → standard base64
    let cleaned: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    let standard = cleaned.replace('-', "+").replace('_', "/");
    let padded = format!("{}{}", standard, "=".repeat((4 - standard.len() % 4) % 4));
    base64_decode_standard(&padded)
}

fn base64_decode_standard(input: &str) -> Result<Vec<u8>, String> {
    // Simple base64 decode using the alphabet
    let chars: Vec<char> = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".chars().collect();
    let lookup: std::collections::HashMap<char, u8> = chars.iter().enumerate().map(|(i, c)| (*c, i as u8)).collect();
    let bytes = input.as_bytes();
    let mut out = Vec::new();
    let mut buffer: u32 = 0;
    let mut bits = 0;
    for &b in bytes {
        let c = b as char;
        if c == '=' { break; }
        let val = lookup.get(&c).ok_or_else(|| format!("Invalid base64 char: {c}"))?;
        buffer = (buffer << 6) | (*val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

/// Minimal SAML assertion parser — extracts NameID, email, groups, and NotOnOrAfter.
fn parse_saml_assertion(xml_bytes: &[u8]) -> Result<SamlAssertion, String> {
    let xml = String::from_utf8_lossy(xml_bytes).to_string();
    let name_id = extract_xml_value(&xml, "NameID").unwrap_or_default();
    let email = extract_xml_value(&xml, "AttributeValue")
        .or_else(|| extract_xml_value(&xml, "email"));
    let groups = extract_xml_values(&xml, "AttributeValue")
        .into_iter()
        .filter(|v| !v.is_empty() && v != &name_id && v != &email.clone().unwrap_or_default())
        .collect();
    let not_on_or_after = extract_xml_value(&xml, "NotOnOrAfter")
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
        .map(|dt| dt.timestamp());
    Ok(SamlAssertion { name_id, email, groups, session_index: None, not_on_or_after })
}

fn extract_xml_value(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)?;
    let content_start = xml[start..].find('>')? + start + 1;
    let end = xml[content_start..].find(&close)? + content_start;
    Some(xml[content_start..end].to_string())
}

fn extract_xml_values(xml: &str, tag: &str) -> Vec<String> {
    let mut values = Vec::new();
    let mut search_from = 0;
    let open = format!("<{}", tag);
    let close = format!("</{}>", tag);
    while let Some(start) = xml[search_from..].find(&open) {
        let abs_start = search_from + start;
        if let Some(content_offset) = xml[abs_start..].find('>') {
            let content_start = abs_start + content_offset + 1;
            if let Some(end_offset) = xml[content_start..].find(&close) {
                let value = xml[content_start..content_start + end_offset].to_string();
                values.push(value);
                search_from = content_start + end_offset + close.len();
                continue;
            }
        }
        break;
    }
    values
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

/// Configure the SSO provider.
#[tauri::command]
pub fn configure_sso(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    config: SsoConfig,
) -> Result<(), String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    sso.set_config(config);
    Ok(())
}

/// Get the current SSO configuration.
#[tauri::command]
pub fn get_sso_config(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<Option<SsoConfig>, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    Ok(sso.get_config())
}

/// Check whether SSO is enabled.
#[tauri::command]
pub fn is_sso_enabled(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<bool, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    Ok(sso.is_enabled())
}

/// Begin OIDC authentication and return the authorization URL.
#[tauri::command]
pub fn begin_oidc_auth(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    state: String,
) -> Result<String, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    sso.begin_oidc_auth(&state)
}

/// Complete OIDC authentication with the callback code.
#[tauri::command]
pub async fn complete_oidc_auth(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    code: String,
) -> Result<SsoSession, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    sso.complete_oidc_auth(&code).await
}

/// Process a SAML response from the IdP.
#[tauri::command]
pub fn process_saml_response(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    saml_response_b64: String,
) -> Result<SsoSession, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    sso.process_saml_assertion(&saml_response_b64)
}

/// Get the current cached SSO session.
#[tauri::command]
pub fn get_sso_session(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<Option<SsoSession>, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    Ok(sso.current_session())
}

/// Check whether a valid SSO session exists.
#[tauri::command]
pub fn has_valid_sso_session(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<bool, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    Ok(sso.has_valid_session())
}

/// Sign out and clear the SSO session.
#[tauri::command]
pub fn sso_sign_out(
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<(), String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    sso.sign_out()
}


