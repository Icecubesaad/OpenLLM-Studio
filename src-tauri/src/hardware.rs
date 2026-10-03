use crate::error::AppError;
use crate::models::{GpuBackend, GpuDevice, HardwareInfo};
use regex::Regex;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

/// Hardware detector for cross-platform GPU, RAM, and CPU detection
pub struct HardwareDetector {
    platform: Platform,
}

#[derive(Debug, Clone)]
enum Platform {
    Windows,
    MacOS,
    Linux,
}

impl HardwareDetector {
    /// Create a new hardware detector for the current platform
    pub fn new() -> Self {
        let platform = match std::env::consts::OS {
            "windows" => Platform::Windows,
            "macos" => Platform::MacOS,
            "linux" => Platform::Linux,
            _ => Platform::Linux, // Default to Linux for unknown platforms
        };

        Self { platform }
    }

    /// Detect all hardware information using automatic GPU selection.
    pub async fn detect(&self) -> Result<HardwareInfo, AppError> {
        self.detect_with_preference(None).await
    }

    /// Detect all hardware information and prefer a specific GPU name when available.
    pub async fn detect_with_preference(
        &self,
        preferred_gpu_name: Option<&str>,
    ) -> Result<HardwareInfo, AppError> {
        let detected_gpus = self.detect_gpu_inventory().await?;
        let mut selected_gpu = self.select_gpu(&detected_gpus, preferred_gpu_name);
        let ram_gb = self.detect_ram().await?;
        if selected_gpu.backend == GpuBackend::AppleMetal
            && selected_gpu.is_shared_memory
            && selected_gpu.vram_gb <= 0.0
        {
            selected_gpu.vram_gb = ram_gb;
        }
        let available_ram_gb = self.detect_available_ram().await.ok();
        let cpu_cores = self.detect_cpu_cores();
        let (cpu_name, cpu_vendor) = self.detect_cpu_identity().await;
        let disk_space_gb = self.detect_disk_space().await?;
        let usable_ram_gb = calculate_usable_ram_gb(ram_gb, available_ram_gb, &self.platform);
        let usable_vram_gb = calculate_usable_vram_gb(&selected_gpu);

        Ok(HardwareInfo {
            gpu_name: selected_gpu.name.clone(),
            gpu_backend: selected_gpu.backend.clone(),
            vram_gb: selected_gpu.vram_gb,
            ram_gb,
            cpu_cores,
            os: Some(std::env::consts::OS.to_string()),
            cpu_name,
            cpu_vendor,
            available_ram_gb,
            usable_ram_gb: Some(usable_ram_gb),
            usable_vram_gb: Some(usable_vram_gb),
            disk_space_gb: Some(disk_space_gb),
            is_shared_memory: Some(selected_gpu.is_shared_memory),
            selected_gpu_name: Some(selected_gpu.name.clone()),
            available_gpus: Some(detected_gpus),
        })
    }

    /// Detect all GPU candidates based on platform.
    async fn detect_gpu_inventory(&self) -> Result<Vec<GpuDevice>, AppError> {
        match self.platform {
            Platform::Windows => self.detect_windows_gpu_inventory().await,
            Platform::MacOS => self.detect_macos_gpu_inventory().await,
            Platform::Linux => self.detect_linux_gpu_inventory().await,
        }
    }

    fn select_gpu(&self, gpus: &[GpuDevice], preferred_gpu_name: Option<&str>) -> GpuDevice {
        if let Some(preferred_name) = preferred_gpu_name {
            if let Some(gpu) = gpus
                .iter()
                .find(|gpu| gpu.name.eq_ignore_ascii_case(preferred_name))
            {
                return gpu.clone();
            }
        }

        let mut ranked = gpus.to_vec();
        ranked.sort_by(compare_gpu_priority);
        ranked.into_iter().next().unwrap_or(GpuDevice {
            name: "CPU Only".to_string(),
            backend: GpuBackend::CpuOnly,
            vram_gb: 0.0,
            vram_total_gb: 0.0,
            vram_free_gb: 0.0,
            is_shared_memory: false,
            device_id: String::new(),
        })
    }

    /// Detect RAM based on platform
    async fn detect_ram(&self) -> Result<f64, AppError> {
        match self.platform {
            Platform::Windows => self.detect_windows_ram().await,
            Platform::MacOS => self.detect_macos_ram().await,
            Platform::Linux => self.detect_linux_ram().await,
        }
    }

    async fn detect_available_ram(&self) -> Result<f64, AppError> {
        match self.platform {
            Platform::Windows => self.detect_windows_available_ram().await,
            Platform::MacOS => self.detect_macos_available_ram().await,
            Platform::Linux => self.detect_linux_available_ram().await,
        }
    }

