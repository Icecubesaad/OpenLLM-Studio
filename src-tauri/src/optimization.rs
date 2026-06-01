use crate::models::{GpuBackend, HardwareInfo, OptimizationSettings};

/// Calculator for optimal Ollama parameters based on hardware
pub struct OptimizationCalculator;

impl OptimizationCalculator {
    /// Calculate optimal settings based on detected hardware
    pub fn calculate(hardware: &HardwareInfo) -> OptimizationSettings {
        let num_ctx = Self::calculate_context_window(hardware);
        let recommended_quantization = Self::recommend_quantization(hardware.vram_gb);
        let num_batch = Self::calculate_batch_size(&hardware.gpu_backend, hardware.vram_gb);
        let num_gpu = Self::calculate_gpu_layers(&hardware.gpu_backend);
        let num_thread = hardware.cpu_cores as i32;
        let flash_attention = true; // Default to on — 2-4x prompt processing speedup
        let speculative_decoding = true; // Default to on — 20-50% faster generation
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
            // Minimum 4096 to fit coding agent prompts; cap at 32K for
            // CPU/integrated to keep inference responsive.
            tokens.clamp(4096, 32768)
        } else {
            let available_vram = (hardware.vram_gb - 2.0).max(0.0);
            let tokens = (available_vram * 2048.0) as i32;
            tokens.clamp(4096, 131072)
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
            disk_space_gb: None,
            is_shared_memory: None,
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        assert_eq!(ctx, 131072); // Clamped to maximum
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
        let batch = OptimizationCalculator::calculate_batch_size(&GpuBackend::Nvidia);
        assert_eq!(batch, 512);
    }

    #[test]
    fn test_batch_size_cpu() {
        let batch = OptimizationCalculator::calculate_batch_size(&GpuBackend::CpuOnly);
        assert_eq!(batch, 128);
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
            disk_space_gb: Some(500.0),
            is_shared_memory: None,
            selected_gpu_name: Some("NVIDIA GeForce RTX 3060".to_string()),
            available_gpus: None,
        };

        let settings = OptimizationCalculator::calculate(&hardware);

        assert_eq!(settings.num_ctx, 20480); // (12 - 2) * 2048 = 20480
        assert_eq!(settings.num_gpu, -1);
        assert_eq!(settings.num_batch, 512);
        assert_eq!(settings.num_thread, 16);
        assert_eq!(settings.flash_attention, false);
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
            disk_space_gb: None,
            is_shared_memory: Some(false),
            selected_gpu_name: None,
            available_gpus: None,
        };
        let ctx = OptimizationCalculator::calculate_context_window(&hw);
        // GPU-based: (8 - 2) * 2048 = 12288
        assert_eq!(ctx, 12288);
    }
}
