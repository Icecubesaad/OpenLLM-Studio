//! Focused regression tests for the supply-chain Notary and the enforced
//! egress guard. These tests exercise the pure logic (hashing, signatures,
//! manifest verification and host parsing) plus the policy gate used by
//! `web_fetch`, without requiring any network access.

use ed25519_dalek::SigningKey;
use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::notary;
use std::sync::Mutex;

/// Serializes tests that mutate the process-global egress policy.
static POLICY_LOCK: Mutex<()> = Mutex::new(());

fn temp_file(contents: &[u8]) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("artifact.bin");
    std::fs::write(&path, contents).expect("write temp file");
    (dir, path)
}

// ---------------------------------------------------------------------------
// Notary
// ---------------------------------------------------------------------------

#[test]
fn hash_file_matches_known_sha256_vector() {
    let (_dir, path) = temp_file(b"abc");
    assert_eq!(
        notary::hash_file(&path).unwrap(),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );

    let (_dir2, empty) = temp_file(b"");
    assert_eq!(
        notary::hash_file(&empty).unwrap(),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
}

#[test]
fn sign_verify_record_rejects_tampering() {
    // A fixed key keeps the test hermetic (no app-data key file is touched).
    let key = SigningKey::from_bytes(&[7u8; 32]);
    let (_dir, path) = temp_file(b"supply-chain payload");

    let record = notary::sign_record_with_key(&path, "unit-test", &key).unwrap();
    assert_eq!(record.source, "unit-test");
    assert_eq!(record.sha256.len(), 64);
    assert_eq!(record.signature.len(), 128);
    assert_eq!(record.signer_id.len(), 64);
    assert!(notary::verify_record(&record));

    // Tampering with the content hash invalidates the signature.
    let mut tampered_hash = record.clone();
    tampered_hash.sha256 = "00".repeat(32);
    assert!(!notary::verify_record(&tampered_hash));

    // Tampering with the path/source also invalidates the signature.
    let mut tampered_source = record.clone();
    tampered_source.source = "attacker".to_string();
    assert!(!notary::verify_record(&tampered_source));

    // A corrupted signature is rejected rather than panicking.
    let mut corrupt_sig = record.clone();
    corrupt_sig.signature = "ab".repeat(64);
    assert!(!notary::verify_record(&corrupt_sig));

    // A malformed signer id is rejected rather than panicking.
    let mut corrupt_signer = record;
    corrupt_signer.signer_id = "zz".into();
    assert!(!notary::verify_record(&corrupt_signer));
}

#[test]
fn manifest_verification_detects_tampering() {
    let key = SigningKey::from_bytes(&[9u8; 32]);
    let (_d1, p1) = temp_file(b"artifact-one");
    let (_d2, p2) = temp_file(b"artifact-two");

    let r1 = notary::sign_record_with_key(&p1, "unit-test", &key).unwrap();
    let r2 = notary::sign_record_with_key(&p2, "unit-test", &key).unwrap();
    let manifest = notary::sign_manifest_with_key(vec![r1, r2], &key).unwrap();

    assert_eq!(manifest.version, 1);
    assert!(notary::verify_manifest(&manifest));

    // The manifest hash command reproduces the stored hash exactly.
    assert_eq!(
        notary::notary_manifest_hash(manifest.clone()),
        manifest.manifest_hash
    );

    // Editing a signed artifact invalidates the manifest.
    let mut tampered = manifest.clone();
    tampered.artifacts[0].sha256 = "ff".repeat(32);
    assert!(!notary::verify_manifest(&tampered));

    // Corrupting the manifest signature invalidates the manifest.
    let mut bad_sig = manifest.clone();
    bad_sig.signature = "00".repeat(64);
    assert!(!notary::verify_manifest(&bad_sig));

    // A wrong version is rejected.
    let mut bad_version = manifest;
    bad_version.version = 99;
    assert!(!notary::verify_manifest(&bad_version));
}

// ---------------------------------------------------------------------------
// Egress
// ---------------------------------------------------------------------------

#[test]
fn parse_host_uses_real_url_parsing() {
    assert_eq!(
        egress::parse_host("https://example.com/some/path?q=1").unwrap(),
        "example.com"
    );
    assert_eq!(
        egress::parse_host("https://example.com:8443/x").unwrap(),
        "example.com:8443"
    );
    // Default ports are normalised away by url::Url.
    assert_eq!(
        egress::parse_host("http://example.com:80/x").unwrap(),
        "example.com"
    );
    assert_eq!(
        egress::parse_host("https://EXAMPLE.com/x").unwrap(),
        "example.com"
    );
    assert!(egress::parse_host("not a url").is_err());
}

#[test]
fn egress_exact_host_port_and_deny_all() {
    let _guard = POLICY_LOCK.lock().unwrap();

    // Default policy is permissive so existing behaviour is unchanged.
    egress::set_egress_policy(EgressPolicy::default());
    assert!(egress::egress_allowed("https://example.com/path"));
    assert!(egress::egress_allowed("https://anything.invalid/"));

    // Exact host matching: no substring / suffix bypasses.
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec!["example.com".into()],
        deny_all: false,
    });
    assert!(egress::egress_allowed("https://example.com/path"));
    assert!(egress::egress_allowed("http://example.com:80/x"));
    assert!(!egress::egress_allowed("https://evil-example.com/"));
    assert!(!egress::egress_allowed("https://sub.example.com/"));
    assert!(!egress::egress_allowed("https://example.com.attacker.tld/"));

    // Port-specific allowlist entries.
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec!["example.com:8443".into()],
        deny_all: false,
    });
    assert!(egress::egress_allowed("https://example.com:8443/x"));
    assert!(!egress::egress_allowed("https://example.com/x"));
    assert!(!egress::egress_allowed("https://example.com:443/x"));

    // deny_all overrides the allowlist.
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec!["example.com".into()],
        deny_all: true,
    });
    assert!(!egress::egress_allowed("https://example.com/x"));
    assert!(egress::egress_snapshot().deny_all);

    // Malformed URLs fail closed.
    assert!(!egress::egress_allowed("definitely-not-a-url"));

    egress::set_egress_policy(EgressPolicy::default());
}

#[tokio::test]
async fn web_fetch_is_blocked_when_policy_denies() {
    let _guard = POLICY_LOCK.lock().unwrap();
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec![],
        deny_all: true,
    });

    // The gate runs before any network call, so this returns immediately.
    let result =
        openllm_studio_lib::web_commands::web_fetch("https://example.com".into(), None).await;
    let err = result.expect_err("web_fetch must be blocked by the egress policy");
    assert!(
        err.contains("Egress"),
        "expected a clear egress-denied error, got: {}",
        err
    );

    egress::set_egress_policy(EgressPolicy::default());
}
