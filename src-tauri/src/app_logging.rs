use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};

pub struct LogRedirectGuards {
    #[allow(dead_code)]
    stdout_file: File,
    #[allow(dead_code)]
    stderr_file: File,
}

const MAX_LOG_SIZE: u64 = 10 * 1024 * 1024; // 10MB
const MAX_LOG_FILES: usize = 5;

fn rotate_logs(logs_dir: &Path) -> Result<(), String> {
    let log_path = logs_dir.join("openllm-studio.log");
    if let Ok(metadata) = fs::metadata(&log_path) {
        if metadata.len() > MAX_LOG_SIZE {
            // Rotate existing backups
            for i in (1..MAX_LOG_FILES).rev() {
                let old_path = logs_dir.join(format!("openllm-studio.log.{}", i));
                let new_path = logs_dir.join(format!("openllm-studio.log.{}", i + 1));
                let _ = fs::rename(&old_path, &new_path);
            }
            let backup_path = logs_dir.join("openllm-studio.log.1");
            let _ = fs::rename(&log_path, &backup_path);
            // Clean up oldest if it exists
            let oldest = logs_dir.join(format!("openllm-studio.log.{}", MAX_LOG_FILES + 1));
            let _ = fs::remove_file(&oldest);
        }
    }
    Ok(())
}

/// Return the tail of the crash log for diagnostics (Settings → Diagnostics).
/// Combines the release-mode log redirect file with the always-on panic hook
/// log so support can see what happened before a crash, even in dev builds.
#[tauri::command]
pub fn get_crash_log(
    app: tauri::AppHandle,
    max_lines: Option<usize>,
) -> Result<String, String> {
    collect_crash_log(&app, max_lines.unwrap_or(200))
}

fn collect_crash_log(app: &tauri::AppHandle, max: usize) -> Result<String, String> {
    use std::io::Read;
    use tauri::Manager;

    let mut collected: Vec<String> = Vec::new();

    // Primary: release-mode log redirect file.
    if let Ok(dir) = app.path().app_data_dir() {
        let log_path = dir.join("logs").join("openllm-studio.log");
        if let Ok(mut f) = std::fs::File::open(&log_path) {
            let mut buf = String::new();
            let _ = f.read_to_string(&mut buf);
            collected.extend(buf.lines().map(|l| l.to_string()));
        }
    }

    // Secondary: the panic hook log (always written, even in dev).
    let panic_log = std::env::temp_dir().join("openllm-studio-panic.log");
    if let Ok(mut f) = std::fs::File::open(&panic_log) {
        let mut buf = String::new();
        let _ = f.read_to_string(&mut buf);
        if !buf.trim().is_empty() {
            if !collected.is_empty() {
                collected.push(String::new());
            }
            collected.push("── Panic log ──".to_string());
            collected.extend(buf.lines().map(|l| l.to_string()));
        }
    }

    // Return the most recent `max` lines.
    let tail: Vec<String> = collected.into_iter().rev().take(max).collect();
    Ok(tail.into_iter().rev().collect::<Vec<_>>().join("\n"))
}

