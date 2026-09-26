use crate::models::GpuBackend;

/// Per-backend recommended llama-server flags.
///
/// These profiles encode the best-known defaults for each supported GPU
/// backend as of llama.cpp b10066 (July 2026). The values are used by the
/// runtime to avoid forcing users to tune command-line flags manually.
#[derive(Debug, Clone, PartialEq)]
pub struct BackendProfile {
    /// GPU backend this profile applies to.
    pub backend: GpuBackend,
    /// Whether Flash Attention is expected to be stable and beneficial.
    pub flash_attention: bool,
    /// Preferred KV cache quantization key type (f16, q8_0, q4_0).
    pub kv_cache_k: &'static str,
    /// Preferred KV cache quantization value type.
    pub kv_cache_v: &'static str,
    /// Whether to prefer continuous batching when available.
    pub cont_batching: bool,
    /// Default tensor-split mode for multi-GPU on this backend.
    pub split_mode: &'static str,
    /// Whether this backend benefits from pinned/offload host buffers.
    pub pin_buffers: bool,
}

impl BackendProfile {
    /// Convert the profile into a list of llama-server CLI flags.
    pub fn to_flags(&self) -> Vec<String> {
        let mut flags = Vec::new();

        if self.flash_attention {
            flags.push("--flash-attn".to_string());
            flags.push("on".to_string());
        }

        flags.push("--cache-type-k".to_string());
        flags.push(self.kv_cache_k.to_string());
        flags.push("--cache-type-v".to_string());
        flags.push(self.kv_cache_v.to_string());

        if self.cont_batching {
            // llama-server enables continuous batching by default; keep the
            // flag explicit for backends where it is well-tested.
            flags.push("--cont-batching".to_string());
        }

        flags.push("--split-mode".to_string());
        flags.push(self.split_mode.to_string());

        if self.pin_buffers {
            flags.push("--no-kv-offload".to_string());
            flags.push("false".to_string());
        }

        flags
    }
}

/// Select the best-known profile for a backend and available VRAM.
///
/// `vram_gb` is the *total* VRAM of the primary device (or the largest device
/// when multiple GPUs are present). Low-VRAM devices may fall back to more
/// aggressive quantization in future steps.
pub fn select_profile(backend: GpuBackend, vram_gb: f64) -> BackendProfile {
    match backend {
        GpuBackend::Nvidia => BackendProfile {
            backend: GpuBackend::Nvidia,
            flash_attention: true,
            kv_cache_k: if vram_gb >= 16.0 { "f16" } else { "q8_0" },
            kv_cache_v: if vram_gb >= 16.0 { "f16" } else { "q8_0" },
            cont_batching: true,
            split_mode: "layer",
            pin_buffers: true,
        },
        GpuBackend::AppleMetal => BackendProfile {
            backend: GpuBackend::AppleMetal,
            flash_attention: true,
            kv_cache_k: if vram_gb >= 16.0 { "f16" } else { "q8_0" },
            kv_cache_v: if vram_gb >= 16.0 { "f16" } else { "q8_0" },
            cont_batching: true,
            split_mode: "layer",
            pin_buffers: false,
        },
        GpuBackend::Amd => BackendProfile {
            backend: GpuBackend::Amd,
            flash_attention: true,
            kv_cache_k: if vram_gb >= 16.0 { "f16" } else { "q8_0" },
            kv_cache_v: if vram_gb >= 16.0 { "f16" } else { "q8_0" },
            cont_batching: true,
            split_mode: "layer",
            pin_buffers: true,
        },
        GpuBackend::Intel => BackendProfile {
            backend: GpuBackend::Intel,
            flash_attention: true,
            kv_cache_k: if vram_gb >= 12.0 { "f16" } else { "q8_0" },
            kv_cache_v: if vram_gb >= 12.0 { "f16" } else { "q8_0" },
            cont_batching: false,
            // `row` split mode was removed from llama.cpp; `layer` is the
            // supported fallback (Intel multi-GPU is not a supported config).
            split_mode: "layer",
            pin_buffers: false,
        },
        GpuBackend::CpuOnly => BackendProfile {
            backend: GpuBackend::CpuOnly,
            flash_attention: false,
            kv_cache_k: "q8_0",
            kv_cache_v: "q8_0",
            cont_batching: false,
            split_mode: "layer",
            pin_buffers: false,
        },
    }
}

/// Return the flag pairs that the current llama.cpp build can consume.
///
/// Not all backends support all flags in every build, so this helper lets the
/// runtime layer decide which flags to forward.
pub fn supported_flags(profile: &BackendProfile) -> Vec<String> {
    profile.to_flags()
}

/// Multi-Token Prediction mode for models that ship with a native MTP head.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MtpMode {
    /// Use the model's built-in MTP head; llama.cpp loads it automatically.
    Auto,
    /// MTP is not applicable for this model.
    Disabled,
}

/// Detect whether a GGUF/model name corresponds to a model with a native
/// multi-token-prediction head.
///
/// As of llama.cpp b10066, native MTP is loaded automatically for supported
/// architectures, so this function only returns a hint that the runtime uses
/// to skip redundant n-gram speculative decoding on these models.
pub fn mtp_mode_for_model(model_name: &str) -> MtpMode {
    let lower = model_name.to_lowercase();
    if lower.contains("qwen3")
        || lower.contains("qwen2.5")
        || lower.contains("qwen2_5")
        || lower.contains("deepseek-v3")
        || lower.contains("deepseek-v4")
        || lower.contains("deepseek-coder-v3")
    {
        MtpMode::Auto
    } else {
        MtpMode::Disabled
    }
}

