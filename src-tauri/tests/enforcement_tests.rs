//! Round-3 enforcement regressions: compliance promises must be enforced in
//! Rust, not just advertised in the UI. All tests are hermetic — no network,
//! no real credentials, no app-data writes beyond a temp directory.

use ed25519_dalek::SigningKey;
use openllm_studio_lib::classification::{self, RoutingPolicy};
use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::notary::{self, NotaryDecision};
use openllm_studio_lib::providers::{
    self, AuthMode, DataClass, OpenAiCompatibleProvider, ProviderKind,
};
use rusqlite::Connection;
use serde_json::json;
use std::sync::{Arc, Mutex};

/// Serializes tests that mutate the process-global egress policy.
static POLICY_LOCK: Mutex<()> = Mutex::new(());

const PHI_TEXT: &str =
    "Patient Jane Doe, MRN: 884219, ICD-10 E11.9. This is PHI and must remain confidential.";

fn receipt_at(db: &std::path::Path) -> (String, String, String) {
    let conn = Connection::open(db).expect("open audit db");
    conn.query_row(
        "SELECT tool_name, COALESCE(decision, ''), details FROM audit_events \
         WHERE event_type = 'routing_decision' ORDER BY id DESC LIMIT 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .expect("routing_decision receipt must be written")
}

// ---------------------------------------------------------------------------
// Classification enforcement at the model-call choke point
// ---------------------------------------------------------------------------

#[test]
fn confidential_plus_cloud_denied_at_model_call_with_receipt() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("app.db");

    let denied = classification::enforce_model_call_routing(
        Some(&db),
        PHI_TEXT,
        "cloud",
        "openrouter",
    )
    .expect_err("confidential content must never be routed to a cloud provider");
    let message = denied.to_string();
    assert!(
        message.contains("confidential") && message.contains("Data Never Crosses"),
        "error must name the classification and the policy reason: {message}"
    );

    let (tool, decision, details_json) = receipt_at(&db);
    assert_eq!(tool, "model_call");
    assert_eq!(decision, "deny");
    let details: serde_json::Value = serde_json::from_str(&details_json).expect("receipt JSON");
    assert_eq!(details["sensitivity"], "confidential");
    assert_eq!(details["provider"], "openrouter");
    assert_eq!(details["provider_data_class"], "cloud");
    assert!(details["reason"].as_str().unwrap().contains("Data Never Crosses"));

    // An explicit administrator opt-in plus allowlist makes the same call legal
    // and still emits an allow receipt.
    classification::save_routing_policy(
        &db,
        &RoutingPolicy {
            allow_cloud_for_confidential: true,
            allowed_providers: vec!["local".into(), "cloud".into()],
        },
    )
    .expect("save policy");
    classification::enforce_model_call_routing(Some(&db), PHI_TEXT, "cloud", "openrouter")
        .expect("opted-in cloud routing must succeed");
    let (_, decision, details_json) = receipt_at(&db);
    assert_eq!(decision, "allow");
    let details: serde_json::Value = serde_json::from_str(&details_json).expect("receipt JSON");
    assert_eq!(details["sensitivity"], "confidential");
}

#[test]
fn provider_data_class_is_derived_from_text_not_caller_input() {
    assert_eq!(
        providers::data_class_from_text(PHI_TEXT),
        DataClass::Confidential
    );
    assert_eq!(
        providers::data_class_from_text("What is the capital of France?"),
        DataClass::Internal
    );
}

// ---------------------------------------------------------------------------
// Egress enforcement at provider_chat
// ---------------------------------------------------------------------------

#[tokio::test]
async fn egress_denial_blocks_provider_chat() {
    let _guard = POLICY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("app.db");

    // Let the classification gate through so the test isolates egress. This
    // also proves the egress check happens after (and in addition to) routing.
    classification::save_routing_policy(
        &db,
        &RoutingPolicy {
            allow_cloud_for_confidential: true,
            allowed_providers: vec!["local".into(), "cloud".into()],
        },
    )
    .expect("save policy");
    egress::set_egress_db_path(&db);
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec![],
        deny_all: true,
    });

    let id = format!("enforcement-test-{}", uuid::Uuid::new_v4());
    let provider = OpenAiCompatibleProvider::new(
        id.clone(),
        "https://blocked.invalid/v1",
        "test-model",
        None,
        AuthMode::None,
        DataClass::Internal,
    );
    providers::global_registry()
        .lock()
        .expect("registry lock")
        .register_with_model(ProviderKind::Cloud, Arc::new(provider), "test-model")
        .expect("register test provider");

    // The caller lies about data_class ("public"); the Rust gate ignores it.
    let result = providers::provider_chat(
        Some(id.clone()),
        json!({
            "messages": [{ "role": "user", "content": "A harmless internal question." }]
        }),
        Some("public".into()),
    )
    .await;

    let error = result.expect_err("provider_chat must be blocked by egress policy");
    assert!(
        error.contains("Egress denied"),
        "expected an egress-denied error, got: {error}"
    );

    providers::global_registry()
        .lock()
        .expect("registry lock")
        .remove(&id);
    egress::set_egress_policy(EgressPolicy::default());
}

// ---------------------------------------------------------------------------
// Notary verify-before-load
// ---------------------------------------------------------------------------

#[test]
fn notary_deny_refuses_binary_or_model_load() {
    let key = SigningKey::from_bytes(&[3u8; 32]);
    let dir = tempfile::tempdir().expect("tempdir");
    let artifact = dir.path().join("llama-server.exe");
    std::fs::write(&artifact, b"original signed bytes").expect("write artifact");

    let record = notary::sign_record_with_key(&artifact, "enforcement-test", &key).expect("sign");
    notary::write_sidecar(&record).expect("write sidecar");

    // Tamper with the bytes after signing: verification must deny the load.
    std::fs::write(&artifact, b"attacker-controlled bytes").expect("tamper");
    let decision = notary::verify_before_load(&artifact, None).expect("verify");
    assert!(decision.is_denied(), "expected Deny, got {decision:?}");
    let error = notary::enforce_decision(&decision).expect_err("Deny must refuse the load");
    assert!(
        error.to_string().contains("refused to load"),
        "unexpected error: {error}"
    );

    // An expected hash from a signed manifest is enforced independently of any
    // sidecar, so a mismatch also produces a Deny.
    let mismatch = notary::verify_before_load(&artifact, Some(&"00".repeat(32)))
        .expect("verify with manifest hash");
    assert!(mismatch.is_denied());
    assert!(notary::enforce_decision(&mismatch).is_err());
}

#[test]
fn no_sidecar_warns_and_proceeds() {
    let dir = tempfile::tempdir().expect("tempdir");
    let artifact = dir.path().join("model.gguf");
    std::fs::write(&artifact, b"GGUF development artifact").expect("write artifact");

    let decision = notary::verify_before_load(&artifact, None).expect("verify without sidecar");
    assert!(
        matches!(decision, NotaryDecision::Warn { .. }),
        "expected Warn with no sidecar, got {decision:?}"
    );
    assert!(
        notary::enforce_decision(&decision).is_ok(),
        "Warn must keep the dev flow working"
    );
}
