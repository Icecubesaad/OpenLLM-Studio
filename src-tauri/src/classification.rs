//! Data classification + "Data Never Crosses" routing (feature G1).
//!
//! Sensitive content is detected locally with conservative regex patterns and
//! mapped to a routing decision in Rust — never in the renderer. A confidential
//! classification is refused on any non-local provider unless an administrator
//! has explicitly opted in via [`RoutingPolicy::allow_cloud_for_confidential`]
//! *and* the provider appears in the allowlist.
//!
//! The policy is persisted defensively in SQLite: a missing/unreadable table
//! falls back to the closed default instead of silently permitting cloud egress.

use crate::audit_logger::AuditSeverity;
use crate::error::AppError;
use regex::Regex;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::OnceLock;

/// Sensitivity label attached to a prompt or document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sensitivity {
    /// Explicitly marked as public / unclassified.
    Public,
    /// Default for ordinary conversation and agent content.
    Internal,
    /// PHI/PII/IP. Must stay local unless an explicit policy override exists.
    Confidential,
}

impl Sensitivity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Sensitivity::Public => "public",
            Sensitivity::Internal => "internal",
            Sensitivity::Confidential => "confidential",
        }
    }
}

impl std::fmt::Display for Sensitivity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::str::FromStr for Sensitivity {
    type Err = AppError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value.trim().to_ascii_lowercase().as_str() {
            "public" | "unclassified" => Ok(Sensitivity::Public),
            "internal" => Ok(Sensitivity::Internal),
            "confidential" | "phi" | "pii" | "restricted" => Ok(Sensitivity::Confidential),
            other => Err(AppError::ParseError(format!(
                "Unknown sensitivity label: {other}"
            ))),
        }
    }
}

/// Compiled detection patterns. Built once; `regex` construction never fails
/// for the fixed literals below.
struct Patterns {
    public_label: Regex,
    email: Regex,
    phone: Regex,
    ssn: Regex,
    mrn: Regex,
    icd: Regex,
    sensitive_keyword: Regex,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| Patterns {
        // An explicit classification label, e.g. "[public]" or "classification: public".
        public_label: Regex::new(r"(?im)^\s*(?:\[|classification\s*[:=]\s*)?public\b").unwrap(),
        email: Regex::new(r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b").unwrap(),
        // NANP-style numbers with optional +1 and common separators.
        phone: Regex::new(r"(?i)\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b")
            .unwrap(),
        ssn: Regex::new(r"\b\d{3}-\d{2}-\d{4}\b").unwrap(),
        mrn: Regex::new(
            r"(?i)\b(?:mrn|medical\s+record\s*(?:number|no\.?|#))\s*[:#]?\s*[A-Z0-9-]{4,}\b",
        )
        .unwrap(),
        // ICD-9/10/11 codes, labelled or in bare `E11.9` form.
        icd: Regex::new(
            r"(?i)(?:\bicd[-\s]?(?:10|9|11)?(?:-cm)?\s*(?:code\s*)?[:#]?\s*[A-TV-Z]\d{2}(?:\.\d{1,4})?\b)|\b[A-TV-Z]\d{2}\.\d{1,4}\b",
        )
        .unwrap(),
        sensitive_keyword: Regex::new(
            r"(?i)\b(?:phi|protected\s+health\s+information|confidential|hipaa|diagnos(?:is|es)|patient\s+(?:name|id|record))\b",
        )
        .unwrap(),
    })
}

/// Classify free text. Pure and side-effect free so it is safe to call on every
/// prompt before a model/provider is chosen.
///
/// Empty text defaults to `Internal` (the conservative product default); an
/// explicit public label is the only way to reach `Public`. Any PHI/PII pattern
/// or sensitive keyword escalates to `Confidential`.
#[tauri::command]
pub fn classify_text(text: &str) -> Sensitivity {
    if text.trim().is_empty() {
        return Sensitivity::Internal;
    }
    let p = patterns();
    if p.email.is_match(text)
        || p.phone.is_match(text)
        || p.ssn.is_match(text)
        || p.mrn.is_match(text)
        || p.icd.is_match(text)
        || p.sensitive_keyword.is_match(text)
    {
        return Sensitivity::Confidential;
    }
    if p.public_label.is_match(text) {
        return Sensitivity::Public;
    }
    Sensitivity::Internal
}

