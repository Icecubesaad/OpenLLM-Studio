use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::collections::HashMap;

/// All SSO network I/O uses a bounded timeout so a slow or hostile IdP cannot
/// hang the UI thread (the discovery call is blocking).
const SSO_HTTP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

fn blocking_http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(SSO_HTTP_TIMEOUT)
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to build SSO HTTP client: {e}"))
}

fn async_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(SSO_HTTP_TIMEOUT)
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to build SSO HTTP client: {e}"))
}

/// Every SSO network hop is gated by the process-wide egress policy. Redirects
/// are re-gated by the clients' redirect policy above.
fn egress_gate(target: &str) -> Result<(), String> {
    crate::egress::ensure_egress_allowed(target)
        .map_err(|error| format!("SSO egress denied: {error}"))
}

/// SSO provider configuration stored in enterprise_config.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

/// Validate an SSO configuration before it is persisted or used.
///
/// In release builds the issuer must be HTTPS (a local HTTP IdP is tolerated
/// in debug builds for development). The redirect URI must be a valid
/// http(s) callback; when `OPENLLM_SSO_REDIRECT_URI` is configured it must
/// match exactly, and otherwise release builds only allow HTTPS or a loopback
/// callback.
pub fn validate_sso_config(config: &SsoConfig) -> Result<(), String> {
    validate_sso_config_with_expected(config, None)
}

/// Same validation as `validate_sso_config`, with an explicit expected callback
/// so callers and tests can enforce an exact redirect_uri match.
pub fn validate_sso_config_with_expected(
    config: &SsoConfig,
    expected_redirect_uri: Option<&str>,
) -> Result<(), String> {
    if !matches!(config.provider_type.as_str(), "oidc" | "saml") {
        return Err(format!(
            "Unsupported SSO provider type: {}",
            config.provider_type
        ));
    }

    let issuer = reqwest::Url::parse(&config.issuer_url)
        .map_err(|e| format!("Invalid issuer_url: {e}"))?;
    if issuer.host_str().is_none() {
        return Err("issuer_url must include a host".to_string());
    }
    if !cfg!(debug_assertions) && issuer.scheme() != "https" {
        return Err("issuer_url must use HTTPS in release builds".to_string());
    }

    let redirect =
        reqwest::Url::parse(&config.redirect_uri).map_err(|e| format!("Invalid redirect_uri: {e}"))?;
    if !matches!(redirect.scheme(), "http" | "https") || redirect.host_str().is_none() {
        return Err("redirect_uri must be an http(s) URL with a host".to_string());
    }
    let normalize = |value: &str| value.trim().trim_end_matches('/').to_ascii_lowercase();
    if let Some(expected) = expected_redirect_uri {
        if normalize(&config.redirect_uri) != normalize(expected) {
            return Err(format!(
                "redirect_uri must match the configured callback '{expected}'"
            ));
        }
    } else if !cfg!(debug_assertions) {
        let host = redirect.host_str().unwrap_or("").to_ascii_lowercase();
        let loopback = matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]");
        if redirect.scheme() != "https" && !loopback {
            return Err(
                "redirect_uri must use HTTPS (or a loopback callback) in release builds".to_string(),
            );
        }
    }

    if config.client_id.trim().is_empty() {
        return Err("client_id must not be empty".to_string());
    }
    Ok(())
}

/// OIDC discovery document fields we need.
#[derive(Debug, Deserialize)]
struct OidcDiscovery {
    authorization_endpoint: String,
    token_endpoint: String,
    userinfo_endpoint: String,
    jwks_uri: String,
}

/// JWKS document published at the provider's `jwks_uri`.
#[derive(Debug, Deserialize)]
struct JwkSet {
    keys: Vec<Jwk>,
}

#[derive(Debug, Deserialize)]
struct Jwk {
    kid: Option<String>,
    kty: String,
    #[serde(default)]
    alg: Option<String>,
    /// RSA modulus and exponent, base64url-encoded (RFC 7518).
    n: String,
    e: String,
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
    /// One-time `state` issued by `begin_oidc_auth`; the callback must echo it
    /// back verbatim before any session is created (CSRF / login-forgery guard).
    pending_state: RwLock<Option<String>>,
    db_path: std::path::PathBuf,
}

