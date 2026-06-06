use serde::{Deserialize, Serialize};
use std::time::Instant;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerformanceMetrics {
    pub tokens_per_sec: f64,
    pub vram_used_gb: f64,
    pub vram_total_gb: f64,
    pub gpu_temp_celsius: f64,
    pub cpu_usage_percent: f64,
    pub ram_used_gb: f64,
    pub ram_total_gb: f64,
    pub timestamp: i64,
}

/// Tracks token throughput for a single generation session.
pub struct TokenThroughputTracker {
    start: Instant,
    token_count: u64,
}

impl TokenThroughputTracker {
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            token_count: 0,
        }
    }

    pub fn record_token(&mut self) {
        self.token_count += 1;
    }

    pub fn tokens_per_sec(&self) -> f64 {
        let elapsed = self.start.elapsed().as_secs_f64();
        if elapsed < 0.001 {
            0.0
        } else {
            self.token_count as f64 / elapsed
        }
    }

    pub fn reset(&mut self) {
        self.start = Instant::now();
        self.token_count = 0;
    }
}

pub struct MetricsCollector;

impl MetricsCollector {
    pub fn new() -> Self {
        Self
    }

    /// Collect real-time system performance metrics.
    ///
    /// Uses platform-specific queries to read CPU/RAM/GPU usage.
    /// Falls back to 0.0 for any metric that cannot be read.
    pub async fn collect(&self) -> Result<PerformanceMetrics, String> {
        let timestamp = chrono::Utc::now().timestamp();
        let platform = std::env::consts::OS;

        let (cpu_usage, ram_used, ram_total) = match platform {
            "windows" => collect_windows_cpu_ram().await,
            "macos" => collect_macos_cpu_ram().await,
            "linux" => collect_linux_cpu_ram().await,
            _ => (0.0, 0.0, 0.0),
        };

        let (vram_used, vram_total, gpu_temp) = collect_nvidia_gpu_metrics().await;

        Ok(PerformanceMetrics {
            tokens_per_sec: 0.0,
            vram_used_gb: vram_used,
            vram_total_gb: vram_total,
            gpu_temp_celsius: gpu_temp,
            cpu_usage_percent: cpu_usage,
            ram_used_gb: ram_used,
            ram_total_gb: ram_total,
            timestamp,
        })
    }
}