    /// Detect CPU core count
    fn detect_cpu_cores(&self) -> usize {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4) // Default to 4 cores if detection fails
    }

    async fn detect_cpu_identity(&self) -> (Option<String>, Option<String>) {
        let name = match self.platform {
            Platform::Windows => self
                .execute_command(
                    "powershell",
                    &[
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name",
                    ],
                )
                .await
                .ok()
                .and_then(|output| first_nonempty_line(&output)),
            Platform::MacOS => self
                .execute_command("sysctl", &["-n", "machdep.cpu.brand_string"])
                .await
                .ok()
                .and_then(|output| first_nonempty_line(&output)),
            Platform::Linux => tokio::fs::read_to_string("/proc/cpuinfo")
                .await
                .ok()
                .and_then(|content| {
                    content
                        .lines()
                        .find_map(|line| line.strip_prefix("model name").and_then(|rest| rest.split(':').nth(1)))
                        .map(|value| value.trim().to_string())
                }),
        };
        let vendor = name.as_deref().map(detect_cpu_vendor);
        (name, vendor)
    }

    /// Detect available disk space
    async fn detect_disk_space(&self) -> Result<f64, AppError> {
        match self.platform {
            Platform::Windows => self.detect_windows_disk_space().await,
            Platform::MacOS => self.detect_macos_disk_space().await,
            Platform::Linux => self.detect_linux_disk_space().await,
        }
    }

    async fn detect_windows_disk_space(&self) -> Result<f64, AppError> {
        // Use Get-CimInstance instead of wmic (wmic removed in Win11 25H2)
        let query = "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,FreeSpace,Size | Format-Table -HideTableHeaders";
        match self
            .execute_command(
                "powershell",
                &["-NoProfile", "-NonInteractive", "-Command", query],
            )
            .await
        {
            Ok(output) => {
                let system_drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
                let system_drive_lower = system_drive.to_lowercase();

                for line in output.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    if parts.len() >= 3 {
                        let drive_id = parts[0].to_lowercase();
                        if drive_id == system_drive_lower {
                            if let Ok(free_bytes) = parts[1].parse::<f64>() {
                                return Ok((free_bytes / 1_073_741_824.0 * 100.0).round() / 100.0);
                            }
                        }
                    }
                }

                // If system drive not found, try first entry
                for line in output.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    if parts.len() >= 2 {
                        if let Ok(free_bytes) = parts[1].parse::<f64>() {
                            return Ok((free_bytes / 1_073_741_824.0 * 100.0).round() / 100.0);
                        }
                    }
                }
            }
            Err(_) => {}
        }
        Ok(100.0) // Default fallback
    }

    async fn detect_macos_disk_space(&self) -> Result<f64, AppError> {
        match self.execute_command("df", &["-k", "/"]).await {
            Ok(output) => {
                let lines: Vec<&str> = output.lines().collect();
                if lines.len() > 1 {
                    let parts: Vec<&str> = lines[1].split_whitespace().collect();
                    if parts.len() >= 4 {
                        if let Ok(available_kb) = parts[3].parse::<f64>() {
                            return Ok((available_kb / 1_048_576.0 * 100.0).round() / 100.0);
                        }
                    }
                }
            }
            Err(_) => {}
        }
        Ok(100.0) // Default fallback
    }

    async fn detect_linux_disk_space(&self) -> Result<f64, AppError> {
        match self.execute_command("df", &["-BG", "/"]).await {
            Ok(output) => {
                let lines: Vec<&str> = output.lines().collect();
                if lines.len() > 1 {
                    let parts: Vec<&str> = lines[1].split_whitespace().collect();
                    if parts.len() >= 4 {
                        let available_str = parts[3].trim_end_matches('G');
                        if let Ok(available_gb) = available_str.parse::<f64>() {
                            return Ok(available_gb);
                        }
                    }
                }
            }
            Err(_) => {}
        }
        Ok(100.0) // Default fallback
    }

    /// Windows GPU detection
    /// Detection order:
    /// 1. nvidia-smi (most accurate for NVIDIA)
    /// 2. Registry qwMemorySize (accurate VRAM for many drivers)
    /// 3. Get-CimInstance Win32_VideoController
    /// 4. Name-only CIM query
    /// Results are merged and deduplicated before selecting a default GPU.
    async fn detect_windows_gpu_inventory(&self) -> Result<Vec<GpuDevice>, AppError> {
        println!("[HW] Starting Windows GPU inventory...");

        let mut detected_gpus: Vec<GpuDevice> = Vec::new();

        println!("[HW] Attempting nvidia-smi...");
        for command in windows_nvidia_smi_commands() {
            match self.execute_command(command.0, &command.1).await {
                Ok(output) => {
                    println!("[HW] nvidia-smi output: {}", output);
                    for line in output.lines() {
                        let line = line.trim();
                        if line.is_empty() {
                            continue;
                        }
                        let parts: Vec<&str> = line.split(',').collect();
                        if parts.len() >= 3 {
                            let name = parts[0].trim().to_string();
                            let total_mb = parse_nvidia_vram_mb(parts[1]);
                            let free_mb = parse_nvidia_vram_mb(parts[2]);
                            let total_gb = round_gb(total_mb / 1024.0);
                            detected_gpus.push(GpuDevice {
                                name,
                                backend: GpuBackend::Nvidia,
                                vram_gb: total_gb,
                                vram_total_gb: total_gb,
                                vram_free_gb: round_gb(free_mb / 1024.0),
                                is_shared_memory: false,
                                device_id: String::new(),
                            });
                        }
                    }
                    break;
                }
                Err(e) => {
                    println!("[HW] nvidia-smi variant failed: {}", e);
                }
            }
        }

        println!("[HW] Attempting registry GPU detection (qwMemorySize)...");
        let reg_query = r#"
Get-ChildItem "HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}" -ErrorAction SilentlyContinue |
  Where-Object { $_.PSChildName -match '^\d{4}$' } |
  ForEach-Object {
    $props = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($props.'DriverDesc' -or $props.'HardwareInformation.StringDescription') {
      $name = if ($props.'HardwareInformation.StringDescription' -is [byte[]]) {
        [System.Text.Encoding]::Unicode.GetString($props.'HardwareInformation.StringDescription').TrimEnd([char]0)
      } elseif ($props.'HardwareInformation.StringDescription') {
        [string]$props.'HardwareInformation.StringDescription'
      } else {
        [string]$props.'DriverDesc'
      }
      $raw = $props.'HardwareInformation.qwMemorySize'
      $bytes = 0
      if ($raw -is [byte[]] -and $raw.Length -ge 8) { $bytes = [BitConverter]::ToUInt64($raw, 0) }
      elseif ($raw -is [UInt64]) { $bytes = $raw }
      elseif ($raw -is [Int64]) { $bytes = [UInt64]$raw }
      elseif ($raw) { try { $bytes = [UInt64]$raw } catch { $bytes = 0 } }
      Write-Output "$name|$bytes"
    }
  }
"#;
        match self
            .execute_command(
                "powershell",
                &["-NoProfile", "-NonInteractive", "-Command", reg_query],
            )
            .await
        {
            Ok(output) => {
                println!("[HW] Registry GPU output: {}", output);
                for line in output.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let parts: Vec<&str> = line.split('|').collect();
                    if parts.len() >= 2 {
                        let name = parts[0].trim().to_string();
                        let vram_bytes: f64 = parts[1].trim().parse().unwrap_or(0.0);
                        let total_gb = round_gb(vram_bytes / 1_073_741_824.0);
                        detected_gpus.push(GpuDevice {
                            backend: classify_windows_gpu_backend(&name, total_gb),
                            is_shared_memory: is_integrated_gpu(&name),
                            name,
                            vram_gb: total_gb,
                            vram_total_gb: total_gb,
                            vram_free_gb: 0.0,
                            device_id: String::new(),
                        });
                    }
                }
            }
            Err(e) => {
                println!("[HW] Registry GPU detection failed: {}", e);
            }
        }

        println!("[HW] Attempting Get-CimInstance GPU detection...");
        let cim_query = "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM, AdapterDACType | Format-Table -HideTableHeaders";
        match self
            .execute_command(
                "powershell",
                &["-NoProfile", "-NonInteractive", "-Command", cim_query],
            )
            .await
        {
            Ok(output) => {
                println!("[HW] CIM GPU output: {}", output);
                for line in output.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    if parts.len() >= 2 {
                        let mut vram_bytes: f64 = 0.0;
                        let mut name_parts_end = parts.len();

                        for (i, &part) in parts.iter().enumerate() {
                            if let Ok(val) = part.parse::<f64>() {
                                if val > 1_000_000.0 {
                                    vram_bytes = val;
                                    name_parts_end = i;
                                    break;
                                }
                            }
                        }

                        let name = if name_parts_end > 0 {
                            parts[..name_parts_end].join(" ")
                        } else {
                            line.to_string()
                        };

                        let total_gb = round_gb(vram_bytes / 1_073_741_824.0);
                        detected_gpus.push(GpuDevice {
                            backend: classify_windows_gpu_backend(&name, total_gb),
                            is_shared_memory: is_integrated_gpu(&name),
                            name,
                            vram_gb: total_gb,
                            vram_total_gb: total_gb,
                            vram_free_gb: 0.0,
                            device_id: String::new(),
                        });
                    }
                }
            }
            Err(e) => {
                println!("[HW] CIM GPU query failed: {}", e);
            }
        }

        println!("[HW] Attempting name-only GPU detection...");
        let name_query = "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name";
        match self
            .execute_command(
                "powershell",
                &["-NoProfile", "-NonInteractive", "-Command", name_query],
            )
            .await
        {
            Ok(output) => {
                println!("[HW] Name-only GPU output: {}", output);
                for line in output.lines() {
                    let name = line.trim().to_string();
                    if name.is_empty() {
                        continue;
                    }
                    detected_gpus.push(GpuDevice {
                        backend: classify_windows_gpu_backend(&name, 0.0),
                        is_shared_memory: is_integrated_gpu(&name),
                        name,
                        vram_gb: 0.0,
                        vram_total_gb: 0.0,
                        vram_free_gb: 0.0,
                        device_id: String::new(),
                    });
                }
            }
            Err(e) => {
                println!("[HW] Name-only GPU query failed: {}", e);
            }
        }

        let deduped = dedupe_gpus(detected_gpus);
        if deduped.is_empty() {
            println!("[HW] Warning: GPU detection failed, falling back to CPU-only mode");
            return Ok(vec![GpuDevice {
                name: "CPU Only".to_string(),
                backend: GpuBackend::CpuOnly,
                vram_gb: 0.0,
                vram_total_gb: 0.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: String::new(),
            }]);
        }

        for gpu in &deduped {
            println!(
                "[HW] Candidate GPU: {} ({} GB, shared={})",
                gpu.name, gpu.vram_gb, gpu.is_shared_memory
            );
        }

        Ok(deduped)
    }

    /// Windows RAM detection
    async fn detect_windows_ram(&self) -> Result<f64, AppError> {
        // Use Get-CimInstance instead of wmic (wmic removed in Win11 25H2)
        let powershell_queries = [
            "Get-CimInstance Win32_ComputerSystem | Select-Object -ExpandProperty TotalPhysicalMemory",
            "(Get-ComputerInfo).CsTotalPhysicalMemory",
        ];

        for query in powershell_queries {
            match self
                .execute_command(
                    "powershell",
                    &["-NoProfile", "-NonInteractive", "-Command", query],
                )
                .await
            {
                Ok(output) => {
                    if let Some(bytes) = parse_windows_ram_output(&output) {
                        return Ok((bytes / 1_073_741_824.0 * 100.0).round() / 100.0);
                    } else {
                        eprintln!("Warning: Failed to parse RAM value from PowerShell output: {}", output);
                    }
                }
                Err(e) => {
                    eprintln!("Warning: PowerShell RAM detection failed: {}", e);
                }
            }
        }

        eprintln!("Falling back to default RAM value: 8GB");
        Ok(8.0) // Default to 8GB if detection fails
    }

    async fn detect_windows_available_ram(&self) -> Result<f64, AppError> {
        let query = "Get-CimInstance Win32_OperatingSystem | Select-Object -ExpandProperty FreePhysicalMemory";
        let output = self
            .execute_command(
                "powershell",
                &["-NoProfile", "-NonInteractive", "-Command", query],
            )
            .await?;

        let free_kb = output
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && line.chars().all(|ch| ch.is_ascii_digit()))
            .and_then(|line| line.parse::<f64>().ok())
            .ok_or_else(|| AppError::HardwareError(format!("Could not parse available RAM: {}", output)))?;

        Ok(round_gb(free_kb / 1_048_576.0))
    }

    /// macOS GPU detection: enumerate all Metal GPUs from system_profiler
    async fn detect_macos_gpu_inventory(&self) -> Result<Vec<GpuDevice>, AppError> {
        match self
            .execute_command("system_profiler", &["SPDisplaysDataType"])
            .await
        {
            Ok(output) => {
                let gpus = parse_macos_gpu_inventory(&output);
                if !gpus.is_empty() {
                    return Ok(gpus);
                }
                eprintln!("Warning: Could not parse any GPU from system_profiler");
            }
            Err(e) => {
                eprintln!("Warning: system_profiler failed: {}", e);
            }
        }

        eprintln!("Warning: GPU detection failed, falling back to CPU-only mode");
        Ok(vec![GpuDevice {
            name: "CPU Only".to_string(),
            backend: GpuBackend::CpuOnly,
            vram_gb: 0.0,
            vram_total_gb: 0.0,
            vram_free_gb: 0.0,
            is_shared_memory: false,
            device_id: String::new(),
        }])
    }

    /// macOS RAM detection
    async fn detect_macos_ram(&self) -> Result<f64, AppError> {
        match self.execute_command("sysctl", &["hw.memsize"]).await {
            Ok(output) => {
                if let Some(value_str) = output.split(':').nth(1) {
                    if let Ok(bytes) = value_str.trim().parse::<f64>() {
                        return Ok((bytes / 1_073_741_824.0 * 100.0).round() / 100.0);
                    } else {
                        eprintln!("Warning: Failed to parse RAM value: {}", value_str);
                    }
                } else {
                    eprintln!("Warning: Unexpected sysctl output format: {}", output);
                }
            }
            Err(e) => {
                eprintln!("Warning: RAM detection failed: {}", e);
            }
        }

        eprintln!("Falling back to default RAM value: 8GB");
        Ok(8.0) // Default to 8GB if detection fails
    }

    async fn detect_macos_available_ram(&self) -> Result<f64, AppError> {
        let page_size = self
            .execute_command("sysctl", &["-n", "hw.pagesize"])
            .await
            .ok()
            .and_then(|output| output.trim().parse::<f64>().ok())
            .unwrap_or(4096.0);
        let output = self.execute_command("vm_stat", &[]).await?;
        let mut pages = 0.0;

        for line in output.lines() {
            let lower = line.to_lowercase();
            if lower.contains("pages free")
                || lower.contains("pages inactive")
                || lower.contains("pages speculative")
            {
                if let Some(value) = line
                    .split(':')
                    .nth(1)
                    .map(|s| s.trim().trim_end_matches('.').replace('.', ""))
                    .and_then(|s| s.parse::<f64>().ok())
                {
                    pages += value;
                }
            }
        }

        if pages > 0.0 {
            Ok(round_gb((pages * page_size) / 1_073_741_824.0))
        } else {
            Err(AppError::HardwareError("Could not parse vm_stat available RAM".to_string()))
        }
    }

    /// Linux GPU detection: enumerate all GPUs.
    /// NVIDIA GPUs are enumerated via nvidia-smi; if none are found, fall back
    /// to single-GPU detection for AMD/Intel/Vulkan.
    async fn detect_linux_gpu_inventory(&self) -> Result<Vec<GpuDevice>, AppError> {
        let mut detected_gpus: Vec<GpuDevice> = Vec::new();

        // Try nvidia-smi first
        match self
            .execute_command(
                "nvidia-smi",
                &[
                    "--query-gpu=name,memory.total,memory.free,gpu_uuid",
                    "--format=csv,noheader",
                ],
            )
            .await
        {
            Ok(output) => {
                for line in output.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    let parts: Vec<&str> = line.split(',').collect();
                    if parts.len() >= 3 {
                        let name = parts[0].trim().to_string();
                        let total_mb = parse_nvidia_vram_mb(parts[1]);
                        let free_mb = if parts.len() >= 3 {
                            parse_nvidia_vram_mb(parts[2])
                        } else {
                            0.0
                        };
                        let device_id = parts.get(3).map(|s| s.trim().to_string()).unwrap_or_default();
                        let total_gb = round_gb(total_mb / 1024.0);
                        detected_gpus.push(GpuDevice {
                            name,
                            backend: GpuBackend::Nvidia,
                            vram_gb: total_gb,
                            vram_total_gb: total_gb,
                            vram_free_gb: round_gb(free_mb / 1024.0),
                            is_shared_memory: false,
                            device_id,
                        });
                    }
                }
            }
            Err(e) => {
                eprintln!("nvidia-smi not available: {}", e);
            }
        }

        if !detected_gpus.is_empty() {
            return Ok(detected_gpus);
        }

        // Try rocm-smi
        match self
            .execute_command("rocm-smi", &["--showproductname", "--showmeminfo", "vram"])
            .await
        {
            Ok(output) => {
                let name_regex = Regex::new(r"GPU\[(\d+)\]\s*:\s*(.+)")?;
                let vram_regex = Regex::new(r"VRAM Total Memory.*:\s*(\d+)")?;

                let mut names: Vec<(String, String)> = Vec::new();
                for cap in name_regex.captures_iter(&output) {
                    let index = cap.get(1).map(|m| m.as_str().to_string()).unwrap_or_default();
                    let name = cap
                        .get(2)
                        .map(|m| m.as_str().trim().to_string())
                        .unwrap_or_else(|| "AMD GPU".to_string());
                    names.push((index, name));
                }

                let mut vrams: Vec<f64> = Vec::new();
                for cap in vram_regex.captures_iter(&output) {
                    let mb: f64 = cap
                        .get(1)
                        .and_then(|m| m.as_str().parse().ok())
                        .unwrap_or(0.0);
                    vrams.push(round_gb(mb / 1024.0));
                }

                for (i, (index, name)) in names.iter().enumerate() {
                    let total_gb = *vrams.get(i).unwrap_or(&0.0);
                    detected_gpus.push(GpuDevice {
                        name: name.clone(),
                        backend: GpuBackend::Amd,
                        vram_gb: total_gb,
                        vram_total_gb: total_gb,
                        vram_free_gb: 0.0,
                        is_shared_memory: false,
                        device_id: format!("rocm:{}", index),
                    });
                }

                if !detected_gpus.is_empty() {
                    return Ok(detected_gpus);
                }
            }
            Err(e) => {
                eprintln!("rocm-smi not available: {}", e);
            }
        }

        // Fallback: read AMD VRAM from the kernel DRM sysfs interface.
        // Available on all modern amdgpu drivers without rocm-smi installed.
        if let Ok(vram_gb) = detect_amd_vram_sysfs() {
            return Ok(vec![GpuDevice {
                name: "AMD GPU".to_string(),
                backend: GpuBackend::Amd,
                vram_gb,
                vram_total_gb: vram_gb,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: String::new(),
            }]);
        }

        // Fallback to CPU-only
        eprintln!("Warning: No GPU detected, falling back to CPU-only mode");
        Ok(vec![GpuDevice {
            name: "CPU Only".to_string(),
            backend: GpuBackend::CpuOnly,
            vram_gb: 0.0,
            vram_total_gb: 0.0,
            vram_free_gb: 0.0,
            is_shared_memory: false,
            device_id: String::new(),
        }])
    }

    /// Linux RAM detection
    async fn detect_linux_ram(&self) -> Result<f64, AppError> {
        match tokio::fs::read_to_string("/proc/meminfo").await {
            Ok(content) => {
                let mem_total_regex = Regex::new(r"MemTotal:\s*(\d+)\s*kB")?;
                if let Some(cap) = mem_total_regex.captures(&content) {
                    if let Some(kb_str) = cap.get(1) {
                        if let Ok(kb) = kb_str.as_str().parse::<f64>() {
                            return Ok((kb / 1_048_576.0 * 100.0).round() / 100.0);
                        } else {
                            eprintln!("Warning: Failed to parse RAM value: {}", kb_str.as_str());
                        }
                    }
                } else {
                    eprintln!("Warning: Could not find MemTotal in /proc/meminfo");
                }
            }
            Err(e) => {
                eprintln!("Warning: Failed to read /proc/meminfo: {}", e);
            }
        }

        eprintln!("Falling back to default RAM value: 8GB");
        Ok(8.0) // Default to 8GB if detection fails
    }

    async fn detect_linux_available_ram(&self) -> Result<f64, AppError> {
        let content = tokio::fs::read_to_string("/proc/meminfo").await?;
        let mem_available_regex = Regex::new(r"MemAvailable:\s*(\d+)\s*kB")?;
        let kb = mem_available_regex
            .captures(&content)
            .and_then(|cap| cap.get(1))
            .and_then(|kb| kb.as_str().parse::<f64>().ok())
            .ok_or_else(|| AppError::HardwareError("Could not find MemAvailable in /proc/meminfo".to_string()))?;
        Ok(round_gb(kb / 1_048_576.0))
    }

    /// Execute a command with timeout (hidden window on Windows)
    #[cfg(target_os = "windows")]
    async fn execute_command(&self, cmd: &str, args: &[&str]) -> Result<String, AppError> {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        
        let output = tokio::time::timeout(
            Duration::from_secs(10),
            Command::new(cmd)
                .args(args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .output(),
        )
        .await
        .map_err(|_| AppError::HardwareError("Command timeout".to_string()))?
        .map_err(|e| AppError::HardwareError(format!("Command execution failed: {}", e)))?;

        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).to_string())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr);
            Err(AppError::HardwareError(format!(
                "Command failed: {}",
                stderr
            )))
        }
    }

    /// Execute a command with timeout (non-Windows)
    #[cfg(not(target_os = "windows"))]
    async fn execute_command(&self, cmd: &str, args: &[&str]) -> Result<String, AppError> {
        let output = tokio::time::timeout(
            Duration::from_secs(10),
            Command::new(cmd)
                .args(args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .output(),
        )
        .await
        .map_err(|_| AppError::HardwareError("Command timeout".to_string()))?
        .map_err(|e| AppError::HardwareError(format!("Command execution failed: {}", e)))?;

        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).to_string())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr);
            Err(AppError::HardwareError(format!(
                "Command failed: {}",
                stderr
            )))
        }
    }
}