impl SsoManager {
    pub fn new(db_path: std::path::PathBuf) -> Self {
        // Load cached session and persisted SSO config on startup.
        let session = Self::load_session_from_db(&db_path).ok().flatten();
        let config = Self::load_config_from_db(&db_path).ok().flatten();
        Self {
            config: RwLock::new(config),
            session: RwLock::new(session),
            pending_state: RwLock::new(None),
            db_path,
        }
    }

    /// Consume the pending OIDC `state`, returning it only when `returned`
    /// matches exactly. Called before any token exchange or session creation.
    fn consume_pending_state(&self, returned: &str) -> Result<(), String> {
        let expected = self
            .pending_state
            .write()
            .map_err(|_| "SSO pending-state lock is poisoned".to_string())?
            .take()
            .ok_or_else(|| "OIDC state missing: call begin_oidc_auth first".to_string())?;
        if expected.is_empty() || returned.is_empty() || expected != returned {
            return Err("OIDC state mismatch; rejecting callback".to_string());
        }
        Ok(())
    }

    fn ensure_config_table(conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS sso_config (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                config_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
             );",
        )
        .map_err(|e| format!("DB error: {e}"))
    }

    fn persist_config(&self, config: &SsoConfig) -> Result<(), String> {
        let conn = Connection::open(&self.db_path).map_err(|e| format!("DB error: {e}"))?;
        Self::ensure_config_table(&conn)?;
        let json = serde_json::to_string(config)
            .map_err(|e| format!("Failed to serialize SSO config: {e}"))?;
        conn.execute(
            "INSERT OR REPLACE INTO sso_config (id, config_json, updated_at) VALUES (1, ?1, ?2)",
            rusqlite::params![json, chrono::Utc::now().to_rfc3339()],
        )
        .map(|_| ())
        .map_err(|e| format!("DB error: {e}"))
    }

    fn load_config_from_db(db_path: &Path) -> Result<Option<SsoConfig>, String> {
        let conn = Connection::open(db_path).map_err(|e| format!("DB error: {e}"))?;
        Self::ensure_config_table(&conn)?;
        let json: Option<String> = conn
            .query_row("SELECT config_json FROM sso_config WHERE id = 1", [], |row| {
                row.get(0)
            })
            .ok();
        match json {
            Some(json) => serde_json::from_str(&json)
                .map(Some)
                .map_err(|e| format!("Failed to deserialize SSO config: {e}")),
            None => Ok(None),
        }
    }

    /// Configure the SSO provider and persist it for the next launch.
    pub fn set_config(&self, config: SsoConfig) -> Result<(), String> {
        self.persist_config(&config)?;
        *self
            .config
            .write()
            .map_err(|_| "SSO config lock is poisoned".to_string())? = Some(config);
        Ok(())
    }

    /// Get the current SSO configuration. A poisoned lock never panics: the
    /// last written value is recovered and a warning is emitted.
    pub fn get_config(&self) -> Option<SsoConfig> {
        self.config
            .read()
            .unwrap_or_else(|poisoned| {
                tracing::warn!("SSO config lock poisoned; recovering guarded value");
                poisoned.into_inner()
            })
            .clone()
    }

    /// Check if SSO is enabled.
    pub fn is_enabled(&self) -> bool {
        self.config
            .read()
            .unwrap_or_else(|poisoned| {
                tracing::warn!("SSO config lock poisoned; recovering guarded value");
                poisoned.into_inner()
            })
            .is_some()
    }

    /// Check if there's a valid cached session (for offline use).
    pub fn has_valid_session(&self) -> bool {
        if let Some(session) = self
            .session
            .read()
            .unwrap_or_else(|poisoned| {
                tracing::warn!("SSO session lock poisoned; recovering guarded value");
                poisoned.into_inner()
            })
            .as_ref()
        {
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
        self.session
            .read()
            .unwrap_or_else(|poisoned| {
                tracing::warn!("SSO session lock poisoned; recovering guarded value");
                poisoned.into_inner()
            })
            .clone()
    }

    /// Begin OIDC authentication by building the authorization URL.
    pub fn begin_oidc_auth(&self, state: &str) -> Result<String, String> {
        if state.trim().is_empty() {
            return Err("OIDC state must not be empty".to_string());
        }
        let config = self
            .config
            .read()
            .map_err(|_| "SSO config lock is poisoned".to_string())?
            .clone()
            .ok_or("SSO not configured")?;
        if config.provider_type != "oidc" {
            return Err("Provider type is not OIDC".to_string());
        }
        // Discover endpoints from .well-known/openid-configuration
        let discovery_url = format!("{}/.well-known/openid-configuration", config.issuer_url);
        egress_gate(&discovery_url)?;
        let client = blocking_http_client()?;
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
        // Remember the exact nonce we put in the authorization URL so the
        // callback can be matched before a session is ever created.
        *self
            .pending_state
            .write()
            .map_err(|_| "SSO pending-state lock is poisoned".to_string())? = Some(state.to_string());
        Ok(auth_url)
    }

    /// Complete OIDC authentication with the callback code and `state`.
    pub async fn complete_oidc_auth(&self, code: &str, state: &str) -> Result<SsoSession, String> {
        // Fail closed on a missing/mismatched state before any network I/O.
        self.consume_pending_state(state)?;
        let config = self
            .config
            .read()
            .map_err(|_| "SSO config lock is poisoned".to_string())?
            .clone()
            .ok_or("SSO not configured")?;
        let discovery_url = format!("{}/.well-known/openid-configuration", config.issuer_url);
        egress_gate(&discovery_url)?;
        let client = async_http_client()?;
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
        egress_gate(&discovery.token_endpoint)?;
        let token_resp: OidcTokenResponse = client.post(&discovery.token_endpoint)
            .form(&form).send().await
            .map_err(|e| format!("Token exchange failed: {e}"))?
            .json().await.map_err(|e| format!("Token parse error: {e}"))?;

        // Verify the ID token's RS256 signature against the provider's JWKS
        // and validate iss/aud/exp before trusting any identity data. The
        // token came from a confidential, state-bound code exchange, but that
        // alone is not proof of authorship.
        verify_id_token_with_jwks(
            &token_resp.id_token,
            &discovery.jwks_uri,
            &config.issuer_url,
            &config.client_id,
        )
        .await?;

        // Fetch userinfo
        egress_gate(&discovery.userinfo_endpoint)?;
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
        *self
            .session
            .write()
            .map_err(|_| "SSO session lock is poisoned".to_string())? = Some(session.clone());
        Ok(session)
    }

    /// Process a SAML assertion (from the IdP's redirect POST).
    ///
    /// The XML parser below cannot verify an XML-DSig signature, so accepting
    /// its claims would let anyone forge an SSO session. This path is therefore
    /// disabled in release builds; a local development opt-in exists for
    /// testing the parser only (`OPENLLM_ALLOW_UNSIGNED_SAML=1` in debug).
    pub fn process_saml_assertion(&self, saml_response_b64: &str) -> Result<SsoSession, String> {
        const UNSIGNED_SAML_ERROR: &str = "SAML signature verification not available; use OIDC";
        if cfg!(not(debug_assertions))
            || std::env::var("OPENLLM_ALLOW_UNSIGNED_SAML").ok().as_deref() != Some("1")
        {
            return Err(UNSIGNED_SAML_ERROR.to_string());
        }
        tracing::warn!(
            "Processing an UNSIGNED SAML assertion for local development only; \
             no sso_session is created in release builds"
        );
        let config = self
            .config
            .read()
            .map_err(|_| "SSO config lock is poisoned".to_string())?
            .clone()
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
        *self
            .session
            .write()
            .map_err(|_| "SSO session lock is poisoned".to_string())? = Some(session.clone());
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
        *self
            .session
            .write()
            .map_err(|_| "SSO session lock is poisoned".to_string())? = None;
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

/// Verify an OIDC ID token end-to-end before any identity data is trusted.
///
/// 1. Read `kid`/`alg` from the unverified header (`kid` is only a key selector).
/// 2. Pin the algorithm to RS256, rejecting `none`/HS256 alg-confusion.
/// 3. Fetch the provider JWKS from `jwks_uri` and select the key by `kid`.
/// 4. Verify the RS256 signature and the registered `iss`/`aud`/`exp` claims
///    with `jsonwebtoken`, then re-check the claims in
///    [`validate_id_token_claims`] for defence in depth.
pub async fn verify_id_token_with_jwks(
    id_token: &str,
    jwks_uri: &str,
    issuer: &str,
    client_id: &str,
) -> Result<(), String> {
    let header = decode_header(id_token)
        .map_err(|e| format!("ID token header parse error: {e}"))?;
    if header.alg != Algorithm::RS256 {
        return Err(format!(
            "Unsupported ID token algorithm '{:?}'; only RS256 is accepted",
            header.alg
        ));
    }
    let kid = header.kid.ok_or_else(|| {
        "ID token is missing the kid header; cannot select a JWKS key".to_string()
    })?;

    egress_gate(jwks_uri)?;
    let client = async_http_client()?;
    let jwks: JwkSet = client
        .get(jwks_uri)
        .send()
        .await
        .map_err(|e| format!("JWKS fetch failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("JWKS parse error: {e}"))?;

    let key = jwks
        .keys
        .iter()
        .find(|key| {
            key.kid.as_deref() == Some(kid.as_str())
                && key.kty == "RSA"
                && key.alg.as_deref().unwrap_or("RS256") == "RS256"
        })
        .ok_or_else(|| format!("No matching RS256 JWKS key for kid '{kid}'"))?;

    let decoding_key = DecodingKey::from_rsa_components(&key.n, &key.e)
        .map_err(|e| format!("Invalid RSA key in JWKS: {e}"))?;

    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_audience(&[client_id]);
    validation.set_issuer(&[issuer.trim_end_matches('/')]);
    validation.validate_exp = true;

    decode::<serde_json::Value>(id_token, &decoding_key, &validation)
        .map_err(|e| format!("ID token signature/claim verification failed: {e}"))?;

    validate_id_token_claims(id_token, issuer, client_id)
}

/// Validate the audience, issuer and expiry of an OIDC ID token.
///
/// The JWT payload is base64url-decoded and its registered claims checked.
/// This is a claim-only helper (also used by tests); the network-facing OIDC
/// flow must call [`verify_id_token_with_jwks`] so the RS256 signature is
/// verified against the provider's JWKS as well.
pub fn validate_id_token_claims(id_token: &str, issuer: &str, client_id: &str) -> Result<(), String> {
    let mut parts = id_token.split('.');
    let header = parts.next().unwrap_or_default();
    let payload = parts.next().ok_or_else(|| "ID token has no payload".to_string())?;
    let signature = parts.next().unwrap_or_default();
    if header.is_empty() || signature.is_empty() || parts.next().is_some() {
        return Err("Malformed ID token".to_string());
    }
    let bytes = base64_decode(payload)?;
    let claims: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("ID token claims parse error: {e}"))?;

    let normalize_url = |value: &str| value.trim().trim_end_matches('/').to_ascii_lowercase();
    let token_issuer = claims
        .get("iss")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "ID token is missing the iss claim".to_string())?;
    if normalize_url(token_issuer) != normalize_url(issuer) {
        return Err("ID token issuer does not match the configured issuer".to_string());
    }

    let audience_ok = match claims.get("aud") {
        Some(serde_json::Value::String(aud)) => aud == client_id,
        Some(serde_json::Value::Array(auds)) => auds.iter().any(|a| a.as_str() == Some(client_id)),
        _ => false,
    };
    if !audience_ok {
        return Err("ID token audience does not include this client_id".to_string());
    }

    let exp = claims
        .get("exp")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "ID token is missing the exp claim".to_string())?;
    if exp <= chrono::Utc::now().timestamp() {
        return Err("ID token has expired".to_string());
    }
    Ok(())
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
// Authorization
// ---------------------------------------------------------------------------

fn open_sso_governance_db(db_path: &Path) -> Result<Connection, String> {
    crate::team_host::rbac::open_governance_db(db_path).map_err(|e| e.to_string())
}

/// Provider configuration and session teardown are policy writes: on a
/// governed install only the licence-derived authoritative actor holding
/// `policy:write` may perform them. Standalone installs keep the local-operator
/// UX — `require_actor_permission` logs a WARN and allows the action.
pub fn require_sso_admin(db_path: &Path) -> Result<(), String> {
    let conn = open_sso_governance_db(db_path)?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|e| e.to_string())
}

/// Read-only SSO getters require `audit:read` on governed installs.
pub fn require_sso_read(db_path: &Path) -> Result<(), String> {
    let conn = open_sso_governance_db(db_path)?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::AuditRead,
    )
    .map_err(|e| e.to_string())
}

