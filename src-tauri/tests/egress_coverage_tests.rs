//! Egress-enforcement regression coverage for every outbound path owned by the
//! security-hardening fix: Hugging Face API + GGUF downloads, R2 runtime
//! binaries, Cloudflare D1, AI recommendation providers, web search, team
//! host, cluster TCP/mDNS, crash-report uploads, and MCP HTTP/SSE transports.
//!
//! These tests never touch the network: the gate runs before any socket is
//! opened, so a denial returns immediately.

use openllm_studio_lib::d1_client;
use openllm_studio_lib::egress::{self, EgressPolicy};
use openllm_studio_lib::huggingface::HfClient;
use openllm_studio_lib::mcp::config::McpServerConfig;
use openllm_studio_lib::mcp::transport::McpTransport;
use openllm_studio_lib::model_recommender;
use openllm_studio_lib::team_client::TeamClient;
use std::collections::HashMap;
use std::sync::Mutex;

/// Serializes tests that mutate the process-global egress policy.
static POLICY_LOCK: Mutex<()> = Mutex::new(());

struct PolicyGuard;

impl PolicyGuard {
    fn new() -> (std::sync::MutexGuard<'static, ()>, Self) {
        let guard = POLICY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        (guard, PolicyGuard)
    }
}

impl Drop for PolicyGuard {
    fn drop(&mut self) {
        egress::set_egress_policy(EgressPolicy::default());
    }
}

fn deny_all() {
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: Vec::new(),
        deny_all: true,
    });
}

// ── HF download / API ────────────────────────────────────────────────────────

#[tokio::test]
async fn denied_host_blocks_hf_style_download_and_api_call() {
    let (_lock, _guard) = PolicyGuard::new();
    deny_all();

    let download_url = HfClient::download_url("unsloth/Qwen3-8B-GGUF", "Qwen3-8B-Q4_K_M.gguf");
    let error = egress::ensure_egress_allowed_for(None, &download_url).unwrap_err();
    assert!(
        error.to_string().contains("Egress"),
        "unexpected error: {error}"
    );

    // The real HfClient call is gated before any request is sent.
    let client = HfClient::new(None);
    let error = client.search_models("qwen", 0).await.unwrap_err();
    assert!(
        error.to_string().contains("Egress"),
        "unexpected error: {error}"
    );
}

// ── D1 ───────────────────────────────────────────────────────────────────────

#[test]
fn denied_host_blocks_d1_query_url() {
    let (_lock, _guard) = PolicyGuard::new();
    deny_all();
    let error = egress::ensure_egress_allowed(d1_client::D1_QUERY_URL).unwrap_err();
    assert!(
        error.to_string().contains("Egress"),
        "unexpected error: {error}"
    );
}

// (The `D1Client::query` call site itself is gated too; its unit test lives in
//  d1_client.rs because `query` is private to that module.)

// ── Exact-host allowlist matching ────────────────────────────────────────────

#[test]
fn allowlist_uses_exact_host_matching_with_no_suffix_bypass() {
    let (_lock, _guard) = PolicyGuard::new();
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec!["huggingface.co".into()],
        deny_all: false,
    });

    assert!(egress::egress_allowed("https://huggingface.co/api/models"));
    assert!(egress::egress_allowed("https://huggingface.co:443/x"));

    // No substring, suffix, prefix, or subdomain bypasses.
    assert!(!egress::egress_allowed("https://evil-huggingface.co/x"));
    assert!(!egress::egress_allowed("https://sub.huggingface.co/x"));
    assert!(!egress::egress_allowed("https://huggingface.co.attacker.test/x"));
    assert!(!egress::egress_allowed("https://huggingface.co.evil"));
    assert!(!egress::egress_allowed("https://example.com/?next=huggingface.co"));

    // Port-scoped entries require an exact port.
    egress::set_egress_policy(EgressPolicy {
        enabled: true,
        allowlist: vec!["team.local:8443".into()],
        deny_all: false,
    });
    assert!(egress::egress_allowed("https://team.local:8443/v1/models"));
    assert!(!egress::egress_allowed("https://team.local/v1/models"));
    assert!(!egress::egress_allowed("https://team.local:9443/v1/models"));
}

// ── Persistence ──────────────────────────────────────────────────────────────