fn parse_windows_ram_output(output: &str) -> Option<f64> {
    output
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && line.chars().all(|ch| ch.is_ascii_digit()))
        .and_then(|line| line.parse::<f64>().ok())
}

fn first_nonempty_line(output: &str) -> Option<String> {
    output
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.to_string())
}

fn detect_cpu_vendor(name: &str) -> String {
    let lower = name.to_lowercase();
    if lower.contains("intel") {
        "Intel".to_string()
    } else if lower.contains("amd") || lower.contains("ryzen") || lower.contains("epyc") {
        "AMD".to_string()
    } else if lower.contains("apple") {
        "Apple".to_string()
    } else if lower.contains("qualcomm") || lower.contains("snapdragon") {
        "Qualcomm".to_string()
    } else if lower.contains("arm") {
        "ARM".to_string()
    } else {
        "Unknown".to_string()
    }
}

fn calculate_usable_ram_gb(
    total_ram_gb: f64,
    available_ram_gb: Option<f64>,
    platform: &Platform,
) -> f64 {
    let os_reserve = match platform {
        Platform::Windows => 2.5,
        Platform::MacOS => 2.0,
        Platform::Linux => 1.5,
    };
    let app_reserve = 0.75;
    let total_based = (total_ram_gb - os_reserve - app_reserve).max(total_ram_gb * 0.35);
    let live_based = available_ram_gb
        .map(|available| {
            let transient_budget = (available - app_reserve).max(0.5);
            transient_budget.max(total_based * 0.8)
        })
        .unwrap_or(total_based);

    round_gb(total_based.min(live_based).clamp(0.5, total_ram_gb.max(0.5)))
}