/// Scrub likely secrets (API keys, bearer tokens, passwords) out of a crash
/// log before it is persisted or uploaded. Mirrors the TS `redactSecrets`
/// helper so the payload that leaves the machine never carries credentials.
pub fn sanitize_crash_log(text: &str) -> String {
    let mut result = text.to_string();
    let patterns: &[(&str, &str)] = &[
        // OpenAI-style keys: sk- followed by 20+ base64 chars
        (r"sk-[A-Za-z0-9_-]{20,}", "sk-[REDACTED]"),
        // Bearer / Authorization headers
        (r"(?i)authorization:\s*Bearer\s+[A-Za-z0-9._~+/=-]+", "authorization: Bearer [REDACTED]"),
        // x-api-key / api_key headers or JSON fields (\x22 = double quote)
        (r"(?i)(x-api-key|api[_-]?key)[\x22']?\s*[:=]\s*[\x22']?[A-Za-z0-9._~+/=-]{8,}", "$1: [REDACTED]"),
        // Private keys (dotall so multi-line PEM bodies are fully scrubbed)
        (r"(?s)-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----.*?-----END [A-Za-z ]*PRIVATE KEY-----\n?", "[REDACTED_PRIVATE_KEY]\n"),
        // Password-style fields in JSON
        (r"(?i)(\x22(?:password|passwd|secret|token)\x22\s*:\s*\x22)[^\x22]+(\x22)", "$1[REDACTED]$2"),
    ];
    for (pattern, replacement) in patterns {
        let re = match regex::Regex::new(pattern) {
            Ok(re) => re,
            Err(_) => continue,
        };
        result = re.replace_all(&result, *replacement).to_string();
    }
    result
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportResult {
    pub report_id: String,
    pub written: bool,
    pub path: Option<String>,
    pub uploaded: bool,
    pub error: Option<String>,
}

/// Persist (and, when a sink URL is configured, upload) a sanitized crash
/// report. This is the P0-3 crash-reporting sink: without it, support is blind
/// to every crash a user hits.
///
/// The sink URL comes from the `OPENLLM_CRASH_REPORT_URL` env var (or the
/// `crash_report_url` optimization setting), so teams can point it at a
/// Sentry-compatible endpoint / GlitchTip / a simple collector without
/// rebuilding. Upload is best-effort and never blocks the caller.
#[tauri::command]
pub async fn report_crash(
    app: tauri::AppHandle,
    context: Option<String>,
) -> Result<CrashReportResult, String> {
    use tauri::Manager;

    let report_id = uuid::Uuid::new_v4().to_string();
    let body = match collect_crash_log(&app, 400) {
        Ok(log) => log,
        Err(_) => String::new(),
    };
    let sanitized = sanitize_crash_log(&body);

    // Prefer an explicit env var; fall back to the enterprise_config key/value
    // store (same table team settings use), then disabled.
    let sink_url = std::env::var("OPENLLM_CRASH_REPORT_URL").ok().filter(|s| !s.is_empty()).or_else(|| {
        let db_path = app.path().app_data_dir().ok().map(|d| d.join("openllm_studio.db"));
        db_path.as_ref().and_then(|p| {
            rusqlite::Connection::open(p).ok().and_then(|conn| {
                conn.query_row(
                    "SELECT value FROM enterprise_config WHERE key = 'crash_report_url' ORDER BY applied_at DESC LIMIT 1",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .ok()
            })
        })
    });

    let dir = app.path().app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let reports_dir = dir.join("crash-reports");
    let _ = std::fs::create_dir_all(&reports_dir);
    let file_path = reports_dir.join(format!("crash-{report_id}.json"));

    let payload = serde_json::json!({
        "report_id": report_id,
        "app_version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "timestamp": chrono::Utc::now().to_rfc3339(),
        "context": context.unwrap_or_default(),
        "log": sanitized,
    });

    let written = std::fs::write(&file_path, serde_json::to_string_pretty(&payload).unwrap_or_default()).is_ok();

    let mut uploaded = false;
    let mut error: Option<String> = None;
    if let Some(url) = sink_url {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .map_err(|e| e.to_string())?;
        match client.post(&url).json(&payload).send().await {
            Ok(resp) if resp.status().is_success() => uploaded = true,
            Ok(resp) => error = Some(format!("Sink responded {}", resp.status())),
            Err(e) => error = Some(e.to_string()),
        }
    }

    Ok(CrashReportResult {
        report_id,
        written,
        path: if written { Some(file_path.display().to_string()) } else { None },
        uploaded,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_api_keys_and_tokens() {
        let dirty = "request failed with sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF\n"
            .to_string()
            + "header: authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret-token-value\n"
            + "{\"api_key\": \"sk-12345678901234567890\", \"password\": \"hunter2\"}";
        let clean = sanitize_crash_log(&dirty);
        assert!(!clean.contains("sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF"));
        assert!(!clean.contains("secret-token-value"));
        assert!(!clean.contains("sk-12345678901234567890"));
        assert!(!clean.contains("hunter2"));
        assert!(clean.contains("[REDACTED]"));
    }

    #[test]
    fn sanitize_keeps_innocuous_logs() {
        let log = "INFO agent step 3 completed in 42ms\n";
        assert_eq!(sanitize_crash_log(log), log);
    }
}

pub fn init_logging(app_data_dir: &Path) -> Result<(LogRedirectGuards, PathBuf), String> {
    let logs_dir = app_data_dir.join("logs");
    fs::create_dir_all(&logs_dir)
        .map_err(|e| format!("Failed to create logs directory: {}", e))?;

    rotate_logs(&logs_dir)?;

    let log_path = logs_dir.join("openllm-studio.log");
    let stdout_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("Failed to open log file: {}", e))?;
    let stderr_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("Failed to open log file: {}", e))?;

    #[cfg(target_os = "windows")]
    redirect_std_handles(&stdout_file, &stderr_file)?;

    Ok((
        LogRedirectGuards {
            stdout_file,
            stderr_file,
        },
        log_path,
    ))
}

#[cfg(target_os = "windows")]
fn redirect_std_handles(stdout_file: &File, stderr_file: &File) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;

    type Handle = *mut c_void;

    const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
    const STD_ERROR_HANDLE: u32 = -12i32 as u32;

    #[link(name = "Kernel32")]
    extern "system" {
        fn SetStdHandle(n_std_handle: u32, handle: Handle) -> i32;
    }

    let stdout_handle = stdout_file.as_raw_handle() as Handle;
    let stderr_handle = stderr_file.as_raw_handle() as Handle;

    let stdout_ok = unsafe { SetStdHandle(STD_OUTPUT_HANDLE, stdout_handle) };
    if stdout_ok == 0 {
        return Err("Failed to redirect stdout to log file".to_string());
    }

    let stderr_ok = unsafe { SetStdHandle(STD_ERROR_HANDLE, stderr_handle) };
    if stderr_ok == 0 {
        return Err("Failed to redirect stderr to log file".to_string());
    }

    Ok(())
}