/// Which data classes a provider is allowed to receive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingPolicy {
    /// Explicit opt-in required before confidential data may leave the device.
    pub allow_cloud_for_confidential: bool,
    /// Provider data-class tokens (e.g. `local`, `on-prem`, `cloud`).
    pub allowed_providers: Vec<String>,
}

impl Default for RoutingPolicy {
    fn default() -> Self {
        Self {
            allow_cloud_for_confidential: false,
            // On-prem/on-device providers are local in the Data Never Crosses
            // sense; only remote cloud providers are refused by default.
            allowed_providers: vec![
                "local".to_string(),
                "on-prem".to_string(),
                "onprem".to_string(),
            ],
        }
    }
}

/// Tokens that describe inference on hardware controlled by the organisation.
fn is_local_provider(class: &str) -> bool {
    matches!(
        class,
        "local"
            | "localhost"
            | "onprem"
            | "on-prem"
            | "on_prem"
            | "device"
            | "embedded"
            | "airgap"
            | "air-gapped"
            | "air_gapped"
            | "llama.cpp"
            | "ollama"
            | "vllm-local"
    )
}

/// Decide whether a payload of `sensitivity` may be sent to `provider_data_class`.
///
/// Fails closed: an empty provider class, an empty allowlist, or an unknown
/// provider are all rejected rather than treated as implicitly allowed.
pub fn route(
    sensitivity: Sensitivity,
    provider_data_class: &str,
    policy: &RoutingPolicy,
) -> Result<(), AppError> {
    let class = provider_data_class.trim().to_ascii_lowercase();
    if class.is_empty() {
        return Err(AppError::RuntimeError(
            "Routing denied: provider data class is empty".to_string(),
        ));
    }

    if !policy
        .allowed_providers
        .iter()
        .any(|allowed| allowed.trim().eq_ignore_ascii_case(&class))
    {
        return Err(AppError::RuntimeError(format!(
            "Routing denied: provider '{class}' is not in the routing allowlist"
        )));
    }

    if sensitivity == Sensitivity::Confidential
        && !is_local_provider(&class)
        && !policy.allow_cloud_for_confidential
    {
        return Err(AppError::RuntimeError(format!(
            "Data Never Crosses: confidential content may only route to local providers; \
             '{class}' is remote and allow_cloud_for_confidential is disabled"
        )));
    }

    Ok(())
}

/// Enforced model-call gate: classify the prompt, apply the persisted routing
/// policy, and emit a signed `routing_decision` receipt — allow *or* deny.
///
/// This is the function every model-call choke point must call. It never falls
/// back silently: a deny is returned as an `AppError` naming both the detected
/// classification and the policy reason. The receipt is best-effort (a locked
/// or missing database must not turn a deny into an allow), but the routing
/// decision itself is always enforced.
/// Trusted identity context attached to a model-call receipt.
///
/// Values here must come from server-side state, never from renderer input.
/// Missing fields stay `None`; the verifier records which ones were omitted in
/// `details.identity_omitted` so an unattributed receipt cannot be mistaken for
/// an attributed one. `actor_id` is filled from the RBAC resolver when the
/// caller does not have a more authoritative identity (e.g. a gateway key
/// principal).
#[derive(Debug, Default, Clone, Copy)]
pub struct RoutingIdentity<'a> {
    pub actor_id: Option<&'a str>,
    pub gateway_key_id: Option<&'a str>,
    pub session_id: Option<&'a str>,
    pub conversation_id: Option<&'a str>,
    pub correlation_id: Option<&'a str>,
    pub model_id: Option<&'a str>,
}

/// Backwards-compatible entry point: no identity is available at the caller.
pub fn enforce_model_call_routing(
    db_path: Option<&Path>,
    text: &str,
    provider_data_class: &str,
    provider: &str,
) -> Result<Sensitivity, AppError> {
    enforce_model_call_routing_with_identity(
        db_path,
        text,
        provider_data_class,
        provider,
        RoutingIdentity::default(),
    )
}

