use base64::Engine as _;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use quick_xml::events::Event;
use quick_xml::Reader;
use rand::RngCore;
use rsa::pkcs1v15::{Signature as RsaSignature, VerifyingKey};
use rsa::signature::{SignatureEncoding as _, Verifier};
use rsa::{BoxedUint, RsaPublicKey};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
// rsa 0.10 uses digest 0.11 / sha2 0.11; use ITS re-export so the verifier's
// HashMarker/FixedOutput bounds match (the crate's direct sha2 is 0.10).
use rsa::sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use x509_parser::pem::parse_x509_pem;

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
    /// PEM-encoded X.509 certificate of the SAML IdP. Its RSA public key is
    /// pinned: an incoming SAML assertion is only accepted when its enveloped
    /// `ds:Signature` verifies against this exact key. Optional for backward
    /// compatibility with stored OIDC configs; required for SAML in release.
    #[serde(default)]
    pub saml_idp_cert_pem: Option<String>,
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
    // A SAML configuration without a pinned IdP certificate cannot verify any
    // assertion signature. Release builds refuse it outright; debug builds may
    // keep the documented unsigned development escape hatch.
    if config.provider_type == "saml"
        && config.saml_idp_cert_pem.as_deref().unwrap_or("").trim().is_empty()
        && !cfg!(debug_assertions)
    {
        return Err("SAML requires saml_idp_cert_pem (IdP X.509 certificate PEM) in release builds".to_string());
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
///
/// The claim-scope fields (issuer/audiences/recipient/in_response_to/time/id)
/// are populated by [`parse_saml_assertion`] and enforced by
/// [`SsoManager::validate_saml_claims`] *before* any session is created.
#[derive(Debug, Deserialize, Serialize)]
pub struct SamlAssertion {
    pub name_id: String,
    pub email: Option<String>,
    pub groups: Vec<String>,
    pub session_index: Option<String>,
    pub not_before: Option<i64>,
    pub not_on_or_after: Option<i64>,
    /// Text of the assertion's `<Issuer>` element.
    pub issuer: Option<String>,
    /// Every `<AudienceRestriction><Audience>` value in the assertion.
    pub audiences: Vec<String>,
    /// `Recipient` attribute of `<SubjectConfirmationData>` (if present).
    pub recipient: Option<String>,
    /// `InResponseTo` attribute of `<SubjectConfirmationData>` (if present).
    pub in_response_to: Option<String>,
    /// The assertion's `ID` attribute, used as the replay-cache key.
    pub assertion_id: Option<String>,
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

/// Entries older than this are pruned from the SAML replay cache. Bounds memory
/// while ensuring an assertion cannot be replayed beyond its useful lifetime.
const SAML_REPLAY_TTL: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// Hard cap on replay-cache entries; the oldest entry is evicted past this.
const SAML_REPLAY_MAX: usize = 10_000;
/// Clock-skew tolerance (seconds) applied to NotBefore/NotOnOrAfter.
const SAML_TIME_SKEW_SECS: i64 = 60;

pub struct SsoManager {
    config: RwLock<Option<SsoConfig>>,
    session: RwLock<Option<SsoSession>>,
    /// One-time `state` issued by `begin_oidc_auth`; the callback must echo it
    /// back verbatim before any session is created (CSRF / login-forgery guard).
    pending_state: RwLock<Option<String>>,
    /// RFC 7636 PKCE verifiers keyed by the `state` they were issued with.
    /// Each verifier is single-use and is removed when the code is exchanged.
    pending_verifiers: RwLock<HashMap<String, String>>,
    /// Single-use SAML AuthnRequest IDs used to match `InResponseTo`. This is
    /// the SAML analogue of the OIDC `state`/PKCE mechanism: a login flow must
    /// call `issue_saml_request_id`, embed the returned ID in its AuthnRequest,
    /// and the IdP's echoed `InResponseTo` is consumed here exactly once.
    /// (A Tauri `begin_saml_auth` command would be the natural front-end entry
    /// point; this file owns only the manager, so the public method is that
    /// integration point.)
    pending_saml_requests: RwLock<HashSet<String>>,
    /// Replay protection: assertion IDs already accepted, with their insertion
    /// time for TTL pruning. Keyed by the assertion's `ID` attribute.
    saml_replay_cache: RwLock<HashMap<String, Instant>>,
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
            pending_verifiers: RwLock::new(HashMap::new()),
            pending_saml_requests: RwLock::new(HashSet::new()),
            saml_replay_cache: RwLock::new(HashMap::new()),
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

    /// Generate a fresh RFC 7636 PKCE `code_verifier`: 32 cryptographically
    /// random bytes encoded as unpadded base64url (43 printable characters).
    pub fn generate_pkce_verifier() -> String {
        let mut bytes = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
    }

    /// Compute `code_challenge = BASE64URL(SHA256(ASCII(code_verifier)))` with
    /// no padding, i.e. the RFC 7636 `S256` transform.
    pub fn pkce_challenge_from_verifier(verifier: &str) -> String {
        let digest = Sha256::digest(verifier.as_bytes());
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
    }

    /// Issue a PKCE challenge for `state`, storing the verifier so the matching
    /// callback can present it in the token exchange. Replaces any verifier
    /// previously issued for the same state (a new login flow supersedes it).
    pub fn issue_pkce_challenge(&self, state: &str) -> Result<String, String> {
        if state.trim().is_empty() {
            return Err("OIDC state must not be empty".to_string());
        }
        let verifier = Self::generate_pkce_verifier();
        let challenge = Self::pkce_challenge_from_verifier(&verifier);
        self.pending_verifiers
            .write()
            .map_err(|_| "SSO PKCE lock is poisoned".to_string())?
            .insert(state.to_string(), verifier);
        Ok(challenge)
    }

    /// Consume (remove) the PKCE verifier bound to `state`. Single-use: a
    /// second call for the same state fails closed, as does a wrong/missing
    /// state. Called immediately before the token request.
    pub fn take_pkce_verifier(&self, state: &str) -> Result<String, String> {
        let verifier = self
            .pending_verifiers
            .write()
            .map_err(|_| "SSO PKCE lock is poisoned".to_string())?
            .remove(state)
            .ok_or_else(|| "PKCE verifier missing for this OIDC state; rejecting callback".to_string())?;
        if verifier.is_empty() {
            return Err("PKCE verifier is empty; rejecting callback".to_string());
        }
        Ok(verifier)
    }

    // -----------------------------------------------------------------------
    // SAML request binding / replay protection helpers
    // -----------------------------------------------------------------------

    /// Issue a single-use SAML AuthnRequest ID for `InResponseTo` matching.
    ///
    /// Callers must embed the returned ID in the AuthnRequest and forward the
    /// IdP's echoed `InResponseTo` to `process_saml_assertion`. The ID is
    /// removed when consumed or when the assertion is rejected, so it cannot be
    /// reused. This is the SAML counterpart of the OIDC state/PKCE mechanism;
    /// a dedicated Tauri `begin_saml_auth` command would call this method.
    pub fn issue_saml_request_id(&self) -> Result<String, String> {
        let id = format!("_{}", Self::generate_pkce_verifier());
        self.pending_saml_requests
            .write()
            .map_err(|_| "SSO SAML request lock is poisoned".to_string())?
            .insert(id.clone());
        Ok(id)
    }

    /// Consume (remove) a pending SAML request ID. Single-use: a second call
    /// for the same ID (or an unknown ID) fails closed.
    fn consume_saml_request_id(&self, returned: &str) -> Result<(), String> {
        let removed = self
            .pending_saml_requests
            .write()
            .map_err(|_| "SSO SAML request lock is poisoned".to_string())?
            .remove(returned);
        if !removed {
            return Err(
                "SAML InResponseTo does not match a pending request (or was already used); rejecting assertion"
                    .to_string(),
            );
        }
        Ok(())
    }

    /// Atomically check the replay cache and record `assertion_id`. The ID must
    /// be present (fail closed) and must not have been accepted recently.
    fn check_and_record_saml_assertion_id(&self, assertion_id: Option<&str>) -> Result<(), String> {
        let id = assertion_id
            .filter(|id| !id.trim().is_empty())
            .ok_or("SAML assertion has no ID; replay protection requires one")?;
        let mut cache = self
            .saml_replay_cache
            .write()
            .map_err(|_| "SSO SAML replay cache lock is poisoned".to_string())?;
        let now = Instant::now();
        // TTL prune + bounded size keep the cache from growing without limit.
        cache.retain(|_, inserted| now.duration_since(*inserted) < SAML_REPLAY_TTL);
        if cache.contains_key(id) {
            return Err("SAML assertion ID was already accepted (replay rejected)".to_string());
        }
        if cache.len() >= SAML_REPLAY_MAX {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, inserted)| **inserted)
                .map(|(key, _)| key.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(id.to_string(), now);
        Ok(())
    }

    /// Validate the time window `[not_before, not_on_or_after]` with a small
    /// clock-skew tolerance. Missing bounds are skipped for IdP-initiated
    /// assertions that omit Conditions; when present they are enforced.
    fn validate_saml_time_window(not_before: Option<i64>, not_on_or_after: Option<i64>) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        if let Some(nbf) = not_before {
            if now < nbf - SAML_TIME_SKEW_SECS {
                return Err("SAML assertion is not yet valid (NotBefore)".to_string());
            }
        }
        if let Some(noa) = not_on_or_after {
            if now > noa + SAML_TIME_SKEW_SECS {
                return Err("SAML assertion has expired (NotOnOrAfter)".to_string());
            }
        }
        Ok(())
    }

    /// Enforce the full SAML claim scope against the configured service
    /// provider. Called on BOTH the signed release path and the debug-only
    /// unsigned escape hatch, before any session is created.
    fn validate_saml_claims(&self, assertion: &SamlAssertion, config: &SsoConfig) -> Result<(), String> {
        let normalize = |value: &str| value.trim().trim_end_matches('/').to_ascii_lowercase();

        // 1. Issuer must match the configured issuer. An explicit expected
        // issuer (OPENLLM_SAML_EXPECTED_ISSUER) overrides config.issuer_url when
        // present, mirroring OPENLLM_SSO_REDIRECT_URI for callbacks.
        let expected_issuer = std::env::var("OPENLLM_SAML_EXPECTED_ISSUER")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| config.issuer_url.clone());
        let issuer = assertion
            .issuer
            .as_deref()
            .ok_or("SAML assertion is missing <Issuer>; refusing to create a session")?;
        if normalize(issuer) != normalize(&expected_issuer) {
            return Err(format!(
                "SAML issuer '{issuer}' does not match the configured issuer '{expected_issuer}'"
            ));
        }

        // 2. AudienceRestriction, when present, must include this SP. Some IdPs
        // use the redirect_uri (ACS URL) instead of client_id as the audience,
        // so either is accepted.
        if !assertion.audiences.is_empty() {
            let audience_ok = assertion.audiences.iter().any(|audience| {
                normalize(audience) == normalize(&config.client_id)
                    || normalize(audience) == normalize(&config.redirect_uri)
            });
            if !audience_ok {
                return Err(
                    "SAML audience does not include this service provider (client_id/redirect_uri)"
                        .to_string(),
                );
            }
        }

        // 3. Recipient, when present, must equal the configured callback.
        if let Some(recipient) = assertion.recipient.as_deref() {
            if normalize(recipient) != normalize(&config.redirect_uri) {
                return Err(format!(
                    "SAML Recipient '{recipient}' does not match the configured redirect_uri '{}'",
                    config.redirect_uri
                ));
            }
        }

        // 4. InResponseTo, when present, must match a single-use pending ID.
        if let Some(in_response_to) = assertion.in_response_to.as_deref() {
            self.consume_saml_request_id(in_response_to)?;
        }

        // 5. Validity window, with skew.
        Self::validate_saml_time_window(assertion.not_before, assertion.not_on_or_after)?;

        // 6. Replay protection: reject and record the assertion ID.
        self.check_and_record_saml_assertion_id(assertion.assertion_id.as_deref())?;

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

        // PKCE: mint a single-use verifier bound to this state and publish only
        // its S256 challenge. The verifier never leaves the process until the
        // token exchange, so an intercepted authorization code is unusable.
        let code_challenge = self.issue_pkce_challenge(state)?;
        let scopes = config.scopes.join(" ");
        let separator = if discovery.authorization_endpoint.contains('?') { '&' } else { '?' };
        let auth_url = format!(
            "{}{}client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&code_challenge={}&code_challenge_method=S256",
            discovery.authorization_endpoint,
            separator,
            urlencoding::encode(&config.client_id),
            urlencoding::encode(&config.redirect_uri),
            urlencoding::encode(&scopes),
            urlencoding::encode(state),
            urlencoding::encode(&code_challenge),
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
        // Consume the single-use PKCE verifier bound to that state. If the
        // flow was never started (or was already completed) no verifier exists
        // and the code exchange is refused.
        let code_verifier = self.take_pkce_verifier(state)?;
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
            ("code_verifier", code_verifier),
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
    /// In release builds the assertion is accepted ONLY when its enveloped
    /// RSA-SHA256 signature verifies against the pinned IdP certificate in
    /// `saml_idp_cert_pem`. Debug builds keep an explicit, local-only escape
    /// hatch (`OPENLLM_ALLOW_UNSIGNED_SAML=1`) for parser testing; it has no
    /// effect in release. See the limitations note above the signature code.
    pub fn process_saml_assertion(&self, saml_response_b64: &str) -> Result<SsoSession, String> {
        let config = self
            .config
            .read()
            .map_err(|_| "SSO config lock is poisoned".to_string())?
            .clone()
            .ok_or("SSO not configured")?;
        let xml_bytes = base64_decode(saml_response_b64)?;

        let unsigned_dev_allowed = cfg!(debug_assertions)
            && std::env::var("OPENLLM_ALLOW_UNSIGNED_SAML").ok().as_deref() == Some("1");
        let identity_xml = if unsigned_dev_allowed {
            tracing::warn!(
                "Processing an UNSIGNED SAML assertion for local development only; \
                 this escape hatch is disabled in release builds"
            );
            // Keep the debug escape hatch (no signature verification), but parse
            // only the assertion subtree and apply the exact same claim checks
            // as the signed release path below.
            let doc = parse_xml_document(&xml_bytes)?;
            let mut assertions = Vec::new();
            descendants(&doc, "Assertion", &mut assertions);
            if assertions.len() != 1 {
                return Err("SAML requires exactly one Assertion element".to_string());
            }
            serialize_local_names(assertions[0]).into_bytes()
        } else {
            let cert_pem = config
                .saml_idp_cert_pem
                .as_deref()
                .filter(|pem| !pem.trim().is_empty())
                .ok_or(
                    "SAML signature verification requires saml_idp_cert_pem (IdP X.509 certificate PEM)",
                )?;
            verify_saml_assertion_signature(&xml_bytes, cert_pem)?;

            // Read claims exclusively from the verified assertion subtree so
            // unsigned sibling elements cannot influence the session.
            let doc = parse_xml_document(&xml_bytes)?;
            let mut assertions = Vec::new();
            descendants(&doc, "Assertion", &mut assertions);
            if assertions.len() != 1 {
                return Err("SAML verification requires exactly one Assertion element".to_string());
            }
            serialize_local_names(assertions[0]).into_bytes()
        };
        let assertion = parse_saml_assertion(&identity_xml)?;
        // Fail closed: validate issuer/audience/recipient/InResponseTo/validity
        // window/replay BEFORE any session is created or persisted.
        self.validate_saml_claims(&assertion, &config)?;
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

fn parse_rfc3339_timestamp(value: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value.trim())
        .ok()
        .map(|dt| dt.timestamp())
}

/// Minimal SAML assertion parser. It reads from the single assertion subtree
/// (signature-verified in release, parsed-only in the debug escape hatch) and
/// extracts every claim needed for scope validation:
/// issuer, audiences, recipient, InResponseTo, validity window and ID, in
/// addition to the identity data (NameID/email/groups).
///
/// `identity_xml` is the assertion serialized with local element names by
/// `serialize_local_names`, so both the signed path and the debug unsigned path
/// can share this tree-based parser regardless of namespace prefixes.
fn parse_saml_assertion(xml_bytes: &[u8]) -> Result<SamlAssertion, String> {
    let doc = parse_xml_document(xml_bytes)?;
    // The input is the single assertion subtree serialized with local names by
    // serialize_local_names, so the root itself is the Assertion.
    if doc.local_name() != "Assertion" {
        return Err("SAML response has no Assertion element".to_string());
    }
    let assertion = &doc;

    let issuer = assertion
        .child("Issuer")
        .map(|node| node.text.trim().to_string())
        .filter(|text| !text.is_empty());

    let assertion_id = assertion
        .attr("ID")
        .or_else(|| assertion.attr("Id"))
        .map(str::to_string);

    let name_id = {
        let mut nodes = Vec::new();
        descendants(assertion, "NameID", &mut nodes);
        nodes
            .first()
            .map(|node| node.text.trim().to_string())
            .unwrap_or_default()
    };

    // AttributeValue elements: first is the email, the rest are groups. This
    // matches the repo's long-standing interpretation of the test IdP's layout.
    let mut value_nodes = Vec::new();
    descendants(assertion, "AttributeValue", &mut value_nodes);
    let values: Vec<String> = value_nodes
        .into_iter()
        .map(|node| node.text.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();
    let email = values
        .first()
        .cloned()
        .or_else(|| {
            let mut nodes = Vec::new();
            descendants(assertion, "email", &mut nodes);
            nodes.first().map(|node| node.text.trim().to_string())
        });
    let groups = values
        .iter()
        .filter(|value| **value != name_id && Some(*value) != email.as_ref())
        .cloned()
        .collect();

    // AudienceRestriction → all Audience values.
    let mut audiences = Vec::new();
    let mut restrictions = Vec::new();
    descendants(assertion, "AudienceRestriction", &mut restrictions);
    for restriction in restrictions {
        for child in &restriction.children {
            if child.local_name() == "Audience" {
                let audience = child.text.trim().to_string();
                if !audience.is_empty() {
                    audiences.push(audience);
                }
            }
        }
    }

    // SubjectConfirmationData carries Recipient / InResponseTo / NotOnOrAfter.
    let mut confirmations = Vec::new();
    descendants(assertion, "SubjectConfirmationData", &mut confirmations);
    let confirmation = confirmations.first();
    let recipient = confirmation
        .and_then(|node| node.attr("Recipient"))
        .map(str::to_string)
        .filter(|value| !value.is_empty());
    let in_response_to = confirmation
        .and_then(|node| node.attr("InResponseTo"))
        .map(str::to_string)
        .filter(|value| !value.is_empty());

    // Conditions carries NotBefore / NotOnOrAfter; fall back to the
    // SubjectConfirmationData NotOnOrAfter when Conditions omits it.
    let mut conditions = Vec::new();
    descendants(assertion, "Conditions", &mut conditions);
    let conditions_node = conditions.first();
    let not_before = conditions_node
        .and_then(|node| node.attr("NotBefore"))
        .and_then(parse_rfc3339_timestamp);
    let not_on_or_after = conditions_node
        .and_then(|node| node.attr("NotOnOrAfter"))
        .and_then(parse_rfc3339_timestamp)
        .or_else(|| {
            confirmation
                .and_then(|node| node.attr("NotOnOrAfter"))
                .and_then(parse_rfc3339_timestamp)
        });

    Ok(SamlAssertion {
        name_id,
        email,
        groups,
        session_index: None,
        not_before,
        not_on_or_after,
        issuer,
        audiences,
        recipient,
        in_response_to,
        assertion_id,
    })
}

// ---------------------------------------------------------------------------
// Signed SAML — enveloped ds:Signature verification (RSA-SHA256)
// ---------------------------------------------------------------------------
//
// SCOPE AND LIMITATIONS — READ BEFORE ENABLING THIS PATH
//
// This is a deliberately conservative implementation of the XML-DSig subset
// used by typical SAML 2.0 POST bindings, NOT a general-purpose C14N engine.
// It is safe in the sense that it fails closed: an assertion is only accepted
// when (a) the configured IdP certificate's pinned RSA public key verifies the
// RSA-SHA256 signature over SignedInfo, and (b) the SHA-256 digest of the
// assertion (with its enveloped Signature removed) matches the Reference.
//
// What it does NOT support (such assertions are rejected, never trusted):
//   * Full Canonical XML / Exclusive XML C14N. Attributes are sorted by
//     qualified name (C14N uses namespace URI + local name); mixed content is
//     treated as a single text node; namespace declarations are emitted only
//     for visibly used prefixes. Character data is preserved with CR/LF
//     normalization, but IANA C14N entity/character rules are only partially
//     implemented. This means interoperability with a real IdP is NOT
//     guaranteed — IdPs whose C14N output differs will be rejected.
//     The canonicalizer is deterministic and shared by the test signing
//     helpers, so the signed-SAML path is fully exercised end to end.
//   * Multiple References/Signatures, transforms other than enveloped-
//     signature plus (inclusive or exclusive) C14N, non-SHA256 digests,
//     non-RSA-SHA256 signature methods, signatures outside the Assertion.
//   * PKIX chain building / revocation. The PEM certificate is an explicitly
//     pinned trust anchor; only its RSA key is used.
//
// If full IdP interoperability is required, replace this block with a
// standards-compliant XML-DSig/C14N library before relying on signed SAML in
// production.

/// `http://www.w3.org/2000/09/xmldsig#enveloped-signature`
const DS_ENVELOPED_SIGNATURE: &str = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";
/// `http://www.w3.org/2001/04/xmldsig-more#rsa-sha256`
const XMLDSIG_RSA_SHA256: &str = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
/// `http://www.w3.org/2001/04/xmlenc#sha256`
const XMLENC_SHA256: &str = "http://www.w3.org/2001/04/xmlenc#sha256";
/// Exclusive and inclusive canonicalization URIs we accept as declarations.
const XML_EXC_C14N: &str = "http://www.w3.org/2001/10/xml-exc-c14n#";
const XML_INC_C14N: &str = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

/// A deliberately small element tree: enough to locate the assertion and its
/// signature and to apply the conservative canonicalizer above.
#[derive(Debug, Clone)]
struct XmlNode {
    id: usize,
    /// Qualified name as written in the document (e.g. `ds:SignedInfo`).
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<XmlNode>,
    /// Concatenated direct character data (with entities already decoded).
    text: String,
}

impl XmlNode {
    fn local_name(&self) -> &str {
        self.name.rsplit(':').next().unwrap_or(&self.name)
    }

    /// Match either a qualified or an unqualified attribute name so prefixed
    /// (`ds:Algorithm`) and default-namespace documents both work.
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find_map(|(key, value)| {
            if key == name || key.rsplit(':').next() == Some(name) {
                Some(value.as_str())
            } else {
                None
            }
        })
    }

    fn child(&self, local: &str) -> Option<&XmlNode> {
        self.children.iter().find(|child| child.local_name() == local)
    }
}

fn parse_xml_document(bytes: &[u8]) -> Result<XmlNode, String> {
    let mut reader = Reader::from_reader(bytes);
    reader.config_mut().trim_text(false);
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut root: Option<XmlNode> = None;
    let mut next_id = 0usize;

    fn node_from_start(start: quick_xml::events::BytesStart<'_>, id: usize) -> Result<XmlNode, String> {
        let name = String::from_utf8_lossy(start.name().as_ref()).into_owned();
        let mut attrs = Vec::new();
        for attribute in start.attributes() {
            let attribute = attribute.map_err(|err| format!("Malformed SAML XML attribute: {err}"))?;
            let key = String::from_utf8_lossy(attribute.key.as_ref()).into_owned();
            let value = attribute
                .unescape_value()
                .map_err(|err| format!("Malformed SAML XML attribute value: {err}"))?
                .into_owned();
            attrs.push((key, value));
        }
        Ok(XmlNode { id, name, attrs, children: Vec::new(), text: String::new() })
    }

    fn attach(stack: &mut Vec<XmlNode>, root: &mut Option<XmlNode>, node: XmlNode) -> Result<(), String> {
        if let Some(parent) = stack.last_mut() {
            parent.children.push(node);
        } else if root.is_none() {
            *root = Some(node);
        } else {
            return Err("SAML XML has more than one root element".to_string());
        }
        Ok(())
    }

    loop {
        match reader.read_event() {
            Ok(Event::Start(start)) => {
                let node = node_from_start(start, next_id)?;
                next_id += 1;
                stack.push(node);
            }
            Ok(Event::Empty(start)) => {
                let node = node_from_start(start, next_id)?;
                next_id += 1;
                attach(&mut stack, &mut root, node)?;
            }
            Ok(Event::End(_)) => {
                let node = stack.pop().ok_or("Unbalanced SAML XML: unexpected closing tag")?;
                attach(&mut stack, &mut root, node)?;
            }
            Ok(Event::Text(text)) => {
                let decoded = text
                    .unescape()
                    .map_err(|err| format!("Malformed SAML XML text: {err}"))?;
                if let Some(parent) = stack.last_mut() {
                    parent.text.push_str(&decoded);
                }
            }
            Ok(Event::CData(data)) => {
                if let Some(parent) = stack.last_mut() {
                    parent.text.push_str(&String::from_utf8_lossy(data.as_ref()));
                }
            }
            Ok(Event::Eof) => break,
            // Comments, PIs and DOCTYPE declarations are outside the subset.
            Ok(_) => {}
            Err(err) => return Err(format!("Malformed SAML XML: {err}")),
        }
    }
    if !stack.is_empty() {
        return Err("Unbalanced SAML XML: unclosed element".to_string());
    }
    root.ok_or_else(|| "SAML response has no XML root element".to_string())
}

fn descendants<'a>(node: &'a XmlNode, local: &str, out: &mut Vec<&'a XmlNode>) {
    for child in &node.children {
        if child.local_name() == local {
            out.push(child);
        }
        descendants(child, local, out);
    }
}

fn find_path<'a>(node: &'a XmlNode, id: usize, path: &mut Vec<&'a XmlNode>) -> bool {
    if node.id == id {
        path.push(node);
        return true;
    }
    for child in &node.children {
        if find_path(child, id, path) {
            path.push(node);
            return true;
        }
    }
    false
}

/// Namespace declarations inherited from ancestors, nearest declaration wins.
fn namespaces_in_scope(root: &XmlNode, id: usize) -> Vec<(String, String)> {
    let mut path = Vec::new();
    find_path(root, id, &mut path);
    let mut namespaces: Vec<(String, String)> = Vec::new();
    // `path` is leaf → root; walk root → leaf so closer declarations override.
    for node in path.iter().rev() {
        for (key, value) in &node.attrs {
            let prefix = if key == "xmlns" {
                Some(String::new())
            } else {
                key.strip_prefix("xmlns:").map(str::to_string)
            };
            if let Some(prefix) = prefix {
                if let Some(existing) = namespaces.iter_mut().find(|(p, _)| *p == prefix) {
                    existing.1 = value.clone();
                } else {
                    namespaces.push((prefix, value.clone()));
                }
            }
        }
    }
    namespaces
}

fn escape_xml_attr(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '"' => out.push_str("&quot;"),
            '\t' => out.push_str("&#x9;"),
            '\n' => out.push_str("&#xA;"),
            '\r' => out.push_str("&#xD;"),
            _ => out.push(ch),
        }
    }
    out
}

