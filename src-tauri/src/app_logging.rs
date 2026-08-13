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
    use std::io::Read;
    use tauri::Manager;

    let max = max_lines.unwrap_or(200);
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
