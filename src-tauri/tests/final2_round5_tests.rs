//! ROUND 5 regression coverage for the remaining security/completeness blockers.
//!
//! Hermetic: temp dirs, loopback TCP stubs, process-local env/policy locks.
//! No external network and no real signing keys.

use ed25519_dalek::{SigningKey, Verifier};
use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::license_manager::{Feature, LicenseManager};
use openllm_studio_lib::notary;
use openllm_studio_lib::signature_trust::{TRUST_DIR_ENV, TRUST_PUBKEY_ENV};
use std::io::{Read, Write};
use std::sync::Mutex;

static ENV_LOCK: Mutex<()> = Mutex::new(());
static POLICY_LOCK: Mutex<()> = Mutex::new(());

fn lock(m: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn clear_anchor_env() {
    std::env::remove_var(TRUST_PUBKEY_ENV);
    std::env::remove_var(TRUST_DIR_ENV);
}

fn configure_file_anchor(dir: &std::path::Path, key: &SigningKey) {
    let hex = hex::encode(key.verifying_key().to_bytes());
    std::fs::write(dir.join("trusted-signing.pub"), hex).unwrap();
    std::env::set_var(TRUST_DIR_ENV, dir);
}

// ── Fix 1: tier checks are unconditional ─────────────────────────────────────

#[test]
fn final2_tier_checks_ignore_the_gating_flag() {
    let _guard = lock(&ENV_LOCK);
    let dir = tempfile::tempdir().unwrap();
    let manager = LicenseManager::new(dir.path().join("license.db"));
    manager.load_from_db().unwrap();

    // A fresh install resolves to Free regardless of the gating env flag.
    for value in [None, Some("0"), Some("1")] {
        match value {
            Some(v) => std::env::set_var("OPENLLM_ENFORCE_GATING", v),
            None => std::env::remove_var("OPENLLM_ENFORCE_GATING"),
        }
        let fresh = LicenseManager::new(dir.path().join("license.db"));
        fresh.load_from_db().unwrap();
        for paid in [
            Feature::CloudProviders,
            Feature::ComplianceExport,
            Feature::TeamDashboard,
            Feature::Sso,
            Feature::AirGap,
            Feature::SemanticSearch,
        ] {
            assert!(
                fresh.require_feature(paid).is_err(),
                "Free tier must reject {paid:?} even with gating={value:?}"
            );
        }
        // Local-first features stay free for everyone.
        assert!(fresh.require_feature(Feature::AgentSessions).is_ok());
        assert!(fresh.require_feature(Feature::McpServers).is_ok());
    }
    std::env::remove_var("OPENLLM_ENFORCE_GATING");
    assert!(manager.require_feature(Feature::Sso).is_err());
}

// ── Fix 2: fresh installs are strict, dev escape hatch is opt-in ─────────────

#[test]
fn final2_fresh_install_egress_default_and_dev_escape_hatch() {
    let _guard = lock(&ENV_LOCK);
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("fresh.db");

    std::env::remove_var(egress::DEV_PERMISSIVE_EGRESS_ENV);
    let strict = egress::load_persisted_policy(&db);
    assert!(strict.enabled, "fresh install must default to strict egress");
    assert!(!strict.deny_all);
    assert!(strict.allowlist.iter().any(|h| h == "huggingface.co"));
    assert!(!egress::is_allowed_by(&strict, "https://random.example/x"));

    std::env::set_var(egress::DEV_PERMISSIVE_EGRESS_ENV, "1");
    let dev = egress::load_persisted_policy(&db);
    assert!(!dev.enabled, "dev escape hatch must restore permissive egress");
    std::env::remove_var(egress::DEV_PERMISSIVE_EGRESS_ENV);
}

// ── Fix 3: a MISSING artifact denies when an anchor is pinned ────────────────

#[test]
fn final2_missing_artifact_denies_only_when_anchor_is_pinned() {
    let _guard = lock(&ENV_LOCK);
    clear_anchor_env();

    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("does-not-exist.gguf");

    // Self-attested: a missing artifact is a Warn.
    let decision = notary::verify_before_load(&missing, None).unwrap();
    assert!(
        matches!(decision, notary::NotaryDecision::Warn { .. }),
        "no anchor: {decision:?}"
    );

    // Pinned anchor: a missing artifact must be Deny.
    let anchor_dir = tempfile::tempdir().unwrap();
    let key = SigningKey::from_bytes(&[0x42u8; 32]);
    configure_file_anchor(anchor_dir.path(), &key);
    let decision = notary::verify_before_load(&missing, None).unwrap();
    assert!(decision.is_denied(), "pinned anchor: {decision:?}");
    if let notary::NotaryDecision::Deny { reason } = decision {
        assert!(
            reason.contains("pinned trust anchor") || reason.contains("missing"),
            "unexpected reason: {reason}"
        );
    }

    clear_anchor_env();
}

// ── Fix 6: every production client re-gates redirects ────────────────────────

#[tokio::test]
async fn final2_gated_client_rechecks_redirects() {
    let _policy_guard = lock(&POLICY_LOCK);
    let original = egress::get_egress_policy();

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stub = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let response = "HTTP/1.1 302 Found\r\n\
                            Location: http://denied.invalid/steal\r\n\
                            Content-Length: 0\r\n\
                            Connection: close\r\n\r\n";
            let _ = stream.write_all(response.as_bytes());
        }
    });

    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec![format!("127.0.0.1:{port}")],
        deny_all: false,
    });

    let client = egress::gated_client().unwrap();
    let result = client
        .get(format!("http://127.0.0.1:{port}/start"))
        .send()
        .await;

    egress::set_egress_policy(original);
    let _ = stub.join();

    let error = result.expect_err("302 to a denied host must not be followed");
    let mut chain = String::new();
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(&error);
    while let Some(cause) = current {
        chain.push_str(&cause.to_string());
        chain.push('\n');
        current = cause.source();
    }
    assert!(
        chain.contains("Egress policy blocked redirect"),
        "redirect was not re-gated: {chain}"
    );
}