/// Enforced model-call gate with an identity-bound receipt.
///
/// The routing decision is identical to [`enforce_model_call_routing`]; this
/// variant only enriches the signed receipt with the identities the trusted
/// caller actually holds plus a SHA-256 digest of the classified text. A fresh
/// correlation id is minted when the caller has no shared one so that later
/// receipts can be tied to this decision.
pub fn enforce_model_call_routing_with_identity(
    db_path: Option<&Path>,
    text: &str,
    provider_data_class: &str,
    provider: &str,
    identity: RoutingIdentity<'_>,
) -> Result<Sensitivity, AppError> {
    let sensitivity = classify_text(text);
    let policy = db_path.map(load_routing_policy).unwrap_or_default();
    let decision = route(sensitivity, provider_data_class, &policy);

    // Always name BOTH the detected classification and the concrete policy
    // reason — a bare "not in allowlist" message would hide why the content was
    // classified in the first place.
    let denial = decision.as_ref().err().map(|error| {
        format!(
            "Data Never Crosses: {sensitivity} content cannot be sent to \
             {provider_data_class} provider '{provider}': {error}"
        )
    });
    let (verdict, reason) = match &denial {
        Some(reason) => ("deny", reason.clone()),
        None => (
            "allow",
            format!(
                "Allowed {sensitivity} content to {provider_data_class} provider '{provider}'"
            ),
        ),
    };

    let conn = db_path.and_then(|path| Connection::open(path).ok());
    let actor = identity
        .actor_id
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .or_else(|| {
            conn.as_ref().and_then(|conn| {
                let claim = crate::team_host::rbac::resolve_authoritative_claim(conn);
                (!claim.trim().is_empty()).then_some(claim)
            })
        });
    let correlation_id = identity
        .correlation_id
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let mut omitted = Vec::new();
    if actor.is_none() {
        omitted.push("actor_id");
    }
    if identity.gateway_key_id.is_none() {
        omitted.push("gateway_key_id");
    }
    if identity.session_id.is_none() {
        omitted.push("session_id");
    }
    if identity.conversation_id.is_none() {
        omitted.push("conversation_id");
    }
    if identity.model_id.is_none() {
        omitted.push("model_id");
    }

    let prompt_hash = {
        let mut hasher = Sha256::new();
        hasher.update(text.as_bytes());
        hex::encode(hasher.finalize())
    };
    let nullable = |value: Option<&str>| match value {
        Some(value) if !value.trim().is_empty() => json!(value),
        _ => serde_json::Value::Null,
    };
    let details = json!({
        "sensitivity": sensitivity.as_str(),
        "provider": provider,
        "provider_data_class": provider_data_class,
        "reason": reason,
        "model_id": nullable(identity.model_id),
        "prompt_hash": prompt_hash,
        "gateway_key_id": nullable(identity.gateway_key_id),
        "correlation_id": correlation_id,
        "identity_omitted": omitted,
    })
    .to_string();

    if let Some(conn) = conn.as_ref() {
        let _ = crate::audit_logger::log_receipt(
            conn,
            "routing_decision",
            if decision.is_ok() {
                AuditSeverity::Info
            } else {
                AuditSeverity::Critical
            },
            actor.as_deref(),
            identity.session_id,
            identity.conversation_id,
            Some(&correlation_id),
            Some("model_call"),
            Some(verdict),
            &details,
        );
    }

    match denial {
        Some(reason) => Err(AppError::RuntimeError(reason)),
        None => Ok(sensitivity),
    }
}

// ── Defensive SQLite persistence ────────────────────────────────────────────

const POLICY_TABLE_SQL: &str = "CREATE TABLE IF NOT EXISTS routing_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    allow_cloud_for_confidential INTEGER NOT NULL DEFAULT 0,
    allowed_providers TEXT NOT NULL DEFAULT '[\"local\"]'
)";

fn ensure_policy_table(conn: &Connection) -> Result<(), AppError> {
    // Parent directories are created by save_routing_policy before opening.
    conn.execute_batch(POLICY_TABLE_SQL)?;
    Ok(())
}

/// Load the persisted routing policy. Any problem (missing table, corrupt JSON,
/// locked database) yields the closed default — never an open policy.
pub fn load_routing_policy(db_path: &Path) -> RoutingPolicy {
    let fallback = RoutingPolicy::default();
    if !db_path.is_file() {
        return fallback;
    }
    let Ok(conn) = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return fallback;
    };
    let Ok((allow_cloud, providers_json)) = conn.query_row(
        "SELECT allow_cloud_for_confidential, allowed_providers FROM routing_policy WHERE id = 1",
        [],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
    ) else {
        return fallback;
    };
    let Ok(allowed_providers) = serde_json::from_str::<Vec<String>>(&providers_json) else {
        return fallback;
    };
    RoutingPolicy {
        allow_cloud_for_confidential: allow_cloud != 0,
        allowed_providers,
    }
}

