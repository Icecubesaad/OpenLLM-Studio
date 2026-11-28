//! Regression tests for the P1 security-hardening fixes:
//! parsed-host egress checks, renderer-safe secret metadata, fail-closed D1,
//! crash-log redaction, persisted/validated SSO config, and evidence gating.

use openllm_studio_lib::{app_logging, d1_client, egress, it_admin, secret_vault, sso};
use std::sync::Mutex;

/// Serializes tests that touch the process-global egress policy.
static EGRESS_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn egress_allowlist_uses_parsed_hosts_not_substrings() {
    let _guard = EGRESS_LOCK.lock().unwrap();
    egress::set_egress_policy(egress::EgressPolicy {
        enabled: true,
        allowlist: vec!["example.com".to_string()],
        deny_all: false,
    });

    assert!(!egress::egress_allowed("https://evil-example.com"));
    assert!(!egress::egress_allowed("https://example.com.evil.test"));
    assert!(egress::egress_allowed("https://example.com/some/path?q=1"));

    egress::set_egress_policy(egress::EgressPolicy::default());
}

#[test]
fn secret_summary_is_metadata_only() {
    let full_key = "sk-live-abcdefghijklmnopqrstuvwxyz";
    let summary = secret_vault::SecretSummary {
        name: "openai".to_string(),
        set: true,
        masked: Some(format!("sk-…{}", &full_key[full_key.len() - 4..])),
        updated_at: Some(1_700_000_000),
    };
    let json = serde_json::to_string(&summary).unwrap();

    assert!(json.contains("\"name\":\"openai\""));
    assert!(json.contains("\"set\":true"));
    assert!(json.contains("\"masked\""));
    assert!(json.contains("\"updatedAt\""));
    assert!(!json.contains(full_key));
    assert!(!json.contains("abcdefghijklmnopqrstuvwxyz"));

    // The backend resolver rejects unknown names before touching the vault.
    assert!(secret_vault::resolve_app_secret("not-a-provider").is_err());
}

#[test]
fn d1_client_never_embeds_a_credential() {
    let client = d1_client::D1Client::new();
    let runtime_token = std::env::var("OPENLLM_D1_API_TOKEN")
        .ok()
        .filter(|value| !value.is_empty());
    let legacy_token = std::env::var("OPENLLM_D1_READ_TOKEN")
        .ok()
        .filter(|value| !value.is_empty());

    if runtime_token.is_none()
        && legacy_token.is_none()
        && option_env!("OPENLLM_D1_API_TOKEN").is_none()
    {
        assert!(
            !client.has_api_token(),
            "D1 client must fail closed when no token is configured"
        );
    }
}

#[test]
fn crash_log_redacts_api_keys() {
    let key = "sk-proj-A1B2C3D4E5F6G7H8I9J0K1L2";
    let dirty = format!("request failed with api_key: {key} at provider");
    let clean = app_logging::sanitize_crash_log(&dirty);
    assert!(!clean.contains(key));
    assert!(clean.contains("[REDACTED]"));
}

#[test]
fn sso_config_is_validated_and_survives_restart() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("sso.db");
    let config = sso::SsoConfig {
        provider_type: "oidc".to_string(),
        provider_name: "Okta".to_string(),
        issuer_url: "https://idp.example.com".to_string(),
        client_id: "client-123".to_string(),
        client_secret: Some("secret".to_string()),
        redirect_uri: "https://app.example.com/auth/callback".to_string(),
        scopes: vec!["openid".to_string()],
        group_tier_mapping: std::collections::HashMap::new(),
        enforce_sso: true,
        saml_idp_cert_pem: None,
    };

    sso::validate_sso_config(&config).unwrap();
    assert!(
        sso::validate_sso_config_with_expected(&config, Some("https://app.example.com/other"))
            .is_err()
    );

    let manager = sso::SsoManager::new(db_path.clone());
    manager.set_config(config.clone()).unwrap();
    drop(manager);

    let restarted = sso::SsoManager::new(db_path);
    assert_eq!(restarted.get_config(), Some(config));
    assert!(restarted.is_enabled());
}

#[test]
fn evidence_exports_require_admin_once_governed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("governance.db");

    // Standalone behaviour is preserved.
    it_admin::require_compliance_export(&db_path).unwrap();

    let conn = rusqlite::Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS user_profile (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS team_members (
             id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
             role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
             joined_at TEXT NOT NULL
         );",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO team_members (id, email, name, role, status, joined_at)
         VALUES ('m1', 'viewer@example.com', 'Viewer', 'viewer', 'active', '1')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_profile (id, email) VALUES (1, 'viewer@example.com')",
        [],
    )
    .unwrap();
    assert!(it_admin::require_compliance_export_for_conn(&conn).is_err());

    conn.execute("UPDATE team_members SET role = 'admin' WHERE id = 'm1'", [])
        .unwrap();
    assert!(it_admin::require_compliance_export_for_conn(&conn).is_ok());
}