pub fn estimate_usable_ram_gb_for_runtime(total_ram_gb: f64, available_ram_gb: Option<f64>) -> f64 {
    let platform = match std::env::consts::OS {
        "windows" => Platform::Windows,
        "macos" => Platform::MacOS,
        _ => Platform::Linux,
    };
    calculate_usable_ram_gb(total_ram_gb, available_ram_gb, &platform)
}

fn calculate_usable_vram_gb(gpu: &GpuDevice) -> f64 {
    if gpu.backend == GpuBackend::CpuOnly || gpu.vram_gb <= 0.0 {
        return 0.0;
    }

    if gpu.is_shared_memory && gpu.backend != GpuBackend::AppleMetal {
        return 0.0;
    }

    let reserve = if gpu.vram_gb >= 16.0 {
        1.5
    } else if gpu.vram_gb >= 8.0 {
        1.0
    } else if gpu.vram_gb >= 4.0 {
        0.75
    } else {
        0.5
    };

    round_gb((gpu.vram_gb - reserve).max(0.0))
}

pub fn estimate_usable_vram_gb_for_runtime(
    backend: &GpuBackend,
    vram_gb: f64,
    is_shared_memory: bool,
) -> f64 {
    calculate_usable_vram_gb(&GpuDevice {
        name: String::new(),
        backend: backend.clone(),
        vram_gb,
        vram_total_gb: vram_gb,
        vram_free_gb: 0.0,
        is_shared_memory,
        device_id: String::new(),
    })
}

