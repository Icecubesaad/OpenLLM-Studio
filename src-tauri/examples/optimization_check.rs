//! Standalone verification of the L0 inference-optimization defaults.
//!
//! This is NOT a `cargo test` target (the lib test binary fails to load on this
//! Windows host with STATUS_ENTRYPOINT_NOT_FOUND / 0xc0000139 — an environment
//! loader issue, not a logic fault). It instead runs as a normal example binary
//! so the pure `OptimizationCalculator` logic can be exercised end-to-end.
//!
//! Run:  cargo run --example optimization_check

use openllm_studio_lib::models::{GpuBackend, HardwareInfo};
use openllm_studio_lib::optimization::OptimizationCalculator;

fn hw(
    gpu_name: &str,
    backend: GpuBackend,
    vram_gb: f64,
    ram_gb: f64,
    cpu_cores: usize,
    is_shared_memory: Option<bool>,
) -> HardwareInfo {
    HardwareInfo {
        gpu_name: gpu_name.to_string(),
        gpu_backend: backend,
        vram_gb,
        ram_gb,
        cpu_cores,
        os: None,
        cpu_name: None,
        cpu_vendor: None,
        available_ram_gb: None,
        usable_ram_gb: None,
        usable_vram_gb: None,
        disk_space_gb: None,
        is_shared_memory,
        selected_gpu_name: None,
        available_gpus: None,
    }
}

fn check(name: &str, cond: bool) {
    if cond {
        println!("  PASS: {}", name);
    } else {
        println!("  FAIL: {}", name);
        std::process::exit(1);
    }
}

fn main() {
    let mut failures = 0;
    let guard = || {};

    // --- Dedicated GPU (NVIDIA RTX 3060, 12GB) ---
    println!("[dedicated GPU] NVIDIA RTX 3060 / 12GB");
    let p = OptimizationCalculator::compute_spawn_params(&hw(
        "NVIDIA GeForce RTX 3060",
        GpuBackend::Nvidia,
        12.0,
        32.0,
        16,
        Some(false),
    ));
    check("num_gpu == -1 (all layers on GPU)", p.num_gpu == -1);
    check("flash_attention on", p.use_flash_attention);
    check(
        "L0.1 speculative_decoding OFF by default",
        !p.use_speculative_decoding,
    );
    check("prompt_caching on", p.use_prompt_caching);
    check("L0.2 parallel_slots == 1", p.parallel_slots == 1);
    check("L0.3 use_no_mmap true (GPU)", p.use_no_mmap);
    // L1.2: KV cache defaults to "auto" (resolved adaptively at spawn time)
    check("L1.2 cache_type_k == auto", p.cache_type_k == "auto");
    check("L1.2 cache_type_v == auto", p.cache_type_v == "auto");
    // L1.1/1.3/1.5: opt-in flags default off/unset
    check("L1.1 use_fit == false", !p.use_fit);
    check("L1.3 n_cpu_moe == None", p.n_cpu_moe.is_none());
    check("L1.5 ubatch_size == None", p.ubatch_size.is_none());

    // --- Integrated / shared-memory GPU (Intel UHD, 0.5GB shared) ---
    println!("[integrated GPU] Intel UHD / 0.5GB shared");
    let p = OptimizationCalculator::compute_spawn_params(&hw(
        "Intel UHD Graphics",
        GpuBackend::Intel,
        0.5,
        16.0,
        8,
        Some(true),
    ));
    check("num_gpu == 0 (forced CPU)", p.num_gpu == 0);
    check("flash_attention off", !p.use_flash_attention);
    check("speculative_decoding off", !p.use_speculative_decoding);
    check("prompt_caching on (disk-based)", p.use_prompt_caching);
    check("parallel_slots == 1", p.parallel_slots == 1);
    check("use_no_mmap false (CPU keeps mmap)", !p.use_no_mmap);

    // --- CPU only (no GPU) ---
    println!("[cpu only] no GPU");
    let p = OptimizationCalculator::compute_spawn_params(&hw(
        "None",
        GpuBackend::CpuOnly,
        0.0,
        32.0,
        20,
        None,
    ));
    check("num_gpu == 0", p.num_gpu == 0);
    check("flash_attention off", !p.use_flash_attention);
    check("speculative_decoding off", !p.use_speculative_decoding);
    check("prompt_caching on", p.use_prompt_caching);
    check("parallel_slots == 1", p.parallel_slots == 1);
    check("use_no_mmap false", !p.use_no_mmap);

    let _ = (guard, &mut failures);
    println!("\nALL OPTIMIZATION L0 CHECKS PASSED");
}