fn escape_xml_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\r' => out.push_str("&#xD;"),
            _ => out.push(ch),
        }
    }
    out
}

fn normalize_xml_newlines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

fn collect_used_prefixes(node: &XmlNode, skip_signature: bool, out: &mut std::collections::BTreeSet<String>) {
    if skip_signature && node.local_name() == "Signature" {
        return;
    }
    if let Some((prefix, _)) = node.name.split_once(':') {
        out.insert(prefix.to_string());
    }
    for (key, _) in &node.attrs {
        if key == "xmlns" || key.starts_with("xmlns:") {
            continue;
        }
        if let Some((prefix, _)) = key.split_once(':') {
            out.insert(prefix.to_string());
        }
    }
    for child in &node.children {
        collect_used_prefixes(child, skip_signature, out);
    }
}

/// Conservative canonical serialization. See the limitations note above: this
/// is NOT standards-compliant C14N and is only required to be deterministic
/// and shared by the signer and verifier.
fn canonicalize_xml(node: &XmlNode, skip_signature: bool, inherited_ns: &[(String, String)]) -> String {
    if skip_signature && node.local_name() == "Signature" {
        return String::new();
    }

    let mut namespaces = inherited_ns.to_vec();
    for (key, value) in &node.attrs {
        let prefix = if key == "xmlns" {
            Some(String::new())
        } else {
            key.strip_prefix("xmlns:").map(str::to_string)
        };
        if let Some(prefix) = prefix {
            if let Some(existing) = namespaces.iter_mut().find(|(p, _)| *p == prefix) {
                existing.1 = value.clone();
            } else {
                namespaces.push((prefix, value.clone()));
            }
        }
    }
    let mut used = std::collections::BTreeSet::new();
    collect_used_prefixes(node, skip_signature, &mut used);
    let mut ns_out: Vec<(String, String)> = namespaces
        .into_iter()
        .filter(|(prefix, _)| used.contains(prefix))
        .collect();
    ns_out.sort_by(|a, b| a.0.cmp(&b.0));

    let mut attrs: Vec<(String, String)> = node
        .attrs
        .iter()
        .filter(|(key, _)| key != "xmlns" && !key.starts_with("xmlns:"))
        .cloned()
        .collect();
    attrs.sort_by(|a, b| a.0.cmp(&b.0));

    let mut out = String::new();
    out.push('<');
    out.push_str(&node.name);
    for (prefix, uri) in &ns_out {
        let key = if prefix.is_empty() {
            "xmlns".to_string()
        } else {
            format!("xmlns:{prefix}")
        };
        out.push(' ');
        out.push_str(&key);
        out.push_str("=\"");
        out.push_str(&escape_xml_attr(uri));
        out.push('"');
    }
    for (key, value) in &attrs {
        out.push(' ');
        out.push_str(key);
        out.push_str("=\"");
        out.push_str(&escape_xml_attr(value));
        out.push('"');
    }
    out.push('>');
    // Preserve character data (including indentation whitespace, as C14N does)
    // with newline normalization. Mixed content is simplified: all direct text
    // is emitted before child elements.
    let text = normalize_xml_newlines(&node.text);
    if !text.is_empty() {
        out.push_str(&escape_xml_text(&text));
    }
    for child in &node.children {
        out.push_str(&canonicalize_xml(child, skip_signature, &ns_out));
    }
    out.push_str("</");
    out.push_str(&node.name);
    out.push('>');
    out
}