async fn execute_command(program: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output()
        .await
        .map_err(|e| format!("Failed to run '{}': {}", program, e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Command '{}' failed: {}", program, stderr));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

async fn collect_nvidia_gpu_metrics() -> (f64, f64, f64) {
    // Try nvidia-smi for temperature, VRAM used/total, and utilization
    let query = "temperature.gpu,memory.used,memory.total,utilization.gpu";
    let args = vec![
        "--query-gpu=".to_string() + query,
        "--format=csv,noheader,nounits".to_string(),
    ];

    let raw_args: Vec<&str> = args.iter().map(|s| s.as_str()).collect();

    match execute_command("nvidia-smi", &raw_args).await {
        Ok(output) => {
            let line = output.lines().next().unwrap_or("").trim();
            let parts: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
            if parts.len() >= 3 {
                let temp = parts.get(0).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                let vram_used_mb = parts.get(1).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                let vram_total_mb = parts.get(2).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                return (
                    vram_used_mb / 1024.0,
                    vram_total_mb / 1024.0,
                    temp,
                );
            }
        }
        Err(_) => {
            // nvidia-smi not available — silently skip GPU metrics
        }
    }

    (0.0, 0.0, 0.0)
}

async fn collect_windows_cpu_ram() -> (f64, f64, f64) {
    let cpu_query = "Get-CimInstance Win32_Processor | Select-Object -ExpandProperty LoadPercentage";
    let cpu_usage = match execute_command(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", cpu_query],
    )
    .await
    {
        Ok(output) => output.trim().parse::<f64>().unwrap_or(0.0),
        Err(_) => 0.0,
    };

    let ram_query = "Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory | Format-Table -HideTableHeaders";
    let (ram_used_mb, ram_total_mb) = match execute_command(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", ram_query],
    )
    .await
    {
        Ok(output) => {
            let line = output.lines().next().unwrap_or("").trim();
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 2 {
                let total_kb = parts[0].parse::<f64>().unwrap_or(0.0);
                let free_kb = parts[1].parse::<f64>().unwrap_or(0.0);
                let used_kb = total_kb - free_kb;
                (used_kb / 1024.0, total_kb / 1024.0)
            } else {
                (0.0, 0.0)
            }
        }
        Err(_) => (0.0, 0.0),
    };

    (cpu_usage, ram_used_mb / 1024.0, ram_total_mb / 1024.0)
}

async fn collect_macos_cpu_ram() -> (f64, f64, f64) {
    // CPU: use top for a single sample
    let mut usage = 0.0;
    if let Ok(output) = execute_command("top", &["-l", "1", "-n", "0"]).await {
        for line in output.lines() {
            if line.contains("CPU usage") {
                // "CPU usage: 12.34% user, 5.67% sys, 81.99% idle"
                let parts: Vec<&str> = line.split(',').collect();
                if parts.len() >= 2 {
                    let user = parts[0]
                        .split_whitespace()
                        .last()
                        .and_then(|s| s.trim_end_matches('%').parse::<f64>().ok())
                        .unwrap_or(0.0);
                    let sys = parts[1]
                        .trim()
                        .split_whitespace()
                        .last()
                        .and_then(|s| s.trim_end_matches('%').parse::<f64>().ok())
                        .unwrap_or(0.0);
                    usage = user + sys;
                    break;
                }
            }
        }
    }

    let (ram_used_gb, ram_total_gb) = match execute_command("vm_stat", &[]).await {
        Ok(output) => {
            let mut page_size: u64 = 4096;
            let mut free_pages: u64 = 0;
            let mut active_pages: u64 = 0;
            let mut inactive_pages: u64 = 0;
            let mut wired_pages: u64 = 0;

            for line in output.lines() {
                if line.starts_with("Mach Virtual Memory Statistics") {
                    if let Some(size_str) = line.split("page size of ").nth(1) {
                        page_size = size_str
                            .split_whitespace()
                            .next()
                            .and_then(|s| s.parse().ok())
                            .unwrap_or(4096);
                    }
                } else if line.contains("Pages free:") {
                    free_pages = parse_vm_stat_value(line);
                } else if line.contains("Pages active:") {
                    active_pages = parse_vm_stat_value(line);
                } else if line.contains("Pages inactive:") {
                    inactive_pages = parse_vm_stat_value(line);
                } else if line.contains("Pages wired down:") {
                    wired_pages = parse_vm_stat_value(line);
                }
            }

            let used_pages = active_pages + inactive_pages + wired_pages;
            let total_pages = used_pages + free_pages;
            (
                (used_pages * page_size) as f64 / 1_073_741_824.0,
                (total_pages * page_size) as f64 / 1_073_741_824.0,
            )
        }
        Err(_) => (0.0, 0.0),
    };

    (usage, ram_used_gb, ram_total_gb)
}

fn parse_vm_stat_value(line: &str) -> u64 {
    line.split(':')
        .nth(1)
        .and_then(|s| s.trim().trim_end_matches('.').parse().ok())
        .unwrap_or(0)
}

async fn collect_linux_cpu_ram() -> (f64, f64, f64) {
    // CPU: read /proc/stat once (instant snapshot, not averaged)
    let cpu_usage = match tokio::fs::read_to_string("/proc/stat").await {
        Ok(content) => {
            let line = content.lines().next().unwrap_or("");
            let parts: Vec<u64> = line
                .split_whitespace()
                .skip(1)
                .filter_map(|s| s.parse().ok())
                .collect();
            if parts.len() >= 4 {
                let total: u64 = parts.iter().sum();
                let idle = parts[3];
                if total > 0 {
                    ((total - idle) as f64 / total as f64) * 100.0
                } else {
                    0.0
                }
            } else {
                0.0
            }
        }
        Err(_) => 0.0,
    };

    // RAM: read /proc/meminfo
    let (ram_used_kb, ram_total_kb) = match tokio::fs::read_to_string("/proc/meminfo").await {
        Ok(content) => {
            let mut total_kb: f64 = 0.0;
            let mut free_kb: f64 = 0.0;
            let mut buffers_kb: f64 = 0.0;
            let mut cached_kb: f64 = 0.0;

            for line in content.lines() {
                if line.starts_with("MemTotal:") {
                    total_kb = parse_meminfo_kb(line);
                } else if line.starts_with("MemFree:") {
                    free_kb = parse_meminfo_kb(line);
                } else if line.starts_with("Buffers:") {
                    buffers_kb = parse_meminfo_kb(line);
                } else if line.starts_with("Cached:") {
                    cached_kb = parse_meminfo_kb(line);
                }
            }

            let used_kb = total_kb - free_kb - buffers_kb - cached_kb;
            (used_kb.max(0.0), total_kb)
        }
        Err(_) => (0.0, 0.0),
    };

    (cpu_usage, ram_used_kb / 1024.0 / 1024.0, ram_total_kb / 1024.0 / 1024.0)
}

fn parse_meminfo_kb(line: &str) -> f64 {
    line.split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0.0)
}