// ── Fix 8: verify_manifest honours the pinned anchor ─────────────────────────

#[test]
fn final2_verify_manifest_respects_pinned_anchor() {
    let _guard = lock(&ENV_LOCK);
    clear_anchor_env();

    let dir = tempfile::tempdir().unwrap();
    let artifact = dir.path().join("artifact.bin");
    std::fs::write(&artifact, b"manifest payload").unwrap();

    let signer = SigningKey::from_bytes(&[0x11u8; 32]);
    let record = notary::sign_record_with_key(&artifact, "test", &signer).unwrap();
    let manifest = notary::sign_manifest_with_key(vec![record], &signer).unwrap();

    // No anchor: self-attested verification succeeds.
    assert!(notary::verify_manifest(&manifest));

    // Same key pinned: still succeeds.
    let anchor_dir = tempfile::tempdir().unwrap();
    configure_file_anchor(anchor_dir.path(), &signer);
    assert!(notary::verify_manifest(&manifest));

    // A different pinned key must reject an otherwise valid manifest.
    let stranger = SigningKey::from_bytes(&[0x99u8; 32]);
    let stranger_dir = tempfile::tempdir().unwrap();
    configure_file_anchor(stranger_dir.path(), &stranger);
    assert!(
        !notary::verify_manifest(&manifest),
        "foreign-anchored manifest must be rejected"
    );

    // Sanity: the signature is genuinely from `signer` over the manifest hash.
    let sig = ed25519_dalek::Signature::from_slice(&hex::decode(&manifest.signature).unwrap()).unwrap();
    assert!(signer
        .verifying_key()
        .verify(manifest.manifest_hash.as_bytes(), &sig)
        .is_ok());

    clear_anchor_env();
}