/// Check if a GPU name corresponds to an integrated GPU (uses shared system RAM)
fn is_integrated_gpu(name: &str) -> bool {
    let lowercase_name = name.to_lowercase();

    // Intel integrated GPUs
    if lowercase_name.contains("intel")
        && (lowercase_name.contains("uhd")
            || lowercase_name.contains("iris")
            || lowercase_name.contains("hd graphics")
            || lowercase_name.contains("xe graphics")
            || lowercase_name.contains("graphics"))
        && !lowercase_name.contains("arc") // Arc is dedicated
    {
        return true;
    }

    // AMD integrated (APU) GPUs — e.g. "AMD Radeon(TM) Graphics"
    // Exclude known dedicated AMD GPUs that might match the substring checks:
    // Radeon VII (16GB HBM2 dedicated), Radeon Pro VII, RX series.
    if lowercase_name.contains("amd")
        && !lowercase_name.contains("rx")
        && !lowercase_name.contains("radeon vii")
        && !lowercase_name.contains("pro vii")
        && (lowercase_name.contains("radeon(tm)")
            || lowercase_name.contains("radeon graphics")
            || lowercase_name.contains("radeon vega")
            || lowercase_name.contains("radeon vII"))
    {
        return true;
    }

    // Microsoft Basic Display Adapter (no real GPU)
    if lowercase_name.contains("microsoft basic display") {
        return true;
    }

    false
}

