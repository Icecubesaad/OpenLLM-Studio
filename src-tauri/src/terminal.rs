use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex};
use tauri::Emitter;
use tokio::process::Command as TokioCommand;
use tokio::time::{timeout, Duration};

/// Holds one PTY session: the master, writer, child process, and a reader stop flag.
struct PtySession {
    /// Master PTY handle (for resize)
    master: Box<dyn MasterPty + Send>,
    /// Writer to send input to the PTY
    writer: Box<dyn Write + Send>,
    /// Child process handle
    child: Box<dyn portable_pty::Child + Send>,
    /// Flag to stop the reader thread
    alive: Arc<std::sync::atomic::AtomicBool>,
}

/// Shell types the user can choose from
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ShellType {
    #[cfg(target_os = "windows")]
    PowerShell,
    #[cfg(target_os = "windows")]
    Cmd,
    #[cfg(target_os = "windows")]
    GitBash,
    Bash,
    Zsh,
    Sh,
}

impl Default for ShellType {
    fn default() -> Self {
        #[cfg(target_os = "windows")]
        { ShellType::PowerShell }
        #[cfg(target_os = "macos")]
        { ShellType::Zsh }
        #[cfg(target_os = "linux")]
        { ShellType::Bash }
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        { ShellType::Sh }
    }
}

impl std::fmt::Display for ShellType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            #[cfg(target_os = "windows")]
            ShellType::PowerShell => write!(f, "PowerShell"),
            #[cfg(target_os = "windows")]
            ShellType::Cmd => write!(f, "CMD"),
            #[cfg(target_os = "windows")]
            ShellType::GitBash => write!(f, "Git Bash"),
            ShellType::Bash => write!(f, "Bash"),
            ShellType::Zsh => write!(f, "Zsh"),
            ShellType::Sh => write!(f, "sh"),
        }
    }
}

