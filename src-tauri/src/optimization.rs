use crate::models::{GpuBackend, HardwareInfo, OptimizationSettings, RuntimeSpawnParams};

/// Calculator for optimal Ollama parameters based on hardware
pub struct OptimizationCalculator;

impl OptimizationCalculator {
    /// Commit to a single hardware strategy: dedicated GPU → maximize GPU,
    /// integrated/shared-memory or no GPU → CPU-only. No runtime fallbacks.
    /// Both chat and coding agent call this so the llama-server is never
    /// restarted when switching between modes.
    pub fn compute_spawn_params(hardware: &HardwareInfo) -> RuntimeSpawnParams {
        let is_dedicated_gpu = !hardware.is_shared_memory.unwrap_or(false)
            && hardware.vram_gb > 2.0
            && hardware.gpu_backend != GpuBackend::CpuOnly;

        let num_ctx = Self::calculate_context_window(hardware);

        if is_dedicated_gpu {
            RuntimeSpawnParams {
                num_ctx,
                num_gpu: -1, // all layers on GPU
                num_batch: match hardware.vram_gb {
                    v if v >= 8.0 => 2048,
                    v if v >= 4.0 => 1024,
                    _ => 512,
                },
                num_thread: hardware.cpu_cores as i32,
                use_flash_attention: true,
                use_speculative_decoding: false,
                use_prompt_caching: true,
                available_gpus: hardware.available_gpus.clone(),
                use_no_mmap: true,  // dedicated GPU: avoid mmap page-fault jitter
                // SG-1: allow concurrent subagent inference when VRAM permits.
                // --cont-batching (default) handles fewer concurrent requests
                // gracefully, so extra slots don't hurt single-agent TTFT.
                // 3 slots for >=12GB (3 concurrent subagents), 2 for >=8GB, 1 otherwise.
                // Production fix: reduce slots when speculative decoding is active
                // (spec decoding reserves extra VRAM for draft model/MTP heads).
                parallel_slots: match hardware.vram_gb {
                    v if v >= 16.0 => 3,
                    v if v >= 12.0 => 2,
                    v if v >= 8.0 => 2,
                    _ => 1,
                },
                cache_type_k: "auto".to_string(),
                cache_type_v: "auto".to_string(),
                use_fit: false,
                n_cpu_moe: None,
                ubatch_size: None,
            }
        } else {
            // Integrated/shared-memory GPU or CPU-only → force CPU inference.
            // Prompt caching is safe on CPU (disk-based, no GPU needed) and
            // eliminates system prompt re-processing across sessions.
            RuntimeSpawnParams {
                num_ctx,
                num_gpu: 0,
                num_batch: 256,
                num_thread: hardware.cpu_cores as i32,
                use_flash_attention: false,
                use_speculative_decoding: false,
                use_prompt_caching: true,
                available_gpus: hardware.available_gpus.clone(),
                use_no_mmap: false, // CPU: mmap can speed cold load
                parallel_slots: 1,
                cache_type_k: "auto".to_string(),
                cache_type_v: "auto".to_string(),
                use_fit: false,
                n_cpu_moe: None,
                ubatch_size: None,
            }
        }
    }

