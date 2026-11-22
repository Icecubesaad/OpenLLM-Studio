//! C2/C5 regression tests: SigV4, data-class routing, signed S3 bundles.
//! No network access and no real cloud credentials are used.

use chrono::{TimeZone, Utc};
use ed25519_dalek::SigningKey;
use openllm_studio_lib::cloud_registry::{self, CloudRegistryConfig};
use openllm_studio_lib::notary;
use openllm_studio_lib::providers::{
    sigv4_sign, AuthMode, AwsCredentials, DataClass, OpenAiCompatibleProvider, ProviderKind,
    ProviderRegistry, SigV4Request,
};
use serde_json::json;
use std::sync::Arc;

// ---------------------------------------------------------------------------
// SigV4 known vector — AWS "Example: GET" from the SigV4 documentation
// ---------------------------------------------------------------------------

#[test]
fn sigv4_matches_aws_documentation_known_vector() {
    let credentials = AwsCredentials {
        access_key_id: "AKIAIOSFODNN7EXAMPLE".to_string(),
        secret_access_key: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY".to_string(),
        session_token: None,
    };
    let headers = [("content-type", "application/x-www-form-urlencoded; charset=utf-8")];
    let signed = sigv4_sign(&SigV4Request {
        method: "GET",
        host: "iam.amazonaws.com",
        canonical_uri: "/",
        canonical_query: "Action=ListUsers&Version=2010-05-08",
        headers: &headers,
        payload: b"",
        region: "us-east-1",
        service: "iam",
        credentials: &credentials,
        timestamp: Utc.with_ymd_and_hms(2015, 8, 30, 12, 36, 0).single().unwrap(),
    });

    assert_eq!(
        signed.canonical_request_hash,
        "f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59"
    );
    assert_eq!(
        signed.signature,
        "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
    );
    assert_eq!(
        signed.authorization,
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20150830/us-east-1/iam/aws4_request, \
         SignedHeaders=content-type;host;x-amz-date, \
         Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
    );
    assert_eq!(signed.signed_headers, "content-type;host;x-amz-date");
    assert!(!format!("{credentials:?}").contains("wJalr"));
}

// ---------------------------------------------------------------------------
// Data-class routing ("Data Never Crosses")
// ---------------------------------------------------------------------------

fn fixture_registry() -> ProviderRegistry {
    let mut registry = ProviderRegistry::new();
    let cloud = OpenAiCompatibleProvider::new(
        "company-gateway",
        "https://gateway.example.com/v1",
        "gpt-4o",
        Some("sk-test".to_string()),
        AuthMode::ApiKey,
        DataClass::Internal,
    );
    registry
        .register_with_model(ProviderKind::Cloud, Arc::new(cloud), "gpt-4o")
        .unwrap();

    let local = OpenAiCompatibleProvider::new(
        "local-vllm",
        "http://127.0.0.1:8000/v1",
        "llama3.2:1b",
        None,
        AuthMode::None,
        DataClass::Confidential,
    );
    registry
        .register_with_model(ProviderKind::Local, Arc::new(local), "llama3.2:1b")
        .unwrap();
    registry
}

#[test]
fn confidential_data_is_never_routed_to_a_cloud_provider() {
    let registry = fixture_registry();

    assert!(registry.route_decision("company-gateway", DataClass::Public).is_ok());
    assert!(registry.route_decision("company-gateway", DataClass::Internal).is_ok());

    let error = registry
        .route_decision("company-gateway", DataClass::Confidential)
        .unwrap_err()
        .to_string();
    assert!(error.contains("Data Never Crosses"), "unexpected error: {error}");
    assert!(error.contains("company-gateway"));

    // A mislabelled request JSON cannot downgrade the authoritative class,
    // whether it names the cloud provider explicitly or not.
    let explicit_request = json!({
        "provider": "company-gateway",
        "data_class": "public",
        "messages": [{ "role": "user", "content": "PHI" }]
    });
    assert!(registry
        .select(&explicit_request, DataClass::Confidential)
        .is_err());

    let request = json!({
        "data_class": "public",
        "messages": [{ "role": "user", "content": "PHI" }]
    });
    assert_eq!(
        registry.select(&request, DataClass::Confidential).unwrap(),
        "local-vllm"
    );
    assert_eq!(
        registry.select(&request, DataClass::Internal).unwrap(),
        "company-gateway"
    );
}