#[test]
fn policy_persists_and_reloads() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("nested").join("policy.db");

    // No row yet → fresh-install default (strict unless the documented
    // OPENLLM_DEV_PERMISSIVE_EGRESS=1 escape hatch is set).
    assert_eq!(egress::load_persisted_policy(&db), egress::default_for_fresh_install());

    let policy = EgressPolicy {
        enabled: true,
        allowlist: vec!["example.com".into(), "localhost:8080".into()],
        deny_all: false,
    };
    egress::persist_policy(&db, &policy).expect("persist");
    assert_eq!(egress::load_persisted_policy(&db), policy);

    // Re-persisting updates the single row (ON CONFLICT).
    let updated = EgressPolicy {
        enabled: true,
        allowlist: vec!["other.example".into()],
        deny_all: true,
    };
    egress::persist_policy(&db, &updated).expect("re-persist");
    assert_eq!(egress::load_persisted_policy(&db), updated);
}

#[test]
fn persisted_policy_overrides_global_when_db_path_supplied() {
    let (_lock, _guard) = PolicyGuard::new();
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("policy.db");
    egress::persist_policy(
        &db,
        &EgressPolicy {
            enabled: true,
            allowlist: Vec::new(),
            deny_all: true,
        },
    )
    .expect("persist");

    egress::set_egress_policy(EgressPolicy::default());
    assert!(egress::ensure_egress_allowed_for(None, "https://example.com").is_ok());
    assert!(egress::ensure_egress_allowed_for(Some(&db), "https://example.com").is_err());
}

// ── Air-gap / deny_all across all covered paths ──────────────────────────────

#[test]
fn air_gap_deny_all_blocks_every_covered_network_path() {
    let (_lock, _guard) = PolicyGuard::new();
    deny_all();

    let covered: Vec<&str> = vec![
        "https://huggingface.co/api/models?library=gguf",
        "https://huggingface.co/org/repo/resolve/main/model-Q4_K_M.gguf",
        "https://cdn-lfs.huggingface.co/org/repo/resolve/main/model.gguf",
        "https://pub-db624e2b2bb447f2b29b8cd6b57e4518.r2.dev/cpu/cpu.zip",
        d1_client::D1_QUERY_URL,
        model_recommender::OPENROUTER_ENDPOINT,
        model_recommender::ANTHROPIC_ENDPOINT,
        model_recommender::OPENAI_ENDPOINT,
        "https://api.search.brave.com/res/v1/web/search",
        "https://api.tavily.com/search",
        "http://team.local:8080/v1/models",
        "192.168.1.5:50052",  // cluster RPC (bare authority)
        "224.0.0.251:5353",   // mDNS multicast
        "https://sentry.example.com/api/1/store/", // crash-report sink
        "https://example.com", // web_fetch
    ];

    for target in covered {
        let result = egress::ensure_egress_allowed_for(None, target);
        assert!(
            result.is_err(),
            "air-gap policy must block {target}, but it was allowed"
        );
    }
}

#[test]
fn strict_default_allows_first_party_endpoints_but_denies_unknown_hosts() {
    let (_lock, _guard) = PolicyGuard::new();
    let strict = EgressPolicy::strict_default();
    assert!(strict.enabled, "strict default must enable the guard");
    assert!(!strict.deny_all);
    egress::set_egress_policy(strict);

    assert!(egress::egress_allowed("https://huggingface.co/api/models"));
    assert!(egress::egress_allowed(d1_client::D1_QUERY_URL));
    assert!(egress::egress_allowed(model_recommender::OPENAI_ENDPOINT));
    assert!(!egress::egress_allowed("https://evil-example.com/x"));
    assert!(!egress::egress_allowed("192.168.1.5:50052"));
}

// ── Team host / MCP transports ───────────────────────────────────────────────

#[tokio::test]
async fn denied_host_blocks_team_client_http_calls() {
    let (_lock, _guard) = PolicyGuard::new();
    deny_all();

    let client = TeamClient::new();
    client.connect("http://team.local:8080".into(), "unit-test-token".into());
    let result = client.fetch_models().await;
    let error = match result {
        Ok(_) => panic!("team HTTP call must be blocked by egress policy"),
        Err(error) => error,
    };
    assert!(
        error.contains("Egress"),
        "unexpected error: {error}"
    );
}

#[test]
fn denied_host_blocks_mcp_http_and_sse_transports() {
    let (_lock, _guard) = PolicyGuard::new();
    deny_all();

    for transport in ["http", "sse"] {
        let config = McpServerConfig {
            name: "egress-test".into(),
            transport: transport.into(),
            command: String::new(),
            args: Vec::new(),
            url: "http://127.0.0.1:19999/mcp".into(),
            env: HashMap::new(),
            marketplace_id: None,
            ..Default::default()
        };
        let error = match McpTransport::connect(&config) {
            Ok(_) => panic!("{transport} transport must be blocked by egress policy"),
            Err(error) => error,
        };
        assert!(
            error.contains("Egress"),
            "unexpected error for {transport}: {error}"
        );
    }
}
