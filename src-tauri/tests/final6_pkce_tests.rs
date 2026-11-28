//! FINAL ROUND 6 — OIDC PKCE (RFC 7636) coverage.
//!
//! Hermetic integration tests over the public PKCE primitives on `SsoManager`.
//! No network: the verifier/challenge helpers are exercised directly, and the
//! single-use/missing/wrong-state behaviour is asserted at that boundary.
//! The authorization-URL and token-request wiring is covered by the sso.rs
//! unit tests plus source review (both call these same helpers).

use openllm_studio_lib::sso::SsoManager;
use tempfile::tempdir;

#[test]
fn final6_pkce_s256_challenge_matches_rfc7636_appendix_b() {
    // https://www.rfc-editor.org/rfc/rfc7636#appendix-B
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    assert_eq!(
        SsoManager::pkce_challenge_from_verifier(verifier),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );

    let generated = SsoManager::generate_pkce_verifier();
    assert_eq!(
        generated.len(),
        43,
        "a 32-byte verifier encodes to 43 unpadded base64url characters"
    );
    assert!(
        generated
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
        "verifier must be URL-safe with no padding: {generated}"
    );
}

#[test]
fn final6_missing_and_wrong_state_verifiers_are_rejected() {
    let dir = tempdir().expect("tempdir");
    let manager = SsoManager::new(dir.path().join("sso.db"));

    // No flow was started: no verifier exists for any state.
    assert!(
        manager.take_pkce_verifier("never-issued").is_err(),
        "a missing verifier must fail closed"
    );

    let challenge = manager.issue_pkce_challenge("state-a").unwrap();
    // A wrong state is rejected and must not consume the real verifier.
    assert!(manager.take_pkce_verifier("state-b").is_err());
    let verifier = manager.take_pkce_verifier("state-a").unwrap();
    assert_eq!(
        SsoManager::pkce_challenge_from_verifier(&verifier),
        challenge,
        "the challenge published at begin must match the verifier used at completion"
    );
}

#[test]
fn final6_pkce_verifier_is_single_use_even_on_reissue() {
    let dir = tempdir().expect("tempdir");
    let manager = SsoManager::new(dir.path().join("sso.db"));

    let first = manager.issue_pkce_challenge("state").unwrap();
    let second = manager.issue_pkce_challenge("state").unwrap();
    assert_ne!(first, second, "each login attempt must mint a fresh verifier");

    let verifier = manager.take_pkce_verifier("state").unwrap();
    assert_eq!(SsoManager::pkce_challenge_from_verifier(&verifier), second);
    assert!(
        manager.take_pkce_verifier("state").is_err(),
        "replaying the callback must not find a second verifier"
    );
}