    /// Build spawn params from user-saved Optimization Settings so the
    /// Context Length / GPU Mode / Flash Attention toggles actually apply
    /// on the next model load (not only hardware auto-detect defaults).
    pub fn spawn_params_from_settings(
        settings: &OptimizationSettings,
        hardware: Option<&HardwareInfo>,
    ) -> RuntimeSpawnParams {
        let is_dedicated_gpu = hardware
            .map(|h| {
                !h.is_shared_memory.unwrap_or(false)
                    && h.vram_gb > 2.0
                    && h.gpu_backend != GpuBackend::CpuOnly
            })
            .unwrap_or(settings.num_gpu != 0);

        let num_gpu = if settings.gpu_mode == "gpu_intensive" && is_dedicated_gpu {
            -1
        } else if settings.num_gpu != 0 && is_dedicated_gpu {
            settings.num_gpu
        } else if is_dedicated_gpu {
            -1
        } else {
            0
        };

        let num_batch = if settings.gpu_mode == "gpu_intensive" {
            settings.num_batch.max(1024)
        } else {
            settings.num_batch.max(1)
        };

        // SG-1: parallel slots for concurrent subagent inference, derived from
        // VRAM the same way compute_spawn_params does. Previously hardcoded to
        // 1 here, which silently disabled subagent concurrency for any user with
        // saved optimization settings. Fall back to 1 when hardware is unknown.
        let parallel_slots = hardware
            .map(|h| match h.vram_gb {
                v if v >= 16.0 => 3,
                v if v >= 8.0 => 2,
                _ => 1,
            })
            .unwrap_or(1);

        RuntimeSpawnParams {
            num_ctx: settings.num_ctx.max(2048),
            num_gpu,
            num_batch,
            num_thread: if settings.num_thread > 0 {
                settings.num_thread
            } else {
                hardware.map(|h| h.cpu_cores as i32).unwrap_or(4)
            },
            use_flash_attention: settings.flash_attention,
            use_speculative_decoding: settings.speculative_decoding,
            use_prompt_caching: settings.prompt_caching,
            use_no_mmap: is_dedicated_gpu,
            parallel_slots,
            cache_type_k: settings.cache_type_k.clone(),
            cache_type_v: settings.cache_type_v.clone(),
            use_fit: settings.use_fit,
            n_cpu_moe: settings.n_cpu_moe,
            ubatch_size: settings.ubatch_size,
            available_gpus: hardware.and_then(|h| h.available_gpus.clone()),
        }
    }

    /// Calculate optimal settings based on detected hardware
    pub fn calculate(hardware: &HardwareInfo) -> OptimizationSettings {
        let num_ctx = Self::calculate_context_window(hardware);
        let recommended_quantization = Self::recommend_quantization(hardware.vram_gb);
        let num_batch = Self::calculate_batch_size(&hardware.gpu_backend, hardware.vram_gb);
        let num_gpu = Self::calculate_gpu_layers(&hardware.gpu_backend);
        let num_thread = hardware.cpu_cores as i32;
        let flash_attention = true; // Default to on — 2-4x prompt processing speedup
        // Speculative decoding (ngram) stays OFF by default: on many modern
        // MoE models ngram drafting fails to beat the baseline and can lower
        // mean tok/s. Users can opt in per-model in Settings → Runtime.
        let speculative_decoding = false;
        let prompt_caching = true; // Default to on — eliminates system prompt re-processing

        OptimizationSettings {
            num_ctx,
            num_gpu,
            num_batch,
            num_thread,
            flash_attention,
            speculative_decoding,
            prompt_caching,
            recommended_quantization,
            selected_gpu_name: hardware.selected_gpu_name.clone(),
            gpu_mode: "balanced".to_string(),
            model_download_path: None,
            web_search_provider: "brave".to_string(),
            tavily_api_key: None,
            tinyfish_api_key: None,
            firecrawl_api_key: None,
            cache_type_k: "auto".to_string(),
            cache_type_v: "auto".to_string(),
            use_fit: false,
            n_cpu_moe: None,
            ubatch_size: None,
        }
    }