/// Return n-gram speculative decoding flags for coding/agentic workloads.
///
/// These are safe to use on any backend that supports speculative decoding.
pub fn coding_workload_flags() -> Vec<String> {
    vec![
        "--spec-type".to_string(),
        "ngram-simple".to_string(),
        "--spec-draft-n-max".to_string(),
        "64".to_string(),
    ]
}

/// Detect whether a model is a Mixture-of-Experts architecture.
pub fn is_moe_model(model_name: &str) -> bool {
    let lower = model_name.to_lowercase();
    lower.contains("mixtral")
        || lower.contains("moe")
        || lower.contains("deepseek-v3")
        || lower.contains("deepseek-v4")
        || lower.contains("deepseek-coder-v3")
        || lower.contains("qwen2.5-moe")
        || lower.contains("qwen2_5-moe")
}

/// Return MoE CPU-offload flags when the model is an MoE and the available
/// VRAM is low enough that keeping all experts on the GPU would fail or slow
/// to a crawl. The heuristic is intentionally conservative: it only offloads
/// when total VRAM is below 24 GB.
pub fn moe_offload_flags(model_name: &str, vram_gb: f64) -> Vec<String> {
    if is_moe_model(model_name) && vram_gb < 24.0 {
        vec!["--moe-on-cpu".to_string(), "on".to_string()]
    } else {
        Vec::new()
    }
}

/// Combine backend profile, model-specific hints, and workload hints into a
/// final list of flags. MTP-capable models suppress redundant n-gram draft.
pub fn auto_tune_flags(
    profile: &BackendProfile,
    model_name: &str,
    is_coding: bool,
    vram_gb: f64,
) -> Vec<String> {
    let mut flags = supported_flags(profile);
    let mtp = mtp_mode_for_model(model_name);

    if mtp == MtpMode::Auto {
        // Native MTP will be used; do not add n-gram draft on top.
    } else if is_coding {
        flags.extend(coding_workload_flags());
    }

    flags.extend(moe_offload_flags(model_name, vram_gb));

    flags
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tuner_selects_flash_attn_for_supported_backends() {
        for backend in [
            GpuBackend::Nvidia,
            GpuBackend::AppleMetal,
            GpuBackend::Amd,
            GpuBackend::Intel,
        ] {
            let profile = select_profile(backend.clone(), 24.0);
            let flags = profile.to_flags();
            assert!(
                flags.contains(&"--flash-attn".to_string()),
                "flash attention should be enabled for {:?}",
                backend
            );
        }
    }

    #[test]
    fn tuner_falls_back_to_safe_profile_for_cpu_only() {
        let profile = select_profile(GpuBackend::CpuOnly, 24.0);
        assert!(!profile.flash_attention);
        assert_eq!(profile.kv_cache_k, "q8_0");
    }

    #[test]
    fn tuner_uses_f16_kv_for_high_vram_cuda() {
        let profile = select_profile(GpuBackend::Nvidia, 24.0);
        assert_eq!(profile.kv_cache_k, "f16");
        assert_eq!(profile.kv_cache_v, "f16");
    }

    #[test]
    fn tuner_uses_quantized_kv_for_low_vram_cuda() {
        let profile = select_profile(GpuBackend::Nvidia, 8.0);
        assert_eq!(profile.kv_cache_k, "q8_0");
        assert_eq!(profile.kv_cache_v, "q8_0");
    }

    #[test]
    fn tuner_enables_mtp_for_qwen36() {
        assert_eq!(
            mtp_mode_for_model("Qwen3-36B-Q4_K_M.gguf"),
            MtpMode::Auto,
            "Qwen3 36B should be recognised as MTP-capable"
        );
        // Native MTP suppresses n-gram speculative decoding on the same model.
        let profile = select_profile(GpuBackend::Nvidia, 24.0);
        let flags = auto_tune_flags(&profile, "Qwen3-36B-Q4_K_M.gguf", true, 24.0);
        assert!(
            !flags.contains(&"--spec-type".to_string()),
            "n-gram speculative decoding should be suppressed for native MTP models"
        );
    }

    #[test]
    fn tuner_enables_ngram_for_non_mtp_coding_model() {
        let profile = select_profile(GpuBackend::Nvidia, 24.0);
        let flags = auto_tune_flags(&profile, "Llama-3.3-70B-Instruct-Q4_K_M.gguf", true, 24.0);
        assert!(flags.contains(&"--spec-type".to_string()));
        assert!(flags.contains(&"ngram-simple".to_string()));
    }

    #[test]
    fn tuner_enables_cpu_moe_for_moe_models_under_16gb() {
        let flags = moe_offload_flags("Mixtral-8x7B-Instruct-v0.1-Q4_K_M.gguf", 12.0);
        assert!(
            flags.contains(&"--moe-on-cpu".to_string()),
            "MoE models with < 24 GB VRAM should offload experts to CPU"
        );

        // High-VRAM systems should not force CPU offload.
        let flags_high_vram = moe_offload_flags("Mixtral-8x7B-Instruct-v0.1-Q4_K_M.gguf", 48.0);
        assert!(!flags_high_vram.contains(&"--moe-on-cpu".to_string()));

        // Non-MoE models should never get MoE flags.
        let flags_non_moe = moe_offload_flags("Llama-3.3-70B-Instruct-Q4_K_M.gguf", 8.0);
        assert!(!flags_non_moe.contains(&"--moe-on-cpu".to_string()));
    }
}
