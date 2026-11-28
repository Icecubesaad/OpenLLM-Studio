//! FINAL ROUND — provider data-class derivation (fix 2).
//!
//! A remote URL registered as an "ollama"/"vllm" provider must be treated as
//! cloud and capped at Internal; Confidential data must never be routable to it.

use openllm_studio_lib::providers::{
    base_url_is_local, provider_list, provider_register_openai_compatible,
    RegisterOpenAiRequest,
};

fn request(id: &str, provider_type: &str, base_url: &str, data_class: &str) -> RegisterOpenAiRequest {
    RegisterOpenAiRequest {
        id: id.to_string(),
        base_url: base_url.to_string(),
        model: "test-model".to_string(),
        api_key: None,
        auth_mode: None,
        data_class: Some(data_class.to_string()),
        health_url: None,
        provider_type: Some(provider_type.to_string()),
        api_version: None,
        project: None,
        region: None,
        access_token: None,
    }
}

#[test]
fn final_base_url_locality_detection() {
    assert!(base_url_is_local("http://localhost:11434"));
    assert!(base_url_is_local("http://127.0.0.1:8000/v1"));
    assert!(base_url_is_local("http://[::1]:8080"));
    assert!(!base_url_is_local("https://ollama.remote.example/v1"));
    assert!(!base_url_is_local("not a url"));
}

#[test]
fn final_remote_openai_compatible_provider_is_cloud_capped_internal() {
    let id = "final-remote-vllm";
    provider_register_openai_compatible(request(
        id,
        "vllm",
        "https://vllm.remote.example/v1",
        "confidential",
    ))
    .expect("register remote vllm");

    let info = provider_list()
        .into_iter()
        .find(|provider| provider.id == id)
        .expect("registered provider is listed");
    assert_eq!(info.kind, "cloud", "remote URL must not be registered as local");
    assert_eq!(
        info.data_class, "internal",
        "remote provider clearance must be capped at Internal"
    );
}

#[test]
fn final_loopback_provider_can_keep_confidential_clearance() {
    let id = "final-local-ollama";
    provider_register_openai_compatible(request(
        id,
        "ollama",
        "http://127.0.0.1:11434",
        "confidential",
    ))
    .expect("register local ollama");

    let info = provider_list()
        .into_iter()
        .find(|provider| provider.id == id)
        .expect("registered provider is listed");
    assert_eq!(info.kind, "local");
    assert_eq!(info.data_class, "confidential");
}