/// Serialize a verified assertion with *local* element names so the existing
/// SAML parser (which matches `<NameID>` etc.) can consume it. Identity data
/// is deliberately read from this subtree, never from the whole response.
fn serialize_local_names(node: &XmlNode) -> String {
    let local = node.local_name();
    let mut out = format!("<{local}");
    for (key, value) in &node.attrs {
        out.push(' ');
        out.push_str(key);
        out.push_str("=\"");
        out.push_str(&escape_xml_attr(value));
        out.push('"');
    }
    out.push('>');
    let text = normalize_xml_newlines(&node.text);
    if !text.trim().is_empty() {
        out.push_str(&escape_xml_text(&text));
    }
    for child in &node.children {
        out.push_str(&serialize_local_names(child));
    }
    out.push_str("</");
    out.push_str(local);
    out.push('>');
    out
}

/// Test/support hook (hidden): canonicalize an element exactly as the verifier
/// does. Integration tests use it to produce signatures for self-signed IdP
/// certificates; it performs no trust decision and is not used by production
/// code paths other than the verifier's shared canonicalizer.
#[doc(hidden)]
pub fn canonicalize_saml_xml_for_test(
    xml_bytes: &[u8],
    target_local_name: &str,
    skip_signature: bool,
) -> Result<String, String> {
    let doc = parse_xml_document(xml_bytes)?;
    let mut matches = Vec::new();
    // The helper is also used in tests where the target element is the
    // document root, so include the root itself in addition to descendants.
    if doc.local_name() == target_local_name {
        matches.push(&doc);
    }
    descendants(&doc, target_local_name, &mut matches);
    let node = matches
        .first()
        .ok_or_else(|| format!("SAML XML has no <{target_local_name}> element"))?;
    Ok(canonicalize_xml(node, skip_signature, &namespaces_in_scope(&doc, node.id)))
}