/// Resolve a ShellType to the actual executable path and args prefix
fn resolve_shell(shell_type: &ShellType) -> (String, Vec<String>) {
    match shell_type {
        #[cfg(target_os = "windows")]
        ShellType::PowerShell => {
            let exe = which_powershell();
            (exe, vec![])
        }
        #[cfg(target_os = "windows")]
        ShellType::Cmd => {
            ("cmd.exe".to_string(), vec![])
        }
        #[cfg(target_os = "windows")]
        ShellType::GitBash => {
            let exe = find_git_bash();
            (exe, vec!["--login".to_string(), "-i".to_string()])
        }
        ShellType::Bash => {
            if let Ok(path) = which::which("bash") {
                (path.to_string_lossy().to_string(), vec!["-l".to_string()])
            } else {
                ("/bin/bash".to_string(), vec!["-l".to_string()])
            }
        }
        ShellType::Zsh => {
            if let Ok(path) = which::which("zsh") {
                (path.to_string_lossy().to_string(), vec!["-l".to_string()])
            } else {
                ("/bin/zsh".to_string(), vec!["-l".to_string()])
            }
        }
        ShellType::Sh => {
            if let Ok(path) = which::which("sh") {
                (path.to_string_lossy().to_string(), vec![])
            } else {
                ("/bin/sh".to_string(), vec![])
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn which_powershell() -> String {
    // Prefer pwsh (PowerShell 7+) over Windows PowerShell
    if let Ok(path) = which::which("pwsh") {
        return path.to_string_lossy().to_string();
    }
    // Fall back to Windows PowerShell via PATH
    if let Ok(path) = which::which("powershell") {
        return path.to_string_lossy().to_string();
    }
    // Fall back to known System32 location
    let ps_path = std::path::PathBuf::from(
        std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string())
    )
    .join("System32")
    .join("WindowsPowerShell")
    .join("v1.0")
    .join("powershell.exe");
    if ps_path.exists() {
        ps_path.to_string_lossy().to_string()
    } else {
        // Last resort: cmd.exe is always available on Windows
        "cmd.exe".to_string()
    }
}

#[cfg(target_os = "windows")]
fn find_git_bash() -> String {
    // Common Git Bash locations on Windows
    let candidates = [
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
        "C:\\ProgramData\\Git\\bin\\bash.exe",
    ];
    for c in &candidates {
        if std::path::Path::new(c).exists() {
            return c.to_string();
        }
    }
    // Try `which`
    if let Ok(path) = which::which("bash") {
        let p = path.to_string_lossy().to_string();
        if p.contains("Git") {
            return p;
        }
    }
    // Fallback
    "bash.exe".to_string()
}

/// Manages multiple terminal sessions identified by string IDs.
pub struct TerminalManager {
    sessions: Mutex<HashMap<String, PtySession>>,
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalOutput {
    pub id: String,
    pub data: String,
}

/// Create a new PTY terminal session.
///
/// Spawns a shell process inside a pseudo-terminal. Output is streamed back
/// to the frontend via a `terminal-output` event.
#[tauri::command]
pub async fn terminal_create(
    id: String,
    cwd: String,
    shell_type: Option<ShellType>,
    app_handle: tauri::AppHandle,
    manager: tauri::State<'_, TerminalManager>,
) -> Result<(), String> {
    // Don't create duplicates
    {
        let sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
        if sessions.contains_key(&id) {
            return Err(format!("Terminal session '{}' already exists", id));
        }
    }

    let shell_type = shell_type.unwrap_or_default();
    let (shell_exe, shell_args) = resolve_shell(&shell_type);

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 24,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    // Build the shell command
    let mut cmd = CommandBuilder::new(&shell_exe);
    for arg in &shell_args {
        cmd.arg(arg);
    }
    let cwd_path = std::path::PathBuf::from(&cwd);
    if cwd_path.is_dir() {
        cmd.cwd(cwd_path);
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn shell '{}': {}", shell_exe, e))?;

    // Writer — for sending keystrokes to the terminal
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to get PTY writer: {}", e))?;

    // Reader — runs on a background thread, emits events to the frontend
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to get PTY reader: {}", e))?;

    let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let alive_clone = alive.clone();
    let id_clone = id.clone();

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while alive_clone.load(std::sync::atomic::Ordering::Relaxed) {
            match reader.read(&mut buf) {
                Ok(0) => break,    // EOF
                Ok(n) => {
                    // Convert to string (lossy for non-utf8 terminal output)
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    let payload = TerminalOutput {
                        id: id_clone.clone(),
                        data: text,
                    };
                    let _ = app_handle.emit("terminal-output", &payload);
                }
                Err(e) => {
                    // On Windows, a broken pipe is normal when the shell exits
                    if e.kind() != std::io::ErrorKind::BrokenPipe {
                        eprintln!("[terminal] reader error: {}", e);
                    }
                    break;
                }
            }
        }
        // Notify frontend that the terminal exited
        let _ = app_handle.emit(
            "terminal-exit",
            serde_json::json!({ "id": id_clone }),
        );
    });

    // Keep the master handle for resize support
    let master = pair.master;

    let session = PtySession {
        master,
        writer,
        child,
        alive,
    };

    manager
        .sessions
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, session);

    Ok(())
}

/// Write data (user keystrokes) to a terminal session.
#[tauri::command]
pub async fn terminal_write(
    id: String,
    data: String,
    manager: tauri::State<'_, TerminalManager>,
) -> Result<(), String> {
    let mut sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| format!("Terminal session '{}' not found", id))?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Failed to write to terminal: {}", e))?;
    session
        .writer
        .flush()
        .map_err(|e| format!("Failed to flush terminal: {}", e))?;
    Ok(())
}

/// Resize a terminal session.
#[tauri::command]
pub async fn terminal_resize(
    id: String,
    cols: u16,
    rows: u16,
    manager: tauri::State<'_, TerminalManager>,
) -> Result<(), String> {
    let sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get(&id)
        .ok_or_else(|| format!("Terminal session '{}' not found", id))?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to resize terminal: {}", e))?;
    Ok(())
}

/// Kill a terminal session.
#[tauri::command]
pub async fn terminal_kill(
    id: String,
    manager: tauri::State<'_, TerminalManager>,
) -> Result<(), String> {
    let mut sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(mut session) = sessions.remove(&id) {
        session
            .alive
            .store(false, std::sync::atomic::Ordering::Relaxed);
        let _ = session.child.kill();
    }
    Ok(())
}

/// Run a command and return the output.
/// Used by the agent to execute commands and get results.
/// Uses std::process::Command directly (no PTY needed since we just want output).
#[tauri::command]
pub async fn terminal_run_command(
    command: String,
    cwd: String,
) -> Result<String, String> {
    let cwd_path = std::path::PathBuf::from(&cwd);

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let shell_exe = which_powershell();
        let is_powershell = shell_exe.to_lowercase().contains("pwsh")
            || shell_exe.to_lowercase().contains("powershell");
        let mut c = TokioCommand::new(&shell_exe);
        if is_powershell {
            c.arg("-NoProfile")
                .arg("-NonInteractive")
                .arg("-Command")
                .arg(&command);
        } else {
            c.arg("/C").arg(&command);
        }
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let shell = if which::which("bash").is_ok() {
            "bash"
        } else {
            "sh"
        };
        let mut c = TokioCommand::new(shell);
        c.arg("-c").arg(&command);
        c
    };

    if cwd_path.is_dir() {
        cmd.current_dir(&cwd_path);
    }

    // Set CREATE_NO_WINDOW on Windows to prevent console flash
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| "Command timed out after 30 seconds".to_string())?
        .map_err(|e| format!("Failed to execute command: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    let mut result = String::new();
    if !stdout.is_empty() {
        result.push_str(&stdout);
    }
    if !stderr.is_empty() {
        if !result.is_empty() {
            result.push_str("\n");
        }
        result.push_str("[stderr] ");
        result.push_str(&stderr);
    }

    // Truncate oversized command output so the agent UI stays responsive.
    if result.len() > 50_000 {
        result.truncate(50_000);
        result.push_str("\n... [output truncated at 50KB]");
    }

    Ok(format!(
        "Exit code: {}\n{}",
        output.status.code().unwrap_or(-1),
        result.trim()
    ))
}