#[test]
fn policy_flags_block_cloud_for_internal_and_force_local_only() {
    let mut registry = fixture_registry();
    registry.policy_mut().allow_cloud_for_internal = false;
    assert!(registry
        .route_decision("company-gateway", DataClass::Internal)
        .is_err());
    assert_eq!(
        registry
            .select(&json!({}), DataClass::Internal)
            .unwrap(),
        "local-vllm"
    );

    registry.policy_mut().allow_cloud_for_internal = true;
    registry.policy_mut().force_local_only = true;
    assert!(registry
        .route_decision("company-gateway", DataClass::Public)
        .is_err());

    registry.policy_mut().force_local_only = false;
    registry
        .policy_mut()
        .blocked_provider_ids
        .insert("company-gateway".to_string());
    assert!(registry
        .route_decision("company-gateway", DataClass::Public)
        .is_err());
}

#[test]
fn confidential_registration_of_a_cloud_provider_is_capped() {
    let mut registry = ProviderRegistry::new();
    let cloud = OpenAiCompatibleProvider::new(
        "overclaimed",
        "https://gateway.example.com/v1",
        "gpt-4o",
        Some("sk-test".to_string()),
        AuthMode::ApiKey,
        DataClass::Confidential,
    );
    registry
        .register_with_model(ProviderKind::Cloud, Arc::new(cloud), "gpt-4o")
        .unwrap();
    // Even a provider registered with Confidential clearance is blocked by
    // its Cloud deployment kind.
    assert!(registry
        .route_decision("overclaimed", DataClass::Confidential)
        .is_err());
}

// ---------------------------------------------------------------------------
// Signed S3 model bundle verification
// ---------------------------------------------------------------------------

fn registry_config(trusted_key_hex: Option<String>) -> CloudRegistryConfig {
    CloudRegistryConfig {
        endpoint: "http://localhost:9000".to_string(),
        bucket: "openllm-models".to_string(),
        region: Some("us-east-1".to_string()),
        prefix: Some("models".to_string()),
        path_style: true,
        trusted_signer_pubkey: trusted_key_hex,
    }
}

#[test]
fn s3_registry_verify_rejects_tampered_record() {
    let key = SigningKey::from_bytes(&[7u8; 32]);
    let config = registry_config(Some(hex::encode(key.verifying_key().to_bytes())));

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("model.gguf");
    std::fs::write(&path, b"exact model bytes").unwrap();
    let record = notary::sign_record_with_key(&path, "cloud-registry:test:1", &key).unwrap();

    assert!(cloud_registry::verify_local(&path, &record, &config, None).unwrap());

    let mut wrong_hash = record.clone();
    wrong_hash.sha256 = "00".repeat(32);
    assert!(!cloud_registry::verify_local(&path, &wrong_hash, &config, None).unwrap());

    let mut wrong_source = record.clone();
    wrong_source.source = "attacker".to_string();
    assert!(!cloud_registry::verify_local(&path, &wrong_source, &config, None).unwrap());

    let mut wrong_sig = record.clone();
    wrong_sig.signature = "ab".repeat(64);
    assert!(!cloud_registry::verify_local(&path, &wrong_sig, &config, None).unwrap());

    // A different trust root also fails, even though the record is untouched.
    let other_key = SigningKey::from_bytes(&[9u8; 32]);
    let other_config = registry_config(Some(hex::encode(other_key.verifying_key().to_bytes())));
    assert!(!cloud_registry::verify_local(&path, &record, &other_config, None).unwrap());

    let tampered_bytes = dir.path().join("tampered.gguf");
    std::fs::write(&tampered_bytes, b"different model bytes").unwrap();
    assert!(!cloud_registry::verify_local(&tampered_bytes, &record, &config, None).unwrap());
}

#[test]
fn bundle_keys_reject_traversal() {
    let config = registry_config(Some("00".repeat(32)));
    assert!(cloud_registry::bundle_key(&config, "model", "v1", "model.gguf").is_ok());
    assert!(cloud_registry::bundle_key(&config, "../escape", "v1", "model.gguf").is_err());
    assert!(cloud_registry::bundle_key(&config, "model", "v1", "a/b.gguf").is_err());
    assert_eq!(
        cloud_registry::record_key(&config, "model", "v1", "model.gguf").unwrap(),
        "models/model/v1/model.gguf.notary.json"
    );
}