fn classify_windows_gpu_backend(name: &str, _vram_gb: f64) -> GpuBackend {
    let lowercase_name = name.to_lowercase();

    if lowercase_name.contains("nvidia")
        || lowercase_name.contains("geforce")
        || lowercase_name.contains("quadro")
        || lowercase_name.contains("rtx")
    {
        return GpuBackend::Nvidia;
    }

    if lowercase_name.contains("amd") || lowercase_name.contains("radeon") {
        return GpuBackend::Amd;
    }

    if lowercase_name.contains("intel")
        || lowercase_name.contains("arc")
        || lowercase_name.contains("iris")
        || lowercase_name.contains("uhd graphics")
        || lowercase_name.contains("hd graphics")
    {
        return GpuBackend::Intel;
    }

    GpuBackend::CpuOnly
}

fn round_gb(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn parse_nvidia_vram_mb(raw: &str) -> f64 {
    let num_str = raw.trim().split_whitespace().next().unwrap_or("0");
    // Strip thousands separators (commas, thin spaces, no-break spaces)
    // that nvidia-smi produces in some locales
    let cleaned = num_str.replace(',', "").replace('\u{202f}', "").replace('\u{00a0}', "");
    cleaned.parse::<f64>().unwrap_or(0.0)
}

/// Parse the system_profiler SPDisplaysDataType output into a list of GPUs.
/// Each GPU block starts with a 4-space-indented header line and contains
/// `Chipset Model`, optional `VRAM`/`VRAM (Total)`, and `Metal Support`.
fn parse_macos_gpu_inventory(output: &str) -> Vec<GpuDevice> {
    let mut gpus = Vec::new();
    let chipset_regex = Regex::new(r"Chipset Model:\s*(.+)").ok();
    let vram_regex = Regex::new(r"VRAM(?:\s*\(Total\))?\s*:\s*(\d+)\s*([GM])B").ok();
    let generic_gb_regex = Regex::new(r"(\d+)\s*([GM])B").ok();

    // Split output into display adapter blocks. A block starts with a line that
    // has exactly 4 leading spaces followed by non-whitespace (the adapter name).
    let mut current_block: Vec<&str> = Vec::new();
    let mut blocks: Vec<Vec<&str>> = Vec::new();

    for line in output.lines() {
        if line.starts_with("    ") && !line.starts_with("     ") && !line.trim().is_empty() {
            if !current_block.is_empty() {
                blocks.push(current_block);
            }
            current_block = vec![line];
        } else if !current_block.is_empty() {
            current_block.push(line);
        }
    }
    if !current_block.is_empty() {
        blocks.push(current_block);
    }

    for (index, block) in blocks.iter().enumerate() {
        let block_text = block.join("\n");

        let name = chipset_regex
            .as_ref()
            .and_then(|re| re.captures(&block_text))
            .and_then(|cap| cap.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_else(|| {
                block
                    .first()
                    .map(|line| line.trim().trim_end_matches(':').to_string())
                    .unwrap_or_else(|| format!("GPU {}", index))
            });

        let is_apple_silicon = name.starts_with("Apple M");
        let backend = if is_apple_silicon {
            GpuBackend::AppleMetal
        } else if name.contains("NVIDIA") {
            GpuBackend::Nvidia
        } else if name.contains("AMD") || name.contains("Radeon") {
            GpuBackend::Amd
        } else if name.contains("Intel") {
            GpuBackend::Intel
        } else {
            GpuBackend::CpuOnly
        };

        // Metal-capable GPUs are the ones we care about; skip blocks without Metal support
        // unless they are Apple Silicon (always Metal).
        let has_metal = block_text.contains("Metal Support") || is_apple_silicon;
        if backend == GpuBackend::CpuOnly && !has_metal {
            continue;
        }

        let mut vram_gb = vram_regex
            .as_ref()
            .and_then(|re| re.captures(&block_text))
            .map(|cap| {
                let value: f64 = cap.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0.0);
                let unit = cap.get(2).map(|m| m.as_str()).unwrap_or("G");
                if unit == "G" { value } else { value / 1024.0 }
            })
            .unwrap_or(0.0);

        if vram_gb == 0.0 {
            if let Some(re) = generic_gb_regex.as_ref() {
                vram_gb = re
                    .captures_iter(&block_text)
                    .filter_map(|cap| {
                        let value: f64 = cap.get(1)?.as_str().parse().ok()?;
                        let unit = cap.get(2)?.as_str();
                        let gb = if unit == "G" { value } else { value / 1024.0 };
                        if gb >= 0.5 && gb <= 128.0 { Some(gb) } else { None }
                    })
                    .max_by(|a, b| a.partial_cmp(b).unwrap())
                    .unwrap_or(0.0);
            }
        }

        gpus.push(GpuDevice {
            name,
            backend,
            vram_gb,
            vram_total_gb: vram_gb,
            vram_free_gb: 0.0,
            is_shared_memory: is_apple_silicon,
            device_id: format!("metal:{}", index),
        });
    }

    gpus
}

/// Attempt to read AMD GPU VRAM from the kernel DRM sysfs interface.
/// Returns VRAM in GB if successful, Err otherwise.
/// Path: /sys/class/drm/card{N}/device/mem_info_vram_total
fn detect_amd_vram_sysfs() -> Result<f64, ()> {
    for card_num in 0..4 {
        let path = format!("/sys/class/drm/card{}/device/mem_info_vram_total", card_num);
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(bytes) = content.trim().parse::<f64>() {
                let vram_gb = bytes / 1_073_741_824.0;
                if vram_gb > 0.5 {
                    return Ok(round_gb(vram_gb));
                }
            }
        }
    }
    Err(())
}