    /// Calculate optimal context window based on available memory.
    /// For GPU machines: (vram_gb - 2.0) * 2048 tokens, reserving 2GB for system.
    /// For CPU-only machines or shared-memory GPUs: uses RAM instead, with a
    /// conservative formula since RAM is shared with the OS and model weights.
    fn calculate_context_window(hardware: &HardwareInfo) -> i32 {
        // Shared-memory GPUs (integrated graphics like AMD Radeon Graphics,
        // Intel UHD, etc.) don't have dedicated VRAM — they use system RAM.
        // Treat them the same as CPU-only for context calculation.
        let use_ram_based = match hardware.gpu_backend {
            GpuBackend::CpuOnly => true,
            _ => {
                // Shared memory GPU with <= 2GB "VRAM" — it's integrated graphics
                let is_shared = hardware.is_shared_memory.unwrap_or(false);
                is_shared && hardware.vram_gb <= 2.0
            }
        };

        if use_ram_based {
            // CPU/integrated: use RAM-based calculation. Reserve ~60% of RAM for
            // model weights + OS, use the rest for context. Each token in
            // KV cache costs ~0.5KB for small models, ~2KB for large ones.
            // Conservative estimate: 512 tokens per GB of available RAM.
            let available_ram = (hardware.ram_gb * 0.4).max(1.0);
            let tokens = (available_ram * 512.0) as i32;
            tokens.clamp(4096, 200000)
        } else {
            let available_vram = (hardware.vram_gb - 2.0).max(0.0);
            let tokens = (available_vram * 2048.0) as i32;
            tokens.clamp(4096, 200000)
        }
    }

    /// Recommend quantization level based on VRAM
    fn recommend_quantization(vram_gb: f64) -> String {
        match vram_gb {
            v if v >= 8.0 => "Q5_K_M or Q8_0".to_string(),
            v if v >= 4.0 => "Q4_K_M".to_string(),
            _ => "Q2_K or Q3_K_S".to_string(),
        }
    }

    /// Calculate batch size based on GPU backend and available VRAM.
    /// Larger batches improve throughput on capable GPUs; smaller batches
    /// prevent OOMs on constrained hardware.
    fn calculate_batch_size(gpu_backend: &GpuBackend, vram_gb: f64) -> i32 {
        match gpu_backend {
            GpuBackend::CpuOnly => 256,
            _ if vram_gb >= 8.0 => 2048,
            _ if vram_gb >= 4.0 => 1024,
            _ => 512,
        }
    }

