/// Unit tests for the B2B command surface: cluster RPC flags, MTP-aware
/// speculative decoding, and license feature gating.
use crate::local_runtime::RuntimeManager;
use crate::models::GpuBackend;

#[cfg(test)]
mod cluster_rpc_tests {
    use super::*;

    #[test]
    fn single_rpc_endpoint_produces_one_flag() {
        let urls = vec!["192.168.1.10:50052".to_string()];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert_eq!(
            flags,
            vec!["--rpc".to_string(), "192.168.1.10:50052".to_string()]
        );
    }

    #[test]
    fn multiple_rpc_endpoints_are_comma_separated() {
        let urls = vec![
            "192.168.1.10:50052".to_string(),
            "192.168.1.11:50052".to_string(),
            "192.168.1.12:50052".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert_eq!(flags.len(), 2); // --rpc + comma-separated string
        assert_eq!(flags[0], "--rpc");
        assert_eq!(
            flags[1],
            "192.168.1.10:50052,192.168.1.11:50052,192.168.1.12:50052"
        );
    }

    #[test]
    fn auth_token_prefix_is_stripped() {
        let urls = vec![
            "secret_token@192.168.1.10:50052".to_string(),
            "another_token@192.168.1.11:50052".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert_eq!(
            flags,
            vec![
                "--rpc".to_string(),
                "192.168.1.10:50052,192.168.1.11:50052".to_string(),
            ]
        );
    }

    #[test]
    fn local_pseudo_urls_are_filtered_out() {
        let urls = vec![
            "local://gpu0".to_string(),
            "http://localhost:8080".to_string(),
            "192.168.1.11:50052".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert_eq!(
            flags,
            vec!["--rpc".to_string(), "192.168.1.11:50052".to_string()]
        );
    }

    #[test]
    fn empty_urls_produce_no_flags() {
        let urls: Vec<String> = vec![];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert!(flags.is_empty());
    }

    #[test]
    fn only_local_urls_produce_no_flags() {
        let urls = vec![
            "local://gpu0".to_string(),
            "http://localhost:8080".to_string(),
        ];
        let flags = RuntimeManager::build_cluster_flags(&urls);
        assert!(flags.is_empty());
    }
}

#[cfg(test)]
mod gpu_split_tests {
    use super::*;
    use crate::models::GpuDevice;

    #[test]
    fn single_gpu_produces_no_split_flags() {
        let gpus = vec![GpuDevice {
            name: "RTX 3060".to_string(),
            backend: GpuBackend::Nvidia,
            vram_gb: 12.0,
            vram_total_gb: 12.0,
            vram_free_gb: 10.0,
            is_shared_memory: false,
            device_id: "0".to_string(),
        }];
        let flags = RuntimeManager::build_gpu_split_flags(&gpus);
        assert!(flags.is_empty());
    }

    #[test]
    fn homogeneous_nvidia_gpus_produce_tensor_split() {
        let gpus = vec![
            GpuDevice {
                name: "RTX 3060 #0".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 12.0,
                vram_total_gb: 12.0,
                vram_free_gb: 10.0,
                is_shared_memory: false,
                device_id: "0".to_string(),
            },
            GpuDevice {
                name: "RTX 3060 #1".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 12.0,
                vram_total_gb: 12.0,
                vram_free_gb: 10.0,
                is_shared_memory: false,
                device_id: "1".to_string(),
            },
            GpuDevice {
                name: "RTX 3060 #2".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 12.0,
                vram_total_gb: 12.0,
                vram_free_gb: 10.0,
                is_shared_memory: false,
                device_id: "2".to_string(),
            },
        ];
        let flags = RuntimeManager::build_gpu_split_flags(&gpus);
        assert!(flags.contains(&"--split-mode".to_string()));
        // Homogeneous NVIDIA multi-GPU gets real tensor parallelism.
        assert!(flags.contains(&"tensor".to_string()));
        assert!(flags.contains(&"--tensor-split".to_string()));
        // All three GPUs have equal VRAM → ratios should be "1,1,1"
        let ts_idx = flags.iter().position(|f| f == "--tensor-split").unwrap();
        assert_eq!(flags[ts_idx + 1], "1.000000,1.000000,1.000000");
    }

    #[test]
    fn unequal_gpus_produce_proportional_tensor_split() {
        let gpus = vec![
            GpuDevice {
                name: "RTX 3090".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 24.0,
                vram_total_gb: 24.0,
                vram_free_gb: 20.0,
                is_shared_memory: false,
                device_id: "0".to_string(),
            },
            GpuDevice {
                name: "RTX 3060".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 12.0,
                vram_total_gb: 12.0,
                vram_free_gb: 10.0,
                is_shared_memory: false,
                device_id: "1".to_string(),
            },
        ];
        let flags = RuntimeManager::build_gpu_split_flags(&gpus);
        let ts_idx = flags.iter().position(|f| f == "--tensor-split").unwrap();
        // 24/24=1.0, 12/24=0.5
        assert_eq!(flags[ts_idx + 1], "1.000000,0.500000");
        // Main GPU should be index 0 (the 3090 has more VRAM)
        let mg_idx = flags.iter().position(|f| f == "--main-gpu").unwrap();
        assert_eq!(flags[mg_idx + 1], "0");
    }
}

#[cfg(test)]
mod mtp_detection_tests {
    use super::*;

    #[test]
    fn qwen3_detected_as_mtp() {
        assert_eq!(
            crate::tuner::mtp_mode_for_model("Qwen3-14B-Instruct-Q4_K_M.gguf"),
            crate::tuner::MtpMode::Auto
        );
    }

    #[test]
    fn deepseek_v3_detected_as_mtp() {
        assert_eq!(
            crate::tuner::mtp_mode_for_model("DeepSeek-V3-0324-Q4_K_M.gguf"),
            crate::tuner::MtpMode::Auto
        );
    }

    #[test]
    fn llama3_not_mtp() {
        assert_eq!(
            crate::tuner::mtp_mode_for_model("Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf"),
            crate::tuner::MtpMode::Disabled
        );
    }

    #[test]
    fn deepseek_coder_v3_detected_as_mtp() {
        assert_eq!(
            crate::tuner::mtp_mode_for_model("DeepSeek-Coder-V3-Q5_K_M.gguf"),
            crate::tuner::MtpMode::Auto
        );
    }
}

#[cfg(test)]
mod license_feature_tests {
    use crate::license_manager::{Feature, LicenseTier};

    #[test]
    fn cluster_mode_gated_to_team_and_enterprise() {
        assert!(LicenseTier::Team.features().contains(&Feature::ClusterMode));
        assert!(LicenseTier::Enterprise
            .features()
            .contains(&Feature::ClusterMode));
    }

    #[test]
    fn cluster_mode_blocked_for_free_and_pro() {
        assert!(!LicenseTier::Free.features().contains(&Feature::ClusterMode));
        assert!(!LicenseTier::Pro.features().contains(&Feature::ClusterMode));
    }

    #[test]
    fn sso_gated_to_enterprise_only() {
        assert!(LicenseTier::Enterprise.features().contains(&Feature::Sso));
        assert!(!LicenseTier::Team.features().contains(&Feature::Sso));
        assert!(!LicenseTier::Pro.features().contains(&Feature::Sso));
        assert!(!LicenseTier::Free.features().contains(&Feature::Sso));
    }

    #[test]
    fn air_gap_gated_to_enterprise_only() {
        assert!(LicenseTier::Enterprise.features().contains(&Feature::AirGap));
        assert!(!LicenseTier::Team.features().contains(&Feature::AirGap));
    }
}