fn compare_gpu_priority(a: &GpuDevice, b: &GpuDevice) -> std::cmp::Ordering {
    let shared_ord = a.is_shared_memory.cmp(&b.is_shared_memory);
    if shared_ord != std::cmp::Ordering::Equal {
        return shared_ord;
    }

    let vram_ord = b
        .vram_gb
        .partial_cmp(&a.vram_gb)
        .unwrap_or(std::cmp::Ordering::Equal);
    if vram_ord != std::cmp::Ordering::Equal {
        return vram_ord;
    }

    backend_priority(&b.backend).cmp(&backend_priority(&a.backend))
}

fn backend_priority(backend: &GpuBackend) -> u8 {
    match backend {
        GpuBackend::Nvidia => 4,
        GpuBackend::Amd => 3,
        GpuBackend::Intel => 2,
        GpuBackend::AppleMetal => 1,
        GpuBackend::CpuOnly => 0,
    }
}

fn dedupe_gpus(gpus: Vec<GpuDevice>) -> Vec<GpuDevice> {
    use std::collections::BTreeMap;

    let mut deduped: BTreeMap<String, GpuDevice> = BTreeMap::new();

    for gpu in gpus {
        let key = gpu.name.to_lowercase();
        match deduped.get_mut(&key) {
            Some(existing) => {
                existing.vram_gb = existing.vram_gb.max(gpu.vram_gb);
                existing.vram_total_gb = existing.vram_total_gb.max(gpu.vram_total_gb);
                existing.vram_free_gb = existing.vram_free_gb.max(gpu.vram_free_gb);
                existing.is_shared_memory = existing.is_shared_memory && gpu.is_shared_memory;
                if backend_priority(&gpu.backend) > backend_priority(&existing.backend) {
                    existing.backend = gpu.backend;
                }
            }
            None => {
                deduped.insert(key, gpu);
            }
        }
    }

    let mut values: Vec<GpuDevice> = deduped.into_values().collect();
    values.sort_by(compare_gpu_priority);
    values
}