/// The OIDC/SAML login commands bootstrap the session itself, so requiring an
/// *existing* enforced SSO session there would deadlock login. They still
/// refuse unknown renderer-supplied identities on a governed install: the
/// licence-derived authoritative actor must be a known active member with
/// `audit:read` (held by every role, including Viewer). Ungoverned installs
/// keep the local-operator allow with a WARN.
pub fn require_sso_login(db_path: &Path) -> Result<(), String> {
    use std::str::FromStr;

    let conn = open_sso_governance_db(db_path)?;
    if !crate::team_host::rbac::governance_configured(&conn) {
        tracing::warn!(
            "No team governance configured; allowing SSO login bootstrap for the local operator"
        );
        return Ok(());
    }
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    if actor.trim().is_empty() {
        return Err("Unable to resolve an authoritative identity for SSO login.".to_string());
    }
    // Deliberately check the roster directly instead of calling
    // `require_actor_permission`: that helper enforces an existing SSO session
    // when enforcement is on, which would make the session-bootstrapping login
    // commands unreachable. Every role holds `audit:read`, so this still refuses
    // an unknown renderer-supplied identity on a governed install.
    let role: Option<String> = conn
        .query_row(
            "SELECT role FROM team_members WHERE lower(email) = lower(?1) AND status = 'active'",
            rusqlite::params![actor],
            |row| row.get(0),
        )
        .ok();
    let owner: Option<String> = conn
        .query_row(
            "SELECT owner_email FROM team_identity WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .ok();
    let permitted = match role {
        Some(role) => {
            let role = crate::team_host::rbac::TeamRole::from_str(&role)
                .unwrap_or(crate::team_host::rbac::TeamRole::Member);
            crate::team_host::rbac::permission_matrix(role)
                .contains(&crate::team_host::rbac::Permission::AuditRead)
        }
        None => owner
            .as_deref()
            .is_some_and(|owner| owner.eq_ignore_ascii_case(&actor)),
    };
    if permitted {
        Ok(())
    } else {
        Err(format!("No active team membership for '{actor}'"))
    }
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

/// Configure the SSO provider.
#[tauri::command(rename_all = "snake_case")]
pub fn configure_sso(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    config: SsoConfig,
) -> Result<(), String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_admin(db_path.as_path())?;
    let expected_redirect = std::env::var("OPENLLM_SSO_REDIRECT_URI").ok();
    validate_sso_config_with_expected(&config, expected_redirect.as_deref())?;
    sso.set_config(config)?;
    Ok(())
}

/// Get the current SSO configuration.
#[tauri::command(rename_all = "snake_case")]
pub fn get_sso_config(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<Option<SsoConfig>, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_read(db_path.as_path())?;
    Ok(sso.get_config())
}

/// Check whether SSO is enabled.
#[tauri::command(rename_all = "snake_case")]
pub fn is_sso_enabled(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<bool, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_read(db_path.as_path())?;
    Ok(sso.is_enabled())
}

/// Begin OIDC authentication and return the authorization URL.
#[tauri::command(rename_all = "snake_case")]
pub fn begin_oidc_auth(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    state: String,
) -> Result<String, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_login(db_path.as_path())?;
    sso.begin_oidc_auth(&state)
}