/// Persist the policy, creating the table defensively on first write.
pub fn save_routing_policy(db_path: &Path, policy: &RoutingPolicy) -> Result<(), AppError> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let conn = Connection::open(db_path)?;
    ensure_policy_table(&conn)?;
    let providers_json = serde_json::to_string(&policy.allowed_providers)?;
    conn.execute(
        "INSERT INTO routing_policy (id, allow_cloud_for_confidential, allowed_providers)
         VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET
             allow_cloud_for_confidential = excluded.allow_cloud_for_confidential,
             allowed_providers = excluded.allowed_providers",
        params![policy.allow_cloud_for_confidential as i64, providers_json],
    )?;
    Ok(())
}

// ── Tauri commands ──────────────────────────────────────────────────────────

/// Classify text supplied by the renderer. Registered as `classify_text`.
/// The pure Rust function of the same name is used by the enforcement path.

#[tauri::command]
pub fn get_routing_policy(db_path: tauri::State<'_, std::path::PathBuf>) -> RoutingPolicy {
    load_routing_policy(db_path.as_path())
}

/// Verify that the caller may change the routing policy.
///
/// The actor is never taken from a renderer argument: under governance the
/// signed licence is authoritative (see
/// [`crate::team_host::rbac::resolve_authoritative_claim`]), so a webview cannot
/// claim an admin email to flip `allow_cloud_for_confidential`. Ungoverned
/// installs keep the historical local-operator allow via
/// `require_actor_permission`. This mirrors `egress::require_egress_admin`.
pub fn require_routing_policy_admin(db_path: &Path) -> Result<(), String> {
    let conn = crate::team_host::rbac::open_governance_db(db_path)?;
    let actor = crate::team_host::rbac::resolve_authoritative_claim(&conn);
    crate::team_host::rbac::require_actor_permission(
        &conn,
        &actor,
        crate::team_host::rbac::Permission::PolicyWrite,
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_routing_policy(
    db_path: tauri::State<'_, std::path::PathBuf>,
    policy: RoutingPolicy,
) -> Result<(), String> {
    require_routing_policy_admin(db_path.as_path())?;
    save_routing_policy(db_path.as_path(), &policy).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phi_text_is_confidential() {
        let text = "Patient Jane Doe, email jane@example.com, MRN: 884219, \
                    ICD-10 code E11.9. This is PHI and must remain confidential.";
        assert_eq!(classify_text(text), Sensitivity::Confidential);
        // Individual pattern families also trigger the escalation.
        assert_eq!(classify_text("ssn 123-45-6789"), Sensitivity::Confidential);
        assert_eq!(
            classify_text("call me at (415) 555-0132"),
            Sensitivity::Confidential
        );
        assert_eq!(
            classify_text("this document is confidential"),
            Sensitivity::Confidential
        );
    }

    #[test]
    fn plain_and_labelled_text_are_not_confidential() {
        assert_eq!(classify_text(""), Sensitivity::Internal);
        assert_eq!(
            classify_text("What is the capital of France?"),
            Sensitivity::Internal
        );
        assert_eq!(classify_text("[public] release notes"), Sensitivity::Public);
    }

    #[test]
    fn cloud_provider_is_rejected_for_confidential_data() {
        let policy = RoutingPolicy::default();
        assert!(route(Sensitivity::Confidential, "cloud", &policy).is_err());
        assert!(route(Sensitivity::Internal, "cloud", &policy).is_err());
        assert!(route(Sensitivity::Confidential, "local", &policy).is_ok());
        assert!(route(Sensitivity::Confidential, "on-prem", &policy).is_ok());
    }

    #[test]
    fn explicit_opt_in_allows_allowlisted_cloud_provider() {
        let policy = RoutingPolicy {
            allow_cloud_for_confidential: true,
            allowed_providers: vec!["local".to_string(), "cloud".to_string()],
        };
        assert!(route(Sensitivity::Confidential, "cloud", &policy).is_ok());
        assert!(route(Sensitivity::Confidential, "aws-bedrock", &policy).is_err());
    }

    #[test]
    fn policy_round_trips_through_sqlite() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("routing.db");
        let policy = RoutingPolicy {
            allow_cloud_for_confidential: true,
            allowed_providers: vec!["local".into(), "on-prem".into()],
        };
        save_routing_policy(&db, &policy).unwrap();
        assert_eq!(load_routing_policy(&db), policy);

        // Missing database always yields the closed default.
        assert_eq!(
            load_routing_policy(&dir.path().join("missing.db")),
            RoutingPolicy::default()
        );
    }
}
