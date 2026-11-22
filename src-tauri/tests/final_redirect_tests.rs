//! FINAL ROUND — targeted fixes for owned files.
//!
//! Hermetic tests: loopback TCP stubs, temp dirs and process-local env/policy
//! locks. No external network and no real signing keys.

use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::notary::{self, NotaryDecision};
use openllm_studio_lib::signature_trust::{
    self, AnchorStatus, TRUST_DIR_ENV, TRUST_PUBKEY_ENV,
};
use openllm_studio_lib::web_commands;
use std::io::{Read, Write};
use std::sync::Mutex;

static POLICY_LOCK: Mutex<()> = Mutex::new(());
static ENV_LOCK: Mutex<()> = Mutex::new(());

fn lock(guard: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    guard.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ── Fix 1: a representative owned client re-gates redirects ─────────────────

/// A loopback stub that answers the first request with a 302 to a host the
/// egress policy does not allow. `web_fetch`'s client is built in
/// `web_commands.rs` and now carries `egress_checked_redirect_policy()`.
#[tokio::test]
async fn owned_web_fetch_client_blocks_redirect_to_denied_host() {
    let _policy_guard = lock(&POLICY_LOCK);
    let original = egress::get_egress_policy();

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let port = listener.local_addr().unwrap().port();
    let stub = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let response = "HTTP/1.1 302 Found\r\n\
                            Location: http://denied.example/steal\r\n\
                            Content-Length: 0\r\n\
                            Connection: close\r\n\r\n";
            let _ = stream.write_all(response.as_bytes());
        }
    });

    // Only the loopback stub is allowed; denied.example is deliberately absent.
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec![format!("127.0.0.1:{port}")],
        deny_all: false,
    });

    let result = web_commands::web_fetch(format!("http://127.0.0.1:{port}/start"), Some(64)).await;

    egress::set_egress_policy(original);
    let _ = stub.join();

    let error = result.expect_err("a 302 to a denied host must not be followed");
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

// ── Fix 2: renderer-controlled max_chars cannot panic ───────────────────────

#[test]
fn multibyte_text_with_tiny_max_chars_is_handled() {
    // Every character here is three bytes; byte slicing at `limit` would
    // panic or emit a corrupted codepoint.
    let text = "界界界界界界界界界界";
    for limit in [1usize, 2, 4, 7] {
        let out = web_commands::truncate_markdown(text, limit);
        let head = out.split("...\n\n").next().unwrap();
        assert_eq!(head.chars().count(), limit, "limit={limit}, out={out:?}");
        assert!(!head.contains('\u{fffd}'), "corrupted UTF-8: {out:?}");
    }

    let with_newline = "第一行很长的内容\n第二行内容";
    let out = web_commands::truncate_markdown(with_newline, 10);
    assert!(out.starts_with("第一行很长的内容..."), "{out:?}");
}

// ── Fix 3: a malformed configured anchor fails closed ───────────────────────

#[test]
fn malformed_pinned_anchor_is_never_treated_as_self_attested() {
    let _guard = lock(&ENV_LOCK);
    std::env::remove_var(TRUST_PUBKEY_ENV);
    std::env::remove_var(TRUST_DIR_ENV);

    let dir = tempfile::tempdir().expect("tempdir");
    let artifact = dir.path().join("model.gguf");
    std::fs::write(&artifact, b"not a real model").unwrap();

    // A malformed env value is a hard error, not "no anchor configured".
    std::env::set_var(TRUST_PUBKEY_ENV, "not-a-key");
    assert!(matches!(
        signature_trust::pinned_anchor_status(),
        AnchorStatus::Malformed(_)
    ));

    // Missing sidecar under a broken anchor must Deny, never Warn.
    let decision = notary::verify_before_load(&artifact, None).expect("decision");
    assert!(decision.is_denied(), "malformed anchor downgraded to Warn: {decision:?}");

    // A signed record must also fail verification rather than be accepted as
    // self-attested, and must report the broken anchor honestly.
    use ed25519_dalek::SigningKey;
    let key = SigningKey::from_bytes(&[0x33u8; 32]);
    let record = notary::sign_record_with_key(&artifact, "dev", &key).unwrap();
    let verification = notary::verify_record_with_trust(&record);
    assert!(!verification.valid);
    assert_eq!(verification.trust, "invalid-anchor");

    std::env::remove_var(TRUST_PUBKEY_ENV);

    // With no anchor configured the legacy self-attested behaviour remains.
    let decision = notary::verify_before_load(&artifact, None).expect("decision");
    assert!(matches!(decision, NotaryDecision::Warn { .. }), "{decision:?}");
}