/// Complete OIDC authentication with the callback code and the `state` that
/// `begin_oidc_auth` issued. `state` is a NEW required argument — TS callers
/// must forward it from the callback URL.
#[tauri::command(rename_all = "snake_case")]
pub async fn complete_oidc_auth(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    code: String,
    state: String,
) -> Result<SsoSession, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_login(db_path.as_path())?;
    sso.complete_oidc_auth(&code, &state).await
}

/// Process a SAML response from the IdP.
#[tauri::command(rename_all = "snake_case")]
pub fn process_saml_response(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
    saml_response_b64: String,
) -> Result<SsoSession, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_login(db_path.as_path())?;
    sso.process_saml_assertion(&saml_response_b64)
}

/// Get the current cached SSO session.
#[tauri::command(rename_all = "snake_case")]
pub fn get_sso_session(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<Option<SsoSession>, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_read(db_path.as_path())?;
    Ok(sso.current_session())
}

/// Check whether a valid SSO session exists.
#[tauri::command(rename_all = "snake_case")]
pub fn has_valid_sso_session(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<bool, String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_read(db_path.as_path())?;
    Ok(sso.has_valid_session())
}

/// Sign out and clear the SSO session.
#[tauri::command(rename_all = "snake_case")]
pub fn sso_sign_out(
    db_path: tauri::State<'_, PathBuf>,
    license_manager: tauri::State<'_, crate::license_manager::LicenseManager>,
    sso: tauri::State<'_, SsoManager>,
) -> Result<(), String> {
    license_manager.require_feature(crate::license_manager::Feature::Sso)?;
    require_sso_admin(db_path.as_path())?;
    sso.sign_out()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_config() -> SsoConfig {
        SsoConfig {
            provider_type: "oidc".to_string(),
            provider_name: "Okta".to_string(),
            issuer_url: "https://idp.example.com".to_string(),
            client_id: "client-123".to_string(),
            client_secret: Some("super-secret".to_string()),
            redirect_uri: "https://app.example.com/auth/callback".to_string(),
            scopes: vec!["openid".to_string(), "email".to_string()],
            group_tier_mapping: HashMap::new(),
            enforce_sso: true,
        }
    }

    #[test]
    fn validation_accepts_https_config() {
        validate_sso_config(&sample_config()).unwrap();
    }

    #[test]
    fn validation_rejects_http_issuer_in_release() {
        let mut config = sample_config();
        config.issuer_url = "http://idp.example.com".to_string();
        if cfg!(debug_assertions) {
            // Local HTTP IdPs remain usable in development builds.
            assert!(validate_sso_config(&config).is_ok());
        } else {
            assert!(validate_sso_config(&config).is_err());
        }
    }

    #[test]
    fn validation_rejects_redirect_mismatch() {
        let config = sample_config();
        assert!(
            validate_sso_config_with_expected(&config, Some("https://app.example.com/other"))
                .is_err()
        );
        assert!(
            validate_sso_config_with_expected(&config, Some("https://app.example.com/auth/callback/"))
                .is_ok()
        );
        // A non-loopback plain-HTTP callback is unsafe outside development.
        let mut unsafe_config = sample_config();
        unsafe_config.redirect_uri = "http://attacker.example.com/callback".to_string();
        if !cfg!(debug_assertions) {
            assert!(validate_sso_config(&unsafe_config).is_err());
        }
    }

    #[test]
    fn id_token_claims_validate_issuer_audience_and_expiry() {
        let payload = serde_json::json!({
            "iss": "https://idp.example.com",
            "aud": "client-123",
            "exp": chrono::Utc::now().timestamp() + 3600,
        });
        let encoded = base64::encode(payload.to_string())
            .replace('+', "-")
            .replace('/', "_")
            .trim_end_matches('=')
            .to_string();
        let token = format!("header.{encoded}.signature");

        // Trailing slash on the configured issuer is tolerated.
        validate_id_token_claims(&token, "https://idp.example.com/", "client-123").unwrap();
        assert!(validate_id_token_claims(&token, "https://evil.example.com", "client-123").is_err());
        assert!(validate_id_token_claims(&token, "https://idp.example.com", "other-client").is_err());

        let expired = serde_json::json!({
            "iss": "https://idp.example.com",
            "aud": ["client-123", "another"],
            "exp": chrono::Utc::now().timestamp() - 10,
        });
        let encoded = base64::encode(expired.to_string())
            .replace('+', "-")
            .replace('/', "_")
            .trim_end_matches('=')
            .to_string();
        assert!(validate_id_token_claims(
            &format!("header.{encoded}.signature"),
            "https://idp.example.com",
            "client-123"
        )
        .is_err());
    }

    #[test]
    fn oidc_state_is_single_use_and_must_match() {
        let dir = tempfile::tempdir().expect("tempdir");
        let manager = SsoManager::new(dir.path().join("sso.db"));
        assert!(manager.consume_pending_state("x").is_err());
        *manager
            .pending_state
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some("expected".to_string());
        assert!(manager.consume_pending_state("wrong").is_err());
        // A mismatch consumes the state, so a retry cannot succeed.
        assert!(manager.consume_pending_state("expected").is_err());
        *manager
            .pending_state
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some("expected".to_string());
        assert!(manager.consume_pending_state("expected").is_ok());
    }

    #[test]
    fn unsigned_saml_assertions_are_rejected() {
        let dir = tempfile::tempdir().expect("tempdir");
        let manager = SsoManager::new(dir.path().join("sso.db"));
        let result = manager.process_saml_assertion("Zm9v");
        if !cfg!(debug_assertions)
            || std::env::var("OPENLLM_ALLOW_UNSIGNED_SAML").ok().as_deref() != Some("1")
        {
            assert_eq!(
                result.unwrap_err(),
                "SAML signature verification not available; use OIDC"
            );
        }
    }

    #[test]
    fn config_survives_manager_restart() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("sso.db");
        let expected = sample_config();

        let manager = SsoManager::new(db_path.clone());
        manager.set_config(expected.clone()).unwrap();
        drop(manager);

        let restarted = SsoManager::new(db_path);
        assert_eq!(restarted.get_config(), Some(expected));
        assert!(restarted.is_enabled());
    }
}