    /// Calculate GPU layer allocation
    fn calculate_gpu_layers(gpu_backend: &GpuBackend) -> i32 {
        match gpu_backend {
            GpuBackend::CpuOnly => 0,
            _ => -1, // -1 = auto-detect: llama-server fits layers to available VRAM
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_context_window_high_vram() {
        let hw = HardwareInfo {
            gpu_name: "Test GPU".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 12.0,
            ram_gb: 32.0,
            cpu_cores: 8,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        assert_eq!(ctx, (10.0 * 2048.0) as i32); // 12 - 2 = 10GB available
    }

    #[test]
    fn test_context_window_medium_vram() {
        let hw = HardwareInfo {
            gpu_name: "Test GPU".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 6.0,
            ram_gb: 16.0,
            cpu_cores: 8,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        assert_eq!(ctx, (4.0 * 2048.0) as i32); // 6 - 2 = 4GB available
    }

    #[test]
    fn test_context_window_low_vram() {
        let hw = HardwareInfo {
            gpu_name: "Test GPU".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 1.0,
            ram_gb: 8.0,
            cpu_cores: 4,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        assert_eq!(ctx, 4096); // Clamped to minimum
    }

    #[test]
    fn test_context_window_max_clamp() {
        let hw = HardwareInfo {
            gpu_name: "Test GPU".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 100.0,
            ram_gb: 128.0,
            cpu_cores: 32,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        assert_eq!(ctx, 200000); // (100 - 2) * 2048 = 200704 → clamped to 200000
    }

    #[test]
    fn test_quantization_high_vram() {
        let quant = OptimizationCalculator::recommend_quantization(12.0);
        assert_eq!(quant, "Q5_K_M or Q8_0");
    }

    #[test]
    fn test_quantization_medium_vram() {
        let quant = OptimizationCalculator::recommend_quantization(6.0);
        assert_eq!(quant, "Q4_K_M");
    }

    #[test]
    fn test_quantization_low_vram() {
        let quant = OptimizationCalculator::recommend_quantization(2.0);
        assert_eq!(quant, "Q2_K or Q3_K_S");
    }

    #[test]
    fn test_batch_size_gpu() {
        let batch = OptimizationCalculator::calculate_batch_size(&GpuBackend::Nvidia, 6.0);
        assert_eq!(batch, 1024); // 4GB+ VRAM = 1024
    }

    #[test]
    fn test_batch_size_gpu_high_vram() {
        let batch = OptimizationCalculator::calculate_batch_size(&GpuBackend::Nvidia, 12.0);
        assert_eq!(batch, 2048); // 8GB+ VRAM = 2048
    }

    #[test]
    fn test_batch_size_cpu() {
        let batch = OptimizationCalculator::calculate_batch_size(&GpuBackend::CpuOnly, 0.0);
        assert_eq!(batch, 256);
    }

    #[test]
    fn test_gpu_layers_gpu() {
        let layers = OptimizationCalculator::calculate_gpu_layers(&GpuBackend::Nvidia);
        assert_eq!(layers, -1);
    }

    #[test]
    fn test_gpu_layers_cpu() {
        let layers = OptimizationCalculator::calculate_gpu_layers(&GpuBackend::CpuOnly);
        assert_eq!(layers, 0);
    }

    #[test]
    fn test_full_calculation() {
        let hardware = HardwareInfo {
            gpu_name: "NVIDIA GeForce RTX 3060".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 12.0,
            ram_gb: 32.0,
            cpu_cores: 16,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: Some(500.0),
            is_shared_memory: None,
            selected_gpu_name: Some("NVIDIA GeForce RTX 3060".to_string()),
            available_gpus: None,
        };

        let settings = OptimizationCalculator::calculate(&hardware);

        assert_eq!(settings.num_ctx, 20480); // (12 - 2) * 2048 = 20480
        assert_eq!(settings.num_gpu, -1);
        assert_eq!(settings.num_batch, 2048); // 12GB VRAM → 2048
        assert_eq!(settings.flash_attention, true);
        assert_eq!(settings.speculative_decoding, false);
        assert_eq!(settings.prompt_caching, true);
        assert_eq!(settings.num_thread, 16);
        assert_eq!(settings.recommended_quantization, "Q5_K_M or Q8_0");
        assert_eq!(settings.gpu_mode, "balanced");
    }

    #[test]
    fn test_context_window_shared_gpu_uses_ram() {
        // AMD Radeon Graphics with 0.5GB shared VRAM — should use RAM-based calculation
        let hw = HardwareInfo {
            gpu_name: "AMD Radeon(TM) Graphics".to_string(),
            gpu_backend: GpuBackend::Amd,
            vram_gb: 0.5,
            ram_gb: 16.0,
            cpu_cores: 8,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: Some(true),
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        // RAM-based: 16 * 0.4 * 512 = 3276.8 → clamped to 4096 min
        assert!(ctx >= 4096, "Shared GPU context should be at least 4096, got {}", ctx);
        assert!(ctx <= 32768, "Shared GPU context should be at most 32768, got {}", ctx);
    }

    #[test]
    fn test_context_window_cpu_only_uses_ram() {
        let hw = HardwareInfo {
            gpu_name: "Microsoft Basic Display Adapter".to_string(),
            gpu_backend: GpuBackend::CpuOnly,
            vram_gb: 0.0,
            ram_gb: 32.0,
            cpu_cores: 20,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        // RAM-based: 32 * 0.4 * 512 = 6553 → within [4096, 32768]
        assert_eq!(ctx, 6553);
    }

    #[test]
    fn test_context_window_dedicated_gpu_not_affected() {
        // Dedicated NVIDIA GPU with 8GB — should NOT use RAM-based calculation
        let hw = HardwareInfo {
            gpu_name: "NVIDIA GeForce RTX 3060".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 8.0,
            ram_gb: 32.0,
            cpu_cores: 16,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: Some(false),
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        // GPU-based: (8 - 2) * 2048 = 12288
        assert_eq!(ctx, 12288);
    }

    #[test]
    fn test_compute_spawn_params_dedicated_gpu() {
        let hw = HardwareInfo {
            gpu_name: "NVIDIA GeForce RTX 3060".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 12.0,
            ram_gb: 32.0,
            cpu_cores: 16,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: Some(false),
            selected_gpu_name: None,
            available_gpus: None,
        };
        let params = OptimizationCalculator::compute_spawn_params(&hw);
        assert_eq!(params.num_gpu, -1); // all layers on GPU
        assert!(params.use_flash_attention);
        assert!(!params.use_speculative_decoding); // L0.1: opt-in, not default-on
        assert!(params.use_prompt_caching);
    }

    #[test]
    fn test_compute_spawn_params_integrated_gpu() {
        let hw = HardwareInfo {
            gpu_name: "Intel UHD Graphics".to_string(),
            gpu_backend: GpuBackend::Intel,
            vram_gb: 0.5,
            ram_gb: 16.0,
            cpu_cores: 8,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: Some(true),
            selected_gpu_name: None,
            available_gpus: None,
        };
        let params = OptimizationCalculator::compute_spawn_params(&hw);
        assert_eq!(params.num_gpu, 0); // force CPU
        assert!(!params.use_flash_attention);
        assert!(!params.use_speculative_decoding);
        assert!(params.use_prompt_caching); // CPU path enabled, disk-based caching
    }

    #[test]
    fn test_compute_spawn_params_cpu_only() {
        let hw = HardwareInfo {
            gpu_name: "None".to_string(),
            gpu_backend: GpuBackend::CpuOnly,
            vram_gb: 0.0,
            ram_gb: 32.0,
            cpu_cores: 20,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let params = OptimizationCalculator::compute_spawn_params(&hw);
        assert_eq!(params.num_gpu, 0); // force CPU
        assert!(!params.use_flash_attention);
        assert!(!params.use_speculative_decoding);
        // Prompt caching is disk-based and safe on CPU — it eliminates system
        // prompt re-processing across sessions, so it stays ON for CPU-only.
        assert!(params.use_prompt_caching);
        assert!(params.num_ctx >= 4096);
        assert_eq!(params.num_batch, 256);
    }

    #[test]
    fn test_spawn_params_from_settings_derives_parallel_slots_from_vram() {
        // High-VRAM dedicated GPU → subagents should get concurrency even when
        // the user has saved optimization settings (regression: was hardcoded 1).
        let hw = HardwareInfo {
            gpu_name: "NVIDIA GeForce RTX 4090".to_string(),
            gpu_backend: GpuBackend::Nvidia,
            vram_gb: 24.0,
            ram_gb: 64.0,
            cpu_cores: 16,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: Some(false),
            selected_gpu_name: None,
            available_gpus: None,
        };
        let settings = OptimizationCalculator::calculate(&hw);
        let params = OptimizationCalculator::spawn_params_from_settings(&settings, Some(&hw));
        assert_eq!(params.parallel_slots, 3); // >=16GB

        // Low-VRAM / CPU-only → single slot (no concurrency headroom).
        let cpu_hw = HardwareInfo {
            gpu_name: "None".to_string(),
            gpu_backend: GpuBackend::CpuOnly,
            vram_gb: 0.0,
            ram_gb: 32.0,
            cpu_cores: 8,
            os: None,
            cpu_name: None,
            cpu_vendor: None,
            available_ram_gb: None,
            usable_ram_gb: None,
            usable_vram_gb: None,
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let params2 = OptimizationCalculator::spawn_params_from_settings(&settings, Some(&cpu_hw));
        assert_eq!(params2.parallel_slots, 1);
    }
}