fn windows_nvidia_smi_commands() -> Vec<(&'static str, Vec<&'static str>)> {
    vec![
        (
            "nvidia-smi",
            vec!["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader"],
        ),
        (
            r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe",
            vec!["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader"],
        ),
        (
            r"C:\Windows\System32\nvidia-smi.exe",
            vec!["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader"],
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hardware_detector_creation() {
        let detector = HardwareDetector::new();
        assert!(matches!(
            detector.platform,
            Platform::Windows | Platform::MacOS | Platform::Linux
        ));
    }

    #[test]
    fn test_cpu_cores_detection() {
        let detector = HardwareDetector::new();
        let cores = detector.detect_cpu_cores();
        assert!(cores > 0);
        assert!(cores <= 256);
    }

    #[test]
    fn test_parse_windows_ram_output() {
        let output = "TotalPhysicalMemory\r\n34042683392\r\n\r\n";
        assert_eq!(parse_windows_ram_output(output), Some(34_042_683_392.0));
    }

    #[test]
    fn test_usable_ram_does_not_collapse_when_live_available_is_low() {
        let usable = calculate_usable_ram_gb(7.33, Some(1.1), &Platform::Windows);
        assert!(
            usable >= 3.0,
            "usable RAM should use installed-memory budget, got {}",
            usable
        );
    }

    #[test]
    fn test_usable_ram_caps_to_total_based_budget_when_live_available_is_high() {
        let usable = calculate_usable_ram_gb(7.33, Some(6.5), &Platform::Windows);
        assert!(
            (usable - 4.08).abs() < 0.05,
            "usable RAM should reserve OS/app memory, got {}",
            usable
        );
    }

    #[test]
    fn test_classify_windows_gpu_backend_detects_intel_arc() {
        assert!(matches!(
            classify_windows_gpu_backend("Intel Arc A770 Graphics", 16.0),
            GpuBackend::Intel
        ));
    }

    #[test]
    fn test_classify_windows_gpu_backend_detects_intel_iris() {
        assert!(matches!(
            classify_windows_gpu_backend("Intel Iris Xe Graphics", 1.0),
            GpuBackend::Intel
        ));
    }

    #[test]
    fn test_is_integrated_gpu_intel_iris() {
        assert!(is_integrated_gpu("Intel Iris Xe Graphics"));
    }

    #[test]
    fn test_is_integrated_gpu_intel_uhd() {
        assert!(is_integrated_gpu("Intel UHD Graphics 630"));
    }

    #[test]
    fn test_is_integrated_gpu_intel_arc_dedicated() {
        assert!(!is_integrated_gpu("Intel Arc A770 Graphics"));
    }

    #[test]
    fn test_is_integrated_gpu_nvidia_dedicated() {
        assert!(!is_integrated_gpu("NVIDIA GeForce RTX 4070"));
    }

    #[test]
    fn test_is_integrated_gpu_amd_apu() {
        assert!(is_integrated_gpu("AMD Radeon(TM) Graphics"));
    }

    #[test]
    fn test_is_integrated_gpu_amd_rx_dedicated() {
        assert!(!is_integrated_gpu("AMD Radeon RX 6800 XT"));
    }

    #[test]
    fn test_is_integrated_gpu_radeon_vii_dedicated() {
        assert!(!is_integrated_gpu("AMD Radeon VII"));
    }

    #[test]
    fn test_is_integrated_gpu_radeon_pro_vii_dedicated() {
        assert!(!is_integrated_gpu("Radeon Pro VII"));
    }

    #[test]
    fn test_is_integrated_gpu_radeon_vega_64_dedicated() {
        assert!(!is_integrated_gpu("AMD Radeon RX Vega 64"));
    }

    #[test]
    fn test_parse_nvidia_vram_mb_plain() {
        assert_eq!(parse_nvidia_vram_mb("12288 MiB"), 12288.0);
    }

    #[test]
    fn test_parse_nvidia_vram_mb_with_thousands_separator() {
        assert_eq!(parse_nvidia_vram_mb("12,288 MiB"), 12288.0);
    }

    #[test]
    fn test_parse_nvidia_vram_mb_with_nbsp() {
        assert_eq!(parse_nvidia_vram_mb("12288\u{00a0}MiB"), 12288.0);
    }

    #[test]
    fn test_classify_windows_gpu_backend_amd_always_amd() {
        assert!(matches!(
            classify_windows_gpu_backend("AMD Radeon RX 6800 XT", 0.0),
            GpuBackend::Amd
        ));
    }

    #[test]
    fn test_compare_gpu_priority_prefers_dedicated_then_vram() {
        let mut gpus = vec![
            GpuDevice {
                name: "AMD Radeon(TM) Graphics".to_string(),
                backend: GpuBackend::Amd,
                vram_gb: 0.5,
                vram_total_gb: 0.5,
                vram_free_gb: 0.0,
                is_shared_memory: true,
                device_id: String::new(),
            },
            GpuDevice {
                name: "NVIDIA GeForce RTX 4080".to_string(),
                backend: GpuBackend::Nvidia,
                vram_gb: 16.0,
                vram_total_gb: 16.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: String::new(),
            },
        ];

        gpus.sort_by(compare_gpu_priority);
        assert_eq!(gpus[0].name, "NVIDIA GeForce RTX 4080");
    }

    #[test]
    fn test_dedupe_gpus_keeps_highest_vram_entry() {
        let gpus = vec![
            GpuDevice {
                name: "AMD Radeon RX 7800 XT".to_string(),
                backend: GpuBackend::Amd,
                vram_gb: 4.0,
                vram_total_gb: 4.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: String::new(),
            },
            GpuDevice {
                name: "AMD Radeon RX 7800 XT".to_string(),
                backend: GpuBackend::Amd,
                vram_gb: 16.0,
                vram_total_gb: 16.0,
                vram_free_gb: 0.0,
                is_shared_memory: false,
                device_id: String::new(),
            },
        ];

        let deduped = dedupe_gpus(gpus);
        assert_eq!(deduped.len(), 1);
        assert_eq!(deduped[0].vram_gb, 16.0);
    }

    #[tokio::test]
    async fn hardware_inventory_returns_all_gpus() {
        let detector = HardwareDetector::new();
        let gpus = detector.detect_gpu_inventory().await.expect("GPU inventory detection should not fail");

        assert!(
            !gpus.is_empty(),
            "detect_gpu_inventory must return at least one GPU entry"
        );

        for gpu in &gpus {
            assert!(
                gpu.vram_total_gb >= 0.0,
                "GPU {} must report a non-negative total VRAM",
                gpu.name
            );
            assert!(
                gpu.vram_free_gb >= 0.0,
                "GPU {} must report a non-negative free VRAM",
                gpu.name
            );
            assert!(
                gpu.vram_free_gb <= gpu.vram_total_gb,
                "GPU {} free VRAM ({}) must not exceed total VRAM ({})",
                gpu.name,
                gpu.vram_free_gb,
                gpu.vram_total_gb
            );
            assert!(
                (gpu.vram_gb - gpu.vram_total_gb).abs() < 0.001,
                "GPU {} vram_gb must match vram_total_gb",
                gpu.name
            );
        }
    }
}