/// Extract the pinned IdP certificate's RSA public key from a PEM bundle.
fn rsa_public_key_from_pem(pem: &str) -> Result<RsaPublicKey, String> {
    let (_, encoded) = parse_x509_pem(pem.as_bytes())
        .map_err(|err| format!("Invalid SAML IdP certificate PEM: {err:?}"))?;
    let certificate = encoded
        .parse_x509()
        .map_err(|err| format!("Invalid SAML IdP X.509 certificate: {err}"))?;
    match certificate
        .public_key()
        .parsed()
        .map_err(|err| format!("Invalid SAML IdP certificate public key: {err}"))?
    {
        x509_parser::public_key::PublicKey::RSA(rsa) => {
            let modulus = BoxedUint::from_be_slice_vartime(rsa.modulus);
            let exponent = BoxedUint::from_be_slice_vartime(rsa.exponent);
            RsaPublicKey::new(modulus, exponent)
                .map_err(|err| format!("Invalid SAML IdP RSA public key: {err}"))
        }
        _ => Err("SAML IdP certificate must carry an RSA key (RSA-SHA256 only)".to_string()),
    }
}

/// Verify a SAML assertion's enveloped signature against the pinned IdP cert.
/// Any failure rejects the assertion; no identity data is read on this path.
fn verify_saml_assertion_signature(xml_bytes: &[u8], cert_pem: &str) -> Result<(), String> {
    let doc = parse_xml_document(xml_bytes)?;

    let mut assertions = Vec::new();
    descendants(&doc, "Assertion", &mut assertions);
    if assertions.len() != 1 {
        return Err(format!(
            "SAML verification requires exactly one Assertion element (found {})",
            assertions.len()
        ));
    }
    let assertion = assertions[0];

    // Exactly one enveloped signature, located inside the assertion we consume.
    let mut signatures = Vec::new();
    descendants(assertion, "Signature", &mut signatures);
    if signatures.len() != 1 {
        return Err("SAML assertion must carry exactly one ds:Signature".to_string());
    }
    let signature = signatures[0];
    let signed_info = signature
        .child("SignedInfo")
        .ok_or("SAML signature has no SignedInfo")?;
    let signature_value = signature
        .child("SignatureValue")
        .ok_or("SAML signature has no SignatureValue")?;

    // Algorithm pinning: the ring of acceptable algorithms is exactly the one
    // subset implemented here (RSA-SHA256 over SHA-256, enveloped signature).
    let signature_method = signed_info
        .child("SignatureMethod")
        .and_then(|node| node.attr("Algorithm"))
        .ok_or("SAML SignedInfo has no SignatureMethod Algorithm")?;
    if signature_method != XMLDSIG_RSA_SHA256 {
        return Err(format!(
            "Unsupported SAML signature algorithm '{signature_method}'; only RSA-SHA256 is accepted"
        ));
    }
    let c14n_method = signed_info
        .child("CanonicalizationMethod")
        .and_then(|node| node.attr("Algorithm"))
        .ok_or("SAML SignedInfo has no CanonicalizationMethod Algorithm")?;
    if c14n_method != XML_EXC_C14N && c14n_method != XML_INC_C14N {
        return Err(format!("Unsupported SAML canonicalization algorithm '{c14n_method}'"));
    }

    let mut references = Vec::new();
    descendants(signed_info, "Reference", &mut references);
    if references.len() != 1 {
        return Err("SAML SignedInfo must contain exactly one Reference".to_string());
    }
    let reference = references[0];
    let digest_method = reference
        .child("DigestMethod")
        .and_then(|node| node.attr("Algorithm"))
        .ok_or("SAML Reference has no DigestMethod Algorithm")?;
    if digest_method != XMLENC_SHA256 {
        return Err(format!(
            "Unsupported SAML digest algorithm '{digest_method}'; only SHA-256 is accepted"
        ));
    }
    let transforms = reference
        .child("Transforms")
        .ok_or("SAML Reference has no Transforms")?;
    let transform_algs: Vec<&str> = transforms
        .children
        .iter()
        .filter(|child| child.local_name() == "Transform")
        .filter_map(|child| child.attr("Algorithm"))
        .collect();
    if !transform_algs.contains(&DS_ENVELOPED_SIGNATURE) {
        return Err("SAML Reference must apply the enveloped-signature transform".to_string());
    }
    for algorithm in &transform_algs {
        if *algorithm != DS_ENVELOPED_SIGNATURE
            && *algorithm != XML_EXC_C14N
            && *algorithm != XML_INC_C14N
        {
            return Err(format!("Unsupported SAML transform '{algorithm}'"));
        }
    }

    // Signature wrapping defence: the Reference MUST point at the assertion
    // whose identity claims we are about to consume.
    let uri = reference.attr("URI").ok_or("SAML Reference has no URI")?;
    let referenced_id = uri
        .strip_prefix('#')
        .ok_or("SAML Reference URI must be a local fragment")?;
    let assertion_id = assertion
        .attr("ID")
        .or_else(|| assertion.attr("Id"))
        .ok_or("SAML Assertion has no ID attribute")?;
    if referenced_id != assertion_id {
        return Err(
            "SAML Reference URI does not match the Assertion ID (possible signature wrapping)".to_string(),
        );
    }

    // Digest of the assertion with its enveloped signature removed.
    let assertion_c14n = canonicalize_xml(assertion, true, &namespaces_in_scope(&doc, assertion.id));
    let digest_value = reference
        .child("DigestValue")
        .ok_or("SAML Reference has no DigestValue")?;
    let expected_digest = base64_decode(&digest_value.text)?;
    let actual_digest = Sha256::digest(assertion_c14n.as_bytes());
    if expected_digest.as_slice() != actual_digest.as_slice() {
        return Err("SAML assertion digest mismatch (assertion was modified)".to_string());
    }

    // RSA-SHA256 signature over the canonicalized SignedInfo.
    let signed_info_c14n =
        canonicalize_xml(signed_info, false, &namespaces_in_scope(&doc, signed_info.id));
    let signature_bytes = base64_decode(&signature_value.text)?;
    let public_key = rsa_public_key_from_pem(cert_pem)?;
    let verifier = VerifyingKey::<Sha256>::new(public_key);
    let parsed_signature = RsaSignature::try_from(signature_bytes.as_slice())
        .map_err(|err| format!("Malformed SAML SignatureValue: {err}"))?;
    verifier
        .verify(signed_info_c14n.as_bytes(), &parsed_signature)
        .map_err(|_| "SAML signature does not verify against the configured IdP certificate".to_string())?;

    Ok(())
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
///
/// The release path verifies the enveloped signature against the pinned IdP
/// certificate, then (in `SsoManager::process_saml_assertion`) validates the
/// assertion's issuer, audience, recipient, InResponseTo, validity window and
/// replay status before any session is created. The debug-only unsigned escape
/// hatch skips signature verification but applies the identical claim checks.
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
            saml_idp_cert_pem: None,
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
        let db_path = dir.path().join("sso.db");
        let manager = SsoManager::new(db_path.clone());
        let mut config = sample_config();
        config.provider_type = "saml".to_string();
        manager.set_config(config).unwrap();
        let result = manager.process_saml_assertion("Zm9v");
        if cfg!(debug_assertions)
            && std::env::var("OPENLLM_ALLOW_UNSIGNED_SAML").ok().as_deref() == Some("1")
        {
            // Debug-only escape hatch: the parser runs, but "foo" is not XML.
            assert!(result.is_err());
        } else {
            let error = result.unwrap_err();
            assert!(
                error.contains("saml_idp_cert_pem"),
                "expected a missing-certificate rejection, got: {error}"
            );
        }
    }

    #[test]
    fn pkce_challenge_matches_rfc7636_test_vector() {
        // RFC 7636 Appendix B test vector.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            SsoManager::pkce_challenge_from_verifier(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let generated = SsoManager::generate_pkce_verifier();
        assert_eq!(generated.len(), 43, "32 random bytes → 43 base64url chars");
        assert!(generated.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn pkce_verifier_is_state_bound_and_single_use() {
        let dir = tempfile::tempdir().expect("tempdir");
        let manager = SsoManager::new(dir.path().join("sso.db"));
        assert!(manager.take_pkce_verifier("missing").is_err());
        let challenge = manager.issue_pkce_challenge("state-1").unwrap();
        assert!(manager.take_pkce_verifier("wrong-state").is_err());
        let verifier = manager.take_pkce_verifier("state-1").unwrap();
        assert_eq!(SsoManager::pkce_challenge_from_verifier(&verifier), challenge);
        // Replay is rejected; the state single-use guard remains independent.
        assert!(manager.take_pkce_verifier("state-1").is_err());
        assert!(manager.consume_pending_state("state-1").is_err());
        manager
            .pending_state
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .replace("state-1".to_string());
        assert!(manager.consume_pending_state("state-1").is_ok());
    }

    #[test]
    fn saml_canonicalization_sorts_attributes_and_normalizes_newlines() {
        let compact = br#"<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_a"><saml:Issuer>idp</saml:Issuer></saml:Assertion>"#;
        let reordered = br#"<saml:Assertion ID="_a" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"><saml:Issuer>idp</saml:Issuer></saml:Assertion>"#;
        let a = canonicalize_saml_xml_for_test(compact, "Assertion", true).unwrap();
        let b = canonicalize_saml_xml_for_test(reordered, "Assertion", true).unwrap();
        assert_eq!(a, b, "attribute order must not change the digest input");
        assert!(a.contains("xmlns:saml="));
        assert!(!a.contains("Signature"));

        let crlf = b"<Assertion ID=\"_a\">text\r\nmore</Assertion>";
        let lf = b"<Assertion ID=\"_a\">text\nmore</Assertion>";
        assert_eq!(
            canonicalize_saml_xml_for_test(crlf, "Assertion", true).unwrap(),
            canonicalize_saml_xml_for_test(lf, "Assertion", true).unwrap()
        );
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


