use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::process::{Child, Command as StdCommand, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Emitter;

use tokio::process::Command as TokioCommand;

/// Holds one PTY session: the master, writer, child process, and a reader stop flag.
struct PtySession {
    /// Canonical workspace identity that owns this session.
    workspace_root: String,
    /// Master PTY handle (for resize)
    master: Box<dyn MasterPty + Send>,
    /// Writer to send input to the PTY
    writer: Box<dyn Write + Send>,
    /// Child process handle
    child: Box<dyn portable_pty::Child + Send>,
    /// Flag to stop the reader thread
    alive: Arc<std::sync::atomic::AtomicBool>,
}

impl PtySession {
    fn kill(self) {
        self.alive
            .store(false, std::sync::atomic::Ordering::Relaxed);
        let mut child = self.child;
        let _ = child.kill();
    }
}

/// Return value for `terminal_run_command` with progressive timeout.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandOutput {
    pub run_id: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub timed_out: bool,
    pub elapsed_secs: u64,
    pub truncated: bool,
}

/// Real-time stdout/stderr chunk emitted while a command runs.
#[derive(Debug, Clone, Serialize)]
struct CommandOutputEvent {
    pub run_id: String,
    pub stdout_chunk: Option<String>,
    pub stderr_chunk: Option<String>,
}

/// Status heartbeat emitted at each poll interval while a command runs.
#[derive(Debug, Clone, Serialize)]
struct CommandStatusEvent {
    pub run_id: String,
    pub elapsed_secs: u64,
    pub still_running: bool,
}

/// Final event emitted when a command finishes or times out.
#[derive(Debug, Clone, Serialize)]
struct CommandExitEvent {
    pub run_id: String,
    pub exit_code: i32,
    pub timed_out: bool,
    pub elapsed_secs: u64,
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
        {
            ShellType::PowerShell
        }
        #[cfg(target_os = "macos")]
        {
            ShellType::Zsh
        }
        #[cfg(target_os = "linux")]
        {
            ShellType::Bash
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        {
            ShellType::Sh
        }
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

/// Classification for commands passed to `terminal_run_command`.
///
/// LongRunning, Server, and Watcher commands are rejected from the synchronous
/// runner because they may never terminate. The caller should start them as a
/// background process via `terminal_start_process` instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandClass {
    Oneshot,
    LongRunning,
    Server,
    Watcher,
    Install,
    Test,
    Dangerous,
    Unknown,
}

/// Classify a shell command string.
///
/// The classification is intentionally conservative: if a command looks like it
/// could run forever (dev server, watcher, interactive test runner, etc.) it is
/// placed in LongRunning/Server/Watcher so that `terminal_run_command` refuses
/// to run it.
pub fn classify_command(command: &str) -> CommandClass {
    let lower = command.to_lowercase();
    let tokens: Vec<&str> = lower.split_whitespace().collect();
    if tokens.is_empty() {
        return CommandClass::Unknown;
    }

    if is_dangerous(&lower, &tokens) {
        return CommandClass::Dangerous;
    }

    if is_install(&tokens) {
        return CommandClass::Install;
    }

    if is_long_running(&tokens) {
        return CommandClass::LongRunning;
    }

    if is_server(&tokens) {
        return CommandClass::Server;
    }

    if is_watcher(&tokens) {
        return CommandClass::Watcher;
    }

    if is_test(&tokens) {
        return CommandClass::Test;
    }

    if is_oneshot(&tokens) {
        return CommandClass::Oneshot;
    }

    CommandClass::Unknown
}

/// Reject commands that must never execute — the Rust-side sandbox boundary.
///
/// Both `terminal_run_command` (sync) and `terminal_start_process` (background)
/// call this before spawning anything, so a DevTools user who bypasses the
/// frontend policy cannot make the agent `rm -rf ~/`, format a disk, shut down
/// the host, or fork-bomb the machine.
pub fn reject_dangerous(command: &str) -> Result<(), String> {
    if classify_command(command) == CommandClass::Dangerous {
        Err(format!(
            "Command classified as Dangerous and blocked by the sandbox policy: {}",
            command
        ))
    } else {
        Ok(())
    }
}

fn is_dangerous(lower: &str, tokens: &[&str]) -> bool {
    // `rm -rf` targeting root, home, or the workspace itself — recursive
    // deletion of the whole filesystem / user data / current project. Matches
    // the TS-side DANGEROUS_PATTERNS (sandbox.ts) so the Rust boundary blocks
    // what the frontend policy would. `rm -rf node_modules` etc. stays allowed.
    if rm_targets_dangerous(tokens) {
        return true;
    }

    // `del /s /q C:\...` — Windows recursive force delete of a drive root.
    if lower.contains("del")
        && lower.contains("/s")
        && lower.contains("/q")
        && lower.contains(":\\")
    {
        return true;
    }

    // dd writing directly to a block device
    if tokens.contains(&"dd") && lower.contains("of=/dev/") {
        return true;
    }

    // Filesystem formatters
    if tokens
        .iter()
        .any(|t| t.starts_with("mkfs") || t == &"format" || t == &"format.com")
    {
        return true;
    }

    // Machine lifecycle commands — shutting down / rebooting the host the
    // agent is running on is never a legitimate agent action.
    if tokens
        .iter()
        .any(|t| t == &"shutdown" || t == &"reboot" || t == &"poweroff" || t == &"halt")
    {
        return true;
    }

    // Classic bash fork bomb
    if lower.contains(":(){ :|: & };:") {
        return true;
    }

    false
}

fn rm_targets_dangerous(tokens: &[&str]) -> bool {
    let Some(rm_index) = tokens
        .iter()
        .position(|token| token == &"rm" || token.strip_suffix("/rm") == Some(""))
    else {
        return false;
    };

    let mut recursive = false;
    let mut force = false;
    let mut saw_target = false;
    for token in &tokens[rm_index + 1..] {
        if !saw_target && *token == "--" {
            saw_target = true;
            continue;
        }
        if !saw_target && token.starts_with('-') {
            let flag = token.trim_start_matches('-');
            recursive |= flag.contains('r') || flag.contains('R') || flag == "recursive";
            force |= flag.contains('f') || flag.contains('F') || flag == "force";
            continue;
        }
        saw_target = true;
        if !recursive || !force {
            continue;
        }
        let target = token.trim_matches(['\'', '"']);
        if matches!(
            target,
            "/" | "/*" | "~" | "~/" | "$home" | "${home}" | "." | "./" | ".\\"
        ) {
            return true;
        }
    }
    false
}

fn is_install(tokens: &[&str]) -> bool {
    let installers = [
        "npm install",
        "npm ci",
        "npm i",
        "yarn install",
        "yarn add",
        "pnpm install",
        "pnpm add",
        "cargo install",
        "pip install",
        "pip3 install",
        "go install",
        "gem install",
        "bundle install",
    ];
    if tokens.len() >= 2 {
        let pair = format!("{} {}", tokens[0], tokens[1]);
        if installers.contains(&pair.as_str()) {
            return true;
        }
    }
    if tokens.len() >= 2 && tokens[0] == "npm" && tokens[1] == "i" {
        return true;
    }
    false
}

fn is_test(tokens: &[&str]) -> bool {
    if tokens.len() >= 2 {
        let pair = format!("{} {}", tokens[0], tokens[1]);
        let tests = [
            "cargo test",
            "npm test",
            "yarn test",
            "pnpm test",
            "go test",
            "node --test",
        ];
        if tests.contains(&pair.as_str()) {
            return true;
        }
    }
    let test_runners = ["pytest", "jest", "mocha", "ava", "tap", "vitest", "karma"];
    if tokens.iter().any(|t| test_runners.contains(t)) {
        return true;
    }
    false
}

fn is_long_running(tokens: &[&str]) -> bool {
    // cargo watch is explicitly a long-running watcher
    if tokens.contains(&"cargo") && tokens.contains(&"watch") {
        return true;
    }
    false
}

fn is_server(tokens: &[&str]) -> bool {
    // Package manager "start" scripts (e.g. npm start) are usually servers.
    for window in tokens.windows(2) {
        if ["npm", "yarn", "pnpm"].contains(&window[0]) && window[1] == "start" {
            return true;
        }
    }

    // npm/yarn/pnpm run dev|serve
    for window in tokens.windows(3) {
        if window[0] == "npm" && window[1] == "run" && (window[2] == "dev" || window[2] == "serve")
        {
            return true;
        }
    }

    // Framework dev servers
    for window in tokens.windows(2) {
        if ["next", "nuxt", "astro", "remix", "gatsby"].contains(&window[0]) && window[1] == "dev" {
            return true;
        }
        if window[0] == "expo" && window[1] == "start" {
            return true;
        }
    }

    // Common standalone dev-server binaries
    if tokens
        .iter()
        .any(|t| ["vite", "serve", "server", "wrangler"].contains(t))
    {
        return true;
    }

    false
}

fn is_watcher(tokens: &[&str]) -> bool {
    // npm run watch
    for window in tokens.windows(3) {
        if window[0] == "npm" && window[1] == "run" && window[2] == "watch" {
            return true;
        }
    }

    // Build/test tools in watch mode
    let watchable_tools = [
        "tsc", "webpack", "rollup", "parcel", "jest", "pytest", "vitest", "mocha",
    ];
    let has_watchable_tool = tokens.iter().any(|t| watchable_tools.contains(t));
    let has_watch_flag = tokens.iter().any(|t| t == &"--watch");
    if has_watchable_tool && has_watch_flag {
        return true;
    }

    false
}

fn is_oneshot(tokens: &[&str]) -> bool {
    let oneshots = [
        "echo", "ls", "cat", "pwd", "cd", "mkdir", "cp", "mv", "rm", "touch", "grep", "find",
        "git", "curl", "wget", "python", "python3", "node", "ruby", "perl", "cargo", "go", "rustc",
        "bash", "sh", "zsh", "sleep", "date", "whoami", "which", "dirname", "basename",
    ];
    oneshots.contains(&tokens[0])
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
        ShellType::Cmd => ("cmd.exe".to_string(), vec![]),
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
        std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string()),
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

    fn take_workspace_sessions(&self, workspace_root: &str) -> Result<Vec<PtySession>, String> {
        let mut sessions = self.sessions.lock().map_err(|e| e.to_string())?;
        let ids: Vec<String> = sessions
            .iter()
            .filter(|(_, session)| workspace_owns_resource(&session.workspace_root, workspace_root))
            .map(|(id, _)| id.clone())
            .collect();
        Ok(ids
            .into_iter()
            .filter_map(|id| sessions.remove(&id))
            .collect())
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WorkspaceResourceRevocation {
    pub terminal_sessions: usize,
    pub background_processes: usize,
    pub capabilities: usize,
}

fn workspace_owns_resource(resource_root: &str, workspace_root: &str) -> bool {
    let resource = std::path::Path::new(resource_root);
    let workspace = std::path::Path::new(workspace_root);
    resource == workspace || resource.starts_with(workspace)
}

/// Kill and revoke all terminal resources owned by a workspace identity.
///
/// Workspace transitions call this before replacing the active workspace pin.
/// The identity must be the canonical string stored on terminal/process
/// records; this function deliberately does not consult the active pin because
/// it is used to clean up the workspace that is being left.
pub fn revoke_workspace_resources(
    workspace_root: &str,
    terminal_manager: &TerminalManager,
    process_manager: &ProcessManager,
) -> Result<WorkspaceResourceRevocation, String> {
    if workspace_root.trim().is_empty() {
        return Err("Workspace identity must be non-empty".to_string());
    }

    let sessions = terminal_manager.take_workspace_sessions(workspace_root)?;
    let processes = process_manager.take_workspace_processes(workspace_root)?;
    let capabilities = process_manager.revoke_workspace_capabilities(workspace_root)?;

    let terminal_sessions = sessions.len();
    for session in sessions {
        session.kill();
    }
    for process in &processes {
        process.kill_tree();
    }

    Ok(WorkspaceResourceRevocation {
        terminal_sessions,
        background_processes: processes.len(),
        capabilities,
    })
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
    workspace_root: String,
    shell_type: Option<ShellType>,
    app_handle: tauri::AppHandle,
    manager: tauri::State<'_, TerminalManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let workspace_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    let canonical_cwd = validate_terminal_cwd(&cwd, &workspace_state)?;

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

    // Build the shell command inside the active OS-level workspace sandbox.
    let wrapped = wrap_terminal_child_command(&shell_exe, &shell_args, &canonical_cwd)?;
    let mut cmd = CommandBuilder::new(&wrapped.program);
    for arg in &wrapped.args {
        cmd.arg(arg);
    }
    cmd.cwd(&canonical_cwd);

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
                Ok(0) => break, // EOF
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
        let _ = app_handle.emit("terminal-exit", serde_json::json!({ "id": id_clone }));
    });

    // Keep the master handle for resize support
    let master = pair.master;

    let session = PtySession {
        workspace_root: workspace_identity,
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
    workspace_root: String,
    manager: tauri::State<'_, TerminalManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let workspace_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    let mut sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| format!("Terminal session '{}' not found", id))?;
    if session.workspace_root != workspace_identity {
        return Err(format!(
            "Terminal session '{}' belongs to a different workspace",
            id
        ));
    }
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
    workspace_root: String,
    manager: tauri::State<'_, TerminalManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let workspace_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    let sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get(&id)
        .ok_or_else(|| format!("Terminal session '{}' not found", id))?;
    if session.workspace_root != workspace_identity {
        return Err(format!(
            "Terminal session '{}' belongs to a different workspace",
            id
        ));
    }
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
    workspace_root: String,
    manager: tauri::State<'_, TerminalManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let workspace_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    let mut sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(session) = sessions.get(&id) {
        if session.workspace_root != workspace_identity {
            return Err(format!(
                "Terminal session '{}' belongs to a different workspace",
                id
            ));
        }
    }
    if let Some(session) = sessions.remove(&id) {
        session.kill();
    }
    Ok(())
}

// Platform-specific helpers for terminating an entire spawned process tree.
#[cfg(unix)]
mod unix_process_tree {
    use std::io;
    use tokio::process::Command;

    const SIGKILL: i32 = 9;

    extern "C" {
        fn setpgid(pid: i32, pgid: i32) -> i32;
        fn killpg(pgid: i32, sig: i32) -> i32;
    }

    /// Put the child into a new process group so the whole tree shares one PGID.
    pub fn setup(cmd: &mut Command) {
        unsafe {
            cmd.pre_exec(|| {
                if setpgid(0, 0) == -1 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(())
                }
            });
        }
    }

    /// `setup` for `std::process::Command` used by background-process spawning.
    pub fn setup_std(cmd: &mut std::process::Command) {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                if setpgid(0, 0) == -1 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(())
                }
            });
        }
    }

    /// Return the child's pid, which is also its process-group id after `setup(_std)`.
    pub fn pgid_from_child(child: &std::process::Child) -> Option<i32> {
        Some(child.id() as i32)
    }

    /// Send SIGKILL to every process in the group identified by `pgid`.
    pub fn kill_group(pgid: i32) {
        if pgid > 0 {
            unsafe {
                let _ = killpg(pgid, SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
mod windows_process_tree {
    use std::ffi::c_void;
    use tokio::process::Child;

    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x00002000;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;

    #[repr(C)]
    struct LargeInteger {
        quad_part: i64,
    }

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: LargeInteger,
        per_job_user_time_limit: LargeInteger,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    extern "system" {
        fn CreateJobObjectW(lpJobAttributes: *mut c_void, lpName: *const u16) -> *mut c_void;
        fn AssignProcessToJobObject(hJob: *mut c_void, hProcess: *mut c_void) -> i32;
        fn TerminateJobObject(hJob: *mut c_void, uExitCode: u32) -> i32;
        fn CloseHandle(hObject: *mut c_void) -> i32;
        fn SetInformationJobObject(
            hJob: *mut c_void,
            JobObjectInformationClass: i32,
            lpJobObjectInformation: *mut c_void,
            cbJobObjectInformationLength: u32,
        ) -> i32;
    }

    /// Handle to a Windows job object. Closing the handle kills the processes.
    pub struct JobHandle(*mut c_void);

    impl JobHandle {
        pub(crate) fn is_valid(&self) -> bool {
            !self.0.is_null()
        }
    }

    impl Drop for JobHandle {
        fn drop(&mut self) {
            if self.is_valid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    // SAFETY: Windows kernel handles are process-wide identifiers backed by
    // kernel objects that are reference-counted and safe to use across threads.
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    /// Create a job object configured with KILL_ON_JOB_CLOSE.
    pub fn create_job() -> Option<JobHandle> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            );
            if ok == 0 {
                let _ = CloseHandle(job);
                return None;
            }
            Some(JobHandle(job))
        }
    }

    /// Assign a spawned child to the job object.
    pub fn assign_child(child: &Child, job: &JobHandle) -> bool {
        if !job.is_valid() {
            return false;
        }
        let handle = match child.raw_handle() {
            Some(h) => h,
            None => return false,
        };
        unsafe { AssignProcessToJobObject(job.0, handle) != 0 }
    }

    /// Assign a `std::process::Child` to the job object.
    pub fn assign_child_std(child: &std::process::Child, job: &JobHandle) -> bool {
        if !job.is_valid() {
            return false;
        }
        use std::os::windows::io::AsRawHandle;
        let handle = child.as_raw_handle();
        unsafe { AssignProcessToJobObject(job.0, handle) != 0 }
    }

    pub fn terminate(job: Option<&JobHandle>) {
        if let Some(job) = job {
            if job.is_valid() {
                unsafe {
                    let _ = TerminateJobObject(job.0, 1);
                }
            }
        }
    }
}

/// Run a command and return the output.
/// Used by the agent to execute commands and get results.
/// Uses std::process::Command directly (no PTY needed since we just want output).
///
/// Commands classified as LongRunning, Server, or Watcher are rejected because
/// they may never terminate.
///
/// Uses progressive timeout polling: checks if the child has exited at
/// increasing intervals (5s, 10s, 20s, 30s, 60s, 90s…).  While the command
/// runs, stdout/stderr chunks and status heartbeats are emitted as Tauri
/// events (`command-output`, `command-status`) so the UI can show live
/// progress.  The final accumulated output is still returned in
/// `CommandOutput` when the process exits or `max_time_secs` is reached.
#[tauri::command]
pub async fn terminal_run_command(
    command: String,
    cwd: String,
    max_time_secs: Option<u64>,
    app_handle: tauri::AppHandle,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<CommandOutput, String> {
    // SEC: `cwd` arrives straight from the frontend. Without this guard a raw
    // IPC call (or a bug in the TS-side shell-cwd tracking) could run an
    // arbitrary command from anywhere on the user's disk. `terminal_start_process`
    // already validated its cwd; this command did not.
    let canonical_cwd = validate_terminal_cwd(&cwd, &workspace_state)?;
    terminal_run_command_inner(
        command,
        canonical_cwd.to_string_lossy().into_owned(),
        max_time_secs,
        Some(app_handle),
    )
    .await
}

/// Resolve and validate a caller-supplied terminal working directory before
/// spawning any shell or command process.
fn validate_terminal_cwd(
    cwd: &str,
    workspace_state: &crate::policy::WorkspaceState,
) -> Result<std::path::PathBuf, String> {
    let canonical_cwd = workspace_state.require_workspace(cwd)?;
    if !canonical_cwd.is_dir() {
        return Err("Terminal cwd is not an existing directory".to_string());
    }
    // Keep the process boundary aligned with the active sandbox profile too.
    validate_terminal_sandbox_path(&canonical_cwd, false)?;
    Ok(canonical_cwd)
}

fn validate_terminal_sandbox_path(path: &std::path::Path, write: bool) -> Result<(), String> {
    #[cfg(test)]
    {
        let _ = (path, write);
        Ok(())
    }

    #[cfg(not(test))]
    {
        crate::sandbox::validate_path(path, write)
    }
}

fn wrap_terminal_child_command(
    program: &str,
    args: &[String],
    cwd: &std::path::Path,
) -> Result<crate::sandbox::ChildSandboxCommand, String> {
    #[cfg(test)]
    {
        let _ = cwd;
        Ok(crate::sandbox::ChildSandboxCommand {
            program: program.to_string(),
            args: args.to_vec(),
        })
    }

    #[cfg(not(test))]
    {
        crate::sandbox::wrap_child_command(program, args, cwd)
    }
}

async fn terminal_run_command_inner(
    command: String,
    cwd: String,
    max_time_secs: Option<u64>,
    app_handle: Option<tauri::AppHandle>,
) -> Result<CommandOutput, String> {
    let run_id = uuid::Uuid::new_v4().to_string();
    reject_dangerous(&command)?;
    let class = classify_command(&command);
    match class {
        CommandClass::LongRunning | CommandClass::Server | CommandClass::Watcher => {
            return Err(format!(
                "Command classified as {:?} and may run forever. Use terminal_start_process instead.",
                class
            ));
        }
        _ => {}
    }

    let cwd_path = std::path::PathBuf::from(&cwd);

    #[cfg(target_os = "windows")]
    let (program, command_args): (String, Vec<String>) = {
        let shell_exe = which_powershell();
        let is_powershell = shell_exe.to_lowercase().contains("pwsh")
            || shell_exe.to_lowercase().contains("powershell");
        // If the command contains bash-style chaining (&&, ||, $(), ;;),
        // use cmd.exe instead of PowerShell. cmd.exe supports && natively
        // while PowerShell treats it as a syntax error. This prevents the
        // agent's compound commands from failing silently.
        let has_bash_constructs = command.contains("&&")
            || command.contains("||")
            || command.contains("$(")
            || command.contains(";;");
        if is_powershell && has_bash_constructs {
            // Route to cmd.exe which supports && and || natively.
            (
                "cmd.exe".to_string(),
                vec!["/C".to_string(), command.clone()],
            )
        } else if is_powershell {
            (
                shell_exe,
                vec![
                    "-NoProfile".to_string(),
                    "-NonInteractive".to_string(),
                    "-Command".to_string(),
                    command.clone(),
                ],
            )
        } else {
            (shell_exe, vec!["/C".to_string(), command.clone()])
        }
    };

    #[cfg(not(target_os = "windows"))]
    let (program, command_args): (String, Vec<String>) = {
        let shell = if which::which("bash").is_ok() {
            "bash".to_string()
        } else {
            "sh".to_string()
        };
        (shell, vec!["-c".to_string(), command.clone()])
    };

    let wrapped = wrap_terminal_child_command(&program, &command_args, &cwd_path)?;
    let mut cmd = TokioCommand::new(&wrapped.program);
    cmd.args(&wrapped.args);
    if !cwd_path.is_dir() {
        return Err("Command cwd is not an existing directory".to_string());
    }
    cmd.current_dir(&cwd_path);

    // Set CREATE_NO_WINDOW on Windows to prevent console flash
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    // Place the child in its own process group/job so we can terminate the
    // whole tree instead of only the immediate shell.
    #[cfg(unix)]
    unix_process_tree::setup(&mut cmd);

    #[cfg(windows)]
    let job = windows_process_tree::create_job();

    // Use a longer default timeout for Test/Install-classified commands since
    // they often need more time (vitest cold-start, npm install, cargo build).
    let default_timeout: u64 = match class {
        CommandClass::Test => 120,
        CommandClass::Install => 300,
        _ => 30,
    };
    let max_time = max_time_secs
        .unwrap_or(default_timeout)
        .min(MAX_COMMAND_TIMEOUT_SECS);

    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn command: {}", e))?;

    let pid = child.id();

    #[cfg(unix)]
    let pgid = pid.map(|id| id as i32).unwrap_or(0);

    #[cfg(windows)]
    if let Some(ref job) = job {
        let _ = windows_process_tree::assign_child(&child, job);
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "No stdout pipe".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "No stderr pipe".to_string())?;

    let stdout_buf: Arc<Mutex<CappedBuffer>> =
        Arc::new(Mutex::new(CappedBuffer::with_capacity(COMMAND_OUTPUT_CAP)));
    let stderr_buf: Arc<Mutex<CappedBuffer>> =
        Arc::new(Mutex::new(CappedBuffer::with_capacity(COMMAND_OUTPUT_CAP)));

    // Spawn streaming reader tasks that accumulate output and emit chunks.
    let stdout_task = {
        let buf = stdout_buf.clone();
        let handle = app_handle.clone();
        let rid = run_id.clone();
        tokio::spawn(async move {
            let mut reader = stdout;
            let mut chunk = [0u8; 4096];
            loop {
                match tokio::io::AsyncReadExt::read(&mut reader, &mut chunk).await {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut guard) = buf.lock() {
                            guard.extend(&chunk[..n]);
                        }
                        if let Some(ref h) = handle {
                            let text = String::from_utf8_lossy(&chunk[..n]).to_string();
                            let _ = h.emit(
                                "command-output",
                                &CommandOutputEvent {
                                    run_id: rid.clone(),
                                    stdout_chunk: Some(text),
                                    stderr_chunk: None,
                                },
                            );
                        }
                    }
                    Err(_) => break,
                }
            }
        })
    };

    let stderr_task = {
        let buf = stderr_buf.clone();
        let handle = app_handle.clone();
        let rid = run_id.clone();
        tokio::spawn(async move {
            let mut reader = stderr;
            let mut chunk = [0u8; 4096];
            loop {
                match tokio::io::AsyncReadExt::read(&mut reader, &mut chunk).await {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut guard) = buf.lock() {
                            guard.extend(&chunk[..n]);
                        }
                        if let Some(ref h) = handle {
                            let text = String::from_utf8_lossy(&chunk[..n]).to_string();
                            let _ = h.emit(
                                "command-output",
                                &CommandOutputEvent {
                                    run_id: rid.clone(),
                                    stdout_chunk: None,
                                    stderr_chunk: Some(text),
                                },
                            );
                        }
                    }
                    Err(_) => break,
                }
            }
        })
    };

    // ── Progressive polling loop ──────────────────────────────────────────
    // Check at increasing intervals so install/test commands that produce
    // progress output get checked faster early on.  The stdout/stderr reader
    // tasks run in the background, emitting chunks as they arrive; we emit a
    // status heartbeat at each poll so the UI can show elapsed time.
    let intervals = [5u64, 10, 20, 30, 60, 90, 120, 180, 240, 300];
    let mut elapsed: u64 = 0;
    let mut timed_out = false;

    let emit_status = |elapsed: u64, still_running: bool| {
        if let Some(h) = app_handle.clone() {
            let _ = h.emit(
                "command-status",
                &CommandStatusEvent {
                    run_id: run_id.clone(),
                    elapsed_secs: elapsed,
                    still_running,
                },
            );
        }
    };

    let exit_code = 'poll: loop {
        for &interval in &intervals {
            let sleep_duration = if elapsed + interval > max_time {
                max_time.saturating_sub(elapsed)
            } else {
                interval
            };
            if sleep_duration > 0 {
                tokio::time::sleep(Duration::from_secs(sleep_duration)).await;
                elapsed += sleep_duration;
            }

            // Notify UI that the command is still alive.
            emit_status(elapsed, true);

            // Check if the child exited
            match child.try_wait() {
                Ok(Some(status)) => {
                    break 'poll status.code().unwrap_or(-1);
                }
                Ok(None) => {
                    // Still running — continue polling
                    if elapsed >= max_time {
                        timed_out = true;
                        break 'poll -1;
                    }
                }
                Err(e) => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Err(format!("Command failed after {}s: {}", elapsed, e));
                }
            }
        }
    };

    if timed_out {
        // Kill the entire process tree
        #[cfg(unix)]
        unix_process_tree::kill_group(pgid);
        #[cfg(windows)]
        windows_process_tree::terminate(job.as_ref());
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    // Let the reader tasks finish draining remaining pipe data now that the
    // child has exited or been killed.
    let _ = tokio::time::timeout(Duration::from_secs(3), stdout_task).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), stderr_task).await;

    let (stdout_truncated, out_stdout) = {
        let mut stdout = stdout_buf.lock().map_err(|e| e.to_string())?;
        let truncated = stdout.was_truncated();
        (truncated, stdout.drain())
    };
    let (stderr_truncated, out_stderr) = {
        let mut stderr = stderr_buf.lock().map_err(|e| e.to_string())?;
        let truncated = stderr.was_truncated();
        (truncated, stderr.drain())
    };

    let truncated = stdout_truncated || stderr_truncated;
    let mut out_stdout = out_stdout;
    let mut out_stderr = out_stderr;
    if stdout_truncated {
        out_stdout.push_str("\n... [output truncated at 64KB]");
    }
    if stderr_truncated {
        out_stderr.push_str("\n... [stderr truncated at 64KB]");
    }

    // Notify listeners that the command finished.
    if let Some(h) = app_handle.clone() {
        let _ = h.emit(
            "command-exit",
            &CommandExitEvent {
                run_id: run_id.clone(),
                exit_code,
                timed_out,
                elapsed_secs: elapsed,
            },
        );
    }

    Ok(CommandOutput {
        run_id,
        stdout: out_stdout,
        stderr: out_stderr,
        exit_code,
        timed_out,
        elapsed_secs: elapsed,
        truncated,
    })
}

// ── Background process management ─────────────────────────────────────────

/// Maximum bytes retained per background process stream (stdout/stderr).
pub(crate) const BACKGROUND_OUTPUT_CAP: usize = 64 * 1024;
/// Maximum bytes retained by the synchronous command runner per stream.
pub(crate) const COMMAND_OUTPUT_CAP: usize = 64 * 1024;
/// Hard ceiling for caller-supplied synchronous command timeouts.
pub(crate) const MAX_COMMAND_TIMEOUT_SECS: u64 = 300;

/// Byte ring buffer that drops oldest data when the cap is exceeded.
#[derive(Debug)]
struct CappedBuffer {
    buf: VecDeque<u8>,
    cap: usize,
    truncated: bool,
}

impl CappedBuffer {
    fn with_capacity(cap: usize) -> Self {
        Self {
            buf: VecDeque::with_capacity(cap.min(1024)),
            cap,
            truncated: false,
        }
    }

    fn extend(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.buf.push_back(b);
        }
        while self.buf.len() > self.cap {
            self.buf.pop_front();
            self.truncated = true;
        }
    }

    fn drain(&mut self) -> String {
        let bytes: Vec<u8> = self.buf.drain(..).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    fn len(&self) -> usize {
        self.buf.len()
    }

    fn was_truncated(&self) -> bool {
        self.truncated
    }
}

struct BackgroundProcess {
    capability: String,
    workspace_root: String,
    child: Arc<Mutex<Option<Child>>>,
    stdout_buf: Arc<Mutex<CappedBuffer>>,
    stderr_buf: Arc<Mutex<CappedBuffer>>,
    /// Unix: the child's process-group id, used to kill the whole tree.
    #[cfg(unix)]
    pgid: Option<i32>,
    /// Windows: job object that groups the child and its descendants.
    #[cfg(windows)]
    job: Option<windows_process_tree::JobHandle>,
}

impl BackgroundProcess {
    /// Kill the entire process tree using the tracked group/job, then poll the
    /// immediate child for up to five seconds before giving up. The child is
    /// taken from its Arc so subsequent readers see it as completed.
    fn kill_tree(&self) {
        #[cfg(unix)]
        if let Some(pgid) = self.pgid {
            unix_process_tree::kill_group(pgid);
        }
        #[cfg(windows)]
        windows_process_tree::terminate(self.job.as_ref());

        if let Ok(mut child_guard) = self.child.lock() {
            if child_guard.is_some() {
                let start = std::time::Instant::now();
                let timeout = Duration::from_secs(5);
                loop {
                    let finished = matches!(child_guard.as_mut().unwrap().try_wait(), Ok(Some(_)));
                    if finished {
                        break;
                    }
                    if start.elapsed() >= timeout {
                        break;
                    }
                    // Release the lock while sleeping to avoid blocking readers.
                    drop(child_guard);
                    std::thread::sleep(Duration::from_millis(100));
                    child_guard = match self.child.lock() {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                    if child_guard.is_none() {
                        return;
                    }
                }
                let _ = child_guard.take();
            }
        }
    }
}

pub struct ProcessManager {
    processes: Mutex<HashMap<String, BackgroundProcess>>,
    reserved_ids: Mutex<HashSet<String>>,
    capabilities: Mutex<HashMap<String, ProcessCapability>>,
}

const PROCESS_CAPABILITY_TTL: Duration = Duration::from_secs(60 * 60);

struct ProcessCapability {
    workspace_root: String,
    issued_at: Instant,
}

struct IssuedCapabilityReservation<'a> {
    manager: &'a ProcessManager,
    capability: Option<String>,
}

impl IssuedCapabilityReservation<'_> {
    fn commit(mut self) {
        self.capability = None;
    }
}

impl Drop for IssuedCapabilityReservation<'_> {
    fn drop(&mut self) {
        if let Some(capability) = self.capability.take() {
            self.manager.revoke_capability(&capability);
        }
    }
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
            reserved_ids: Mutex::new(HashSet::new()),
            capabilities: Mutex::new(HashMap::new()),
        }
    }

    fn issue_capability(&self, workspace_root: &str) -> Result<String, String> {
        let capability = uuid::Uuid::new_v4().to_string();
        self.capabilities.lock().map_err(|e| e.to_string())?.insert(
            capability.clone(),
            ProcessCapability {
                workspace_root: workspace_root.to_string(),
                issued_at: Instant::now(),
            },
        );
        Ok(capability)
    }

    fn validate_capability(&self, capability: &str, workspace_root: &str) -> Result<(), String> {
        if capability.trim().is_empty() || capability.len() > 128 {
            return Err("Invalid process capability".to_string());
        }
        let mut capabilities = self.capabilities.lock().map_err(|e| e.to_string())?;
        let Some(record) = capabilities.get(capability) else {
            return Err("Unknown or expired process capability".to_string());
        };
        if record.issued_at.elapsed() >= PROCESS_CAPABILITY_TTL {
            capabilities.remove(capability);
            return Err("Unknown or expired process capability".to_string());
        }
        if record.workspace_root == workspace_root {
            Ok(())
        } else {
            Err("Process capability belongs to a different workspace".to_string())
        }
    }

    fn authorize_operation(
        &self,
        workspace_identity: Option<&str>,
        capability: Option<&str>,
    ) -> Result<(), String> {
        match (workspace_identity, capability) {
            (Some(workspace), Some(capability)) => self.validate_capability(capability, workspace),
            (None, None) => Ok(()),
            _ => Err("Process workspace and capability must be provided together".to_string()),
        }
    }

    fn revoke_capability(&self, capability: &str) {
        if let Ok(mut capabilities) = self.capabilities.lock() {
            capabilities.remove(capability);
        }
    }

    fn revoke_capability_if_unused(&self, capability: &str) {
        let in_use = self
            .processes
            .lock()
            .map(|processes| {
                processes
                    .values()
                    .any(|process| process.capability == capability)
            })
            .unwrap_or(true);
        if !in_use {
            self.revoke_capability(capability);
        }
    }

    fn reserve_id(&self, id: &str) -> Result<ProcessReservation<'_>, String> {
        if id.trim().is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
            return Err("Process id must be non-empty, <= 128 characters, and contain no control characters".to_string());
        }
        let processes = self.processes.lock().map_err(|e| e.to_string())?;
        if processes.contains_key(id) {
            return Err(format!("Process '{}' already exists", id));
        }
        drop(processes);

        let mut reserved = self.reserved_ids.lock().map_err(|e| e.to_string())?;
        if !reserved.insert(id.to_string()) {
            return Err(format!("Process '{}' is already being started", id));
        }
        Ok(ProcessReservation {
            manager: self,
            id: id.to_string(),
            committed: false,
        })
    }

    fn release_id(&self, id: &str) {
        if let Ok(mut reserved) = self.reserved_ids.lock() {
            reserved.remove(id);
        }
    }

    fn take_workspace_processes(
        &self,
        workspace_root: &str,
    ) -> Result<Vec<BackgroundProcess>, String> {
        let mut processes = self.processes.lock().map_err(|e| e.to_string())?;
        let ids: Vec<String> = processes
            .iter()
            .filter(|(_, process)| workspace_owns_resource(&process.workspace_root, workspace_root))
            .map(|(id, _)| id.clone())
            .collect();
        let mut removed = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(process) = processes.remove(&id) {
                removed.push(process);
            }
            self.release_id(&id);
        }
        Ok(removed)
    }

    fn revoke_workspace_capabilities(&self, workspace_root: &str) -> Result<usize, String> {
        let mut capabilities = self.capabilities.lock().map_err(|e| e.to_string())?;
        let before = capabilities.len();
        capabilities.retain(|_, capability| {
            !workspace_owns_resource(&capability.workspace_root, workspace_root)
        });
        Ok(before - capabilities.len())
    }
}

struct ProcessReservation<'a> {
    manager: &'a ProcessManager,
    id: String,
    committed: bool,
}

impl ProcessReservation<'_> {
    fn commit(mut self) {
        self.manager.release_id(&self.id);
        self.committed = true;
    }
}

impl Drop for ProcessReservation<'_> {
    fn drop(&mut self) {
        if !self.committed {
            self.manager.release_id(&self.id);
        }
    }
}

impl Drop for ProcessManager {
    fn drop(&mut self) {
        if let Ok(processes) = self.processes.lock() {
            for proc in processes.values() {
                proc.kill_tree();
            }
        }
    }
}

/// Spawn a command in the background and return immediately.
/// Use `terminal_read_process_output` to poll output.
#[tauri::command]
pub async fn terminal_start_process(
    id: String,
    command: String,
    workspace_root: String,
    cwd: String,
    capability: Option<String>,
    manager: tauri::State<'_, ProcessManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<String, String> {
    terminal_start_process_inner(
        id,
        command,
        workspace_root,
        cwd,
        capability,
        &manager,
        &workspace_state,
    )
    .await
}

pub(crate) async fn terminal_start_process_inner(
    id: String,
    command: String,
    workspace_root: String,
    cwd: String,
    capability: Option<String>,
    manager: &ProcessManager,
    workspace_state: &crate::policy::WorkspaceState,
) -> Result<String, String> {
    // Scope guard: workspace_root must be inside the app's configured workspace.
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;

    // Scope guard: cwd must be inside the command's workspace_root.
    let workspace_policy = crate::policy::Policy::new(&canonical_workspace)?;
    let canonical_cwd = workspace_policy.require_scope(&cwd)?;
    if !canonical_cwd.is_dir() {
        return Err("Process cwd is not an existing directory".to_string());
    }
    validate_terminal_sandbox_path(&canonical_cwd, false)?;
    // Store the canonical workspace identity, not the caller's current
    // directory. The frontend may start a process from a subdirectory and
    // later stop it using the project root.
    let workspace_identity = workspace_policy
        .workspace_root()
        .to_string_lossy()
        .into_owned();

    // Reject invalid commands and duplicate IDs before issuing a new
    // capability, so failed requests do not leave avoidable live tokens.
    reject_dangerous(&command)?;
    let reservation = manager.reserve_id(&id)?;

    let (process_capability, issued_capability) = match capability {
        Some(capability) => {
            manager.authorize_operation(Some(&workspace_identity), Some(&capability))?;
            (capability, None)
        }
        None => {
            let capability = manager.issue_capability(&workspace_identity)?;
            (capability.clone(), Some(capability))
        }
    };
    let capability_reservation = IssuedCapabilityReservation {
        manager,
        capability: issued_capability,
    };

    // Sandbox boundary: background processes get the same dangerous-command
    // block as the synchronous runner — `rm -rf ~/`, format, shutdown, fork
    // bomb, etc. must be refused at the Rust boundary regardless of what the
    // (bypassable) frontend approves.
    #[cfg(target_os = "windows")]
    let (program, command_args): (String, Vec<String>) = {
        let mut c = StdCommand::new("cmd.exe");
        drop(c);
        (
            "cmd.exe".to_string(),
            vec!["/C".to_string(), command.clone()],
        )
    };

    #[cfg(not(target_os = "windows"))]
    let (program, command_args): (String, Vec<String>) = {
        let shell = if which::which("bash").is_ok() {
            "bash".to_string()
        } else {
            "sh".to_string()
        };
        (shell, vec!["-c".to_string(), command.clone()])
    };

    let wrapped = wrap_terminal_child_command(&program, &command_args, &canonical_cwd)?;
    let mut child = StdCommand::new(&wrapped.program);
    child.args(&wrapped.args);
    let cwd_path = canonical_cwd;
    child.current_dir(&cwd_path);

    child.stdout(Stdio::piped()).stderr(Stdio::piped());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        child.creation_flags(CREATE_NO_WINDOW);
    }

    // Place the child in its own process group/job so we can terminate the
    // whole tree instead of only the immediate shell.
    #[cfg(unix)]
    unix_process_tree::setup_std(&mut child);

    #[cfg(windows)]
    let job = windows_process_tree::create_job();

    let mut spawned = child
        .spawn()
        .map_err(|e| format!("Failed to spawn process: {}", e))?;

    #[cfg(unix)]
    let pgid = unix_process_tree::pgid_from_child(&spawned);

    #[cfg(windows)]
    if let Some(ref job) = job {
        let _ = windows_process_tree::assign_child_std(&spawned, job);
    }

    let stdout = spawned
        .stdout
        .take()
        .ok_or_else(|| "No stdout pipe".to_string())?;
    let stderr = spawned
        .stderr
        .take()
        .ok_or_else(|| "No stderr pipe".to_string())?;

    let child_arc: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(spawned)));
    let stdout_buf: Arc<Mutex<CappedBuffer>> = Arc::new(Mutex::new(CappedBuffer::with_capacity(
        BACKGROUND_OUTPUT_CAP,
    )));
    let stderr_buf: Arc<Mutex<CappedBuffer>> = Arc::new(Mutex::new(CappedBuffer::with_capacity(
        BACKGROUND_OUTPUT_CAP,
    )));

    // Reader threads — drain stdout/stderr into ring buffers
    {
        let buf = stdout_buf.clone();
        thread::spawn(move || {
            let mut reader = stdout;
            let mut buf_inner = [0u8; 8192];
            loop {
                match reader.read(&mut buf_inner) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut b) = buf.lock() {
                            b.extend(&buf_inner[..n]);
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    {
        let buf = stderr_buf.clone();
        thread::spawn(move || {
            let mut reader = stderr;
            let mut buf_inner = [0u8; 8192];
            loop {
                match reader.read(&mut buf_inner) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut b) = buf.lock() {
                            b.extend(&buf_inner[..n]);
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    let process = BackgroundProcess {
        capability: process_capability.clone(),
        workspace_root: workspace_identity,
        child: child_arc,
        stdout_buf,
        stderr_buf,
        #[cfg(unix)]
        pgid,
        #[cfg(windows)]
        job,
    };

    manager
        .processes
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, process);
    reservation.commit();
    capability_reservation.commit();

    Ok(process_capability)
}

/// Read buffered output from a background process since the last call.
/// Returns stdout, stderr (if any), plus process status.
/// Completed processes are reaped from the registry on read.
#[tauri::command]
pub async fn terminal_read_process_output(
    id: String,
    workspace_root: String,
    capability: String,
    manager: tauri::State<'_, ProcessManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<String, String> {
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let workspace_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    terminal_read_process_output_scoped_inner(
        id,
        Some(&workspace_identity),
        Some(&capability),
        &manager,
    )
    .await
}

pub(crate) async fn terminal_read_process_output_inner(
    id: String,
    manager: &ProcessManager,
) -> Result<String, String> {
    terminal_read_process_output_scoped_inner(id, None, None, manager).await
}

async fn terminal_read_process_output_scoped_inner(
    id: String,
    workspace_identity: Option<&str>,
    capability: Option<&str>,
    manager: &ProcessManager,
) -> Result<String, String> {
    manager.authorize_operation(workspace_identity, capability)?;
    let mut processes = manager.processes.lock().map_err(|e| e.to_string())?;
    if workspace_identity.is_some() {
        let proc = processes
            .get(&id)
            .ok_or_else(|| format!("Process '{}' not found", id))?;
        if let Some(expected) = workspace_identity {
            if proc.workspace_root != expected {
                return Err(format!(
                    "Process '{}' is owned by a different workspace",
                    id
                ));
            }
        }
        if Some(proc.capability.as_str()) != capability {
            return Err(format!(
                "Process '{}' is owned by a different process capability",
                id
            ));
        }
    }
    let proc = processes
        .remove(&id)
        .ok_or_else(|| format!("Process '{}' not found", id))?;
    manager.release_id(&id);

    let stdout = {
        let mut buf = proc.stdout_buf.lock().map_err(|e| e.to_string())?;
        buf.drain()
    };
    let stderr = {
        let mut buf = proc.stderr_buf.lock().map_err(|e| e.to_string())?;
        buf.drain()
    };

    let (status_info, is_running) = {
        let mut child_guard = proc.child.lock().map_err(|e| e.to_string())?;
        if let Some(child_ref) = child_guard.as_mut() {
            match child_ref.try_wait() {
                Ok(Some(status)) => (
                    format!("[exit_code: {}]", status.code().unwrap_or(-1)),
                    false,
                ),
                Ok(None) => ("[running]".to_string(), true),
                Err(e) => (format!("[error: {}]", e), false),
            }
        } else {
            ("[completed]".to_string(), false)
        }
    };

    let mut result = String::new();
    if !stdout.is_empty() {
        result.push_str(&stdout);
    }
    if !stderr.is_empty() {
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(&format!("[stderr] {}", stderr));
    }
    if !result.is_empty() {
        result.push('\n');
    }
    result.push_str(&status_info);

    // Reap completed processes immediately; re-insert still-running ones.
    let completed_capability = if is_running {
        None
    } else {
        Some(proc.capability.clone())
    };
    if is_running {
        processes.insert(id, proc);
    }
    drop(processes);
    if let Some(capability) = completed_capability {
        manager.revoke_capability_if_unused(&capability);
    }

    Ok(result)
}

/// Kill a background process and remove it from the registry.
#[tauri::command]
pub async fn terminal_kill_process(
    id: String,
    workspace_root: String,
    capability: String,
    manager: tauri::State<'_, ProcessManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<(), String> {
    terminal_kill_process_scoped_inner(
        id,
        workspace_root,
        Some(&capability),
        &manager,
        &workspace_state,
    )
    .await
}

async fn terminal_kill_process_scoped_inner(
    id: String,
    workspace_root: String,
    capability: Option<&str>,
    manager: &ProcessManager,
    workspace_state: &crate::policy::WorkspaceState,
) -> Result<(), String> {
    // Scope guard: the caller-supplied workspace must be within the allowed root,
    // and the process must have been started in the same workspace.
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let requested_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    manager.authorize_operation(Some(&requested_identity), capability)?;

    let mut processes = manager.processes.lock().map_err(|e| e.to_string())?;
    if let Some(proc) = processes.get(&id) {
        if proc.workspace_root != requested_identity {
            return Err(format!(
                "Process '{}' was started in a different workspace",
                id
            ));
        }
        if Some(proc.capability.as_str()) != capability {
            return Err(format!(
                "Process '{}' was started with a different process capability",
                id
            ));
        }
        // Kill the entire tree first, wait briefly, then remove from the registry.
        proc.kill_tree();
    }
    let removed_capability = processes.remove(&id).map(|proc| proc.capability.clone());
    drop(processes);
    manager.release_id(&id);
    if let Some(capability) = removed_capability {
        manager.revoke_capability_if_unused(&capability);
    }
    Ok(())
}

/// List running background process IDs owned by the requested workspace/run.
#[tauri::command]
pub async fn terminal_list_processes(
    workspace_root: String,
    capability: String,
    manager: tauri::State<'_, ProcessManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<Vec<String>, String> {
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let workspace_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    terminal_list_processes_scoped_inner(Some(&workspace_identity), Some(&capability), &manager)
        .await
}

pub(crate) async fn terminal_list_processes_inner(
    manager: &ProcessManager,
) -> Result<Vec<String>, String> {
    terminal_list_processes_scoped_inner(None, None, manager).await
}

async fn terminal_list_processes_scoped_inner(
    workspace_identity: Option<&str>,
    capability: Option<&str>,
    manager: &ProcessManager,
) -> Result<Vec<String>, String> {
    manager.authorize_operation(workspace_identity, capability)?;
    let processes = manager.processes.lock().map_err(|e| e.to_string())?;
    let mut running = Vec::new();
    for (id, proc) in processes.iter() {
        if let Some(expected) = workspace_identity {
            if proc.workspace_root != expected {
                continue;
            }
        }
        if workspace_identity.is_some() && Some(proc.capability.as_str()) != capability {
            continue;
        }
        let is_running = {
            let mut guard = proc.child.lock().map_err(|e| e.to_string())?;
            if let Some(child_ref) = guard.as_mut() {
                matches!(child_ref.try_wait(), Ok(None))
            } else {
                false
            }
        };
        if is_running {
            running.push(id.clone());
        }
    }
    Ok(running)
}

/// Kill all background processes owned by the given agent run id.
/// Returns the number of processes killed.
#[tauri::command]
pub async fn terminal_kill_owned_processes(
    capability: String,
    workspace_root: String,
    manager: tauri::State<'_, ProcessManager>,
    workspace_state: tauri::State<'_, crate::policy::WorkspaceState>,
) -> Result<usize, String> {
    terminal_kill_owned_processes_inner(capability, workspace_root, &manager, &workspace_state)
        .await
}

pub(crate) async fn terminal_kill_owned_processes_inner(
    capability: String,
    workspace_root: String,
    manager: &ProcessManager,
    workspace_state: &crate::policy::WorkspaceState,
) -> Result<usize, String> {
    // Scope guard: the caller-supplied workspace must be within the allowed root.
    let canonical_workspace = workspace_state.require_workspace(&workspace_root)?;
    let requested_identity = crate::policy::Policy::new(&canonical_workspace)?
        .workspace_root()
        .to_string_lossy()
        .into_owned();
    manager.authorize_operation(Some(&requested_identity), Some(&capability))?;

    let mut map = manager.processes.lock().map_err(|e| e.to_string())?;
    let owned_ids: Vec<String> = map
        .iter()
        .filter(|(_, p)| p.capability == capability && p.workspace_root == requested_identity)
        .map(|(id, _)| id.clone())
        .collect();
    let mut killed = 0usize;
    for id in owned_ids {
        // Kill the entire tree first, wait briefly, then remove from the registry.
        if let Some(proc) = map.get(&id) {
            proc.kill_tree();
            killed += 1;
        }
        map.remove(&id);
        manager.release_id(&id);
    }
    drop(map);
    manager.revoke_capability(&capability);
    Ok(killed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_npm_run_dev_is_rejected() {
        let class = classify_command("npm run dev");
        assert!(
            matches!(
                class,
                CommandClass::LongRunning | CommandClass::Server | CommandClass::Watcher
            ),
            "expected dev server class, got {:?}",
            class
        );
    }

    #[test]
    fn classify_cargo_test_is_test() {
        assert_eq!(classify_command("cargo test"), CommandClass::Test);
    }

    #[test]
    fn classify_echo_hello_is_oneshot() {
        assert_eq!(classify_command("echo hello"), CommandClass::Oneshot);
    }

    #[cfg(unix)]
    #[test]
    fn terminal_cwd_is_pinned_and_symlink_safe() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let state = crate::policy::WorkspaceState::new();

        assert!(validate_terminal_cwd(workspace.path().to_str().unwrap(), &state).is_err());

        state.set(workspace.path()).unwrap();
        assert!(validate_terminal_cwd(workspace.path().to_str().unwrap(), &state).is_ok());
        assert!(validate_terminal_cwd(outside.path().to_str().unwrap(), &state).is_err());

        let link = workspace.path().join("outside-link");
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        assert!(validate_terminal_cwd(link.to_str().unwrap(), &state).is_err());
    }

    #[test]
    fn classify_dangerous_commands() {
        assert_eq!(classify_command("rm -rf /"), CommandClass::Dangerous);
        assert_eq!(classify_command("rm -rf /*"), CommandClass::Dangerous);
        assert_eq!(classify_command("rm -rf ~/"), CommandClass::Dangerous);
        assert_eq!(classify_command("rm -rf $HOME"), CommandClass::Dangerous);
        assert_eq!(classify_command("rm -rf ."), CommandClass::Dangerous);
        assert_eq!(classify_command("rm -rf ./"), CommandClass::Dangerous);
        assert_eq!(
            classify_command("del /s /q C:\\Users\\me"),
            CommandClass::Dangerous
        );
        assert_eq!(
            classify_command("shutdown /s /t 0"),
            CommandClass::Dangerous
        );
        assert_eq!(classify_command("sudo reboot"), CommandClass::Dangerous);
        assert_eq!(
            classify_command("dd if=/dev/zero of=/dev/sda"),
            CommandClass::Dangerous
        );
        assert_eq!(classify_command(":(){ :|: & };:"), CommandClass::Dangerous);
    }

    #[test]
    fn classify_non_destructive_rm_stays_allowed() {
        // Scoped deletions inside the workspace are legitimate agent actions.
        assert_ne!(
            classify_command("rm -rf node_modules"),
            CommandClass::Dangerous
        );
        assert_ne!(classify_command("rm -rf dist"), CommandClass::Dangerous);
        assert_ne!(
            classify_command("rm -rf build/output"),
            CommandClass::Dangerous
        );
    }

    #[test]
    fn reject_dangerous_blocks_at_boundary() {
        for cmd in [
            "rm -rf /",
            "rm -rf ~/",
            "rm -rf $HOME",
            "rm -rf .",
            "del /s /q C:\\Windows\\System32",
            "shutdown -h now",
            "reboot",
            ":(){ :|: & };:",
        ] {
            assert!(
                reject_dangerous(cmd).is_err(),
                "expected {cmd:?} to be rejected at the Rust boundary"
            );
        }
    }

    #[test]
    fn reject_dangerous_allows_legit_commands() {
        for cmd in [
            "npm test",
            "cargo build",
            "echo hello",
            "git status",
            "rm -rf node_modules",
        ] {
            assert!(
                reject_dangerous(cmd).is_ok(),
                "expected {cmd:?} to pass the Rust boundary"
            );
        }
    }

    #[test]
    fn classify_install_commands() {
        assert_eq!(classify_command("npm install"), CommandClass::Install);
        assert_eq!(classify_command("cargo install foo"), CommandClass::Install);
    }

    #[test]
    fn classify_server_commands() {
        assert_eq!(classify_command("npm start"), CommandClass::Server);
        assert_eq!(classify_command("vite"), CommandClass::Server);
        assert_eq!(classify_command("next dev"), CommandClass::Server);
    }

    #[test]
    fn classify_watcher_commands() {
        assert_eq!(classify_command("npm run watch"), CommandClass::Watcher);
        assert_eq!(classify_command("jest --watch"), CommandClass::Watcher);
        assert_eq!(classify_command("tsc --watch"), CommandClass::Watcher);
    }

    #[test]
    fn classify_long_running_commands() {
        assert_eq!(
            classify_command("cargo watch -x run"),
            CommandClass::LongRunning
        );
    }

    #[test]
    fn capped_buffer_drops_oldest_output_and_marks_truncation() {
        let mut buffer = CappedBuffer::with_capacity(4);
        buffer.extend(b"123456");
        assert_eq!(buffer.len(), 4);
        assert!(buffer.was_truncated());
        assert_eq!(buffer.drain(), "3456");
    }

    #[test]
    fn process_ids_are_reserved_before_spawn() {
        let manager = ProcessManager::new();
        let reservation = manager.reserve_id("shared-id").unwrap();
        assert!(manager.reserve_id("shared-id").is_err());
        drop(reservation);
        assert!(manager.reserve_id("shared-id").is_ok());
    }

    #[test]
    fn committed_process_reservations_are_released() {
        let manager = ProcessManager::new();
        let reservation = manager.reserve_id("committed-id").unwrap();
        reservation.commit();
        let replacement = manager
            .reserve_id("committed-id")
            .expect("committed reservation must not remain reserved");
        drop(replacement);
    }

    #[test]
    fn scoped_process_operations_require_a_valid_capability() {
        let manager = ProcessManager::new();
        let workspace = "/workspace";
        let capability = manager.issue_capability(workspace).unwrap();

        assert!(manager
            .authorize_operation(Some(workspace), Some(&capability))
            .is_ok());
        assert!(manager
            .authorize_operation(Some(workspace), Some("unknown"))
            .is_err());
        assert!(manager.authorize_operation(Some(workspace), None).is_err());
    }

    #[tokio::test]
    async fn terminal_run_command_rejects_dev_server() {
        let result =
            terminal_run_command_inner("npm run dev".to_string(), ".".to_string(), None, None)
                .await;
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.contains("Server") || err.contains("LongRunning") || err.contains("Watcher"));
        assert!(err.contains("terminal_start_process"));
    }

    #[tokio::test]
    async fn terminal_run_command_runs_oneshot() {
        let result =
            terminal_run_command_inner("echo hello".to_string(), ".".to_string(), None, None)
                .await
                .expect("echo should succeed");
        assert_eq!(result.exit_code, 0, "result: {:?}", result);
        assert!(result.stdout.contains("hello"), "result: {:?}", result);
    }

    /// Ensure a long-running command is killed at the caller's timeout.
    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn terminal_run_command_sleep_35s_times_out() {
        let start = std::time::Instant::now();
        let result =
            terminal_run_command_inner("sleep 35".to_string(), ".".to_string(), Some(2), None)
                .await
                .expect("command should return a result");
        let elapsed = start.elapsed();

        assert!(
            elapsed < Duration::from_secs(5),
            "command ran too long: {:?}",
            elapsed
        );
        assert!(
            result.timed_out,
            "expected timed_out=true, got: {:?}",
            result
        );
    }

    /// Unix: a shell that backgrounds a long sleep and waits on it should exit
    /// quickly when the process group is killed, proving the whole tree died.
    #[cfg(unix)]
    #[tokio::test]
    async fn unix_process_group_kill_terminates_tree() {
        use tokio::process::Command;

        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg("sleep 60 & wait");

        super::unix_process_tree::setup(&mut cmd);
        let mut child = cmd.spawn().expect("spawn shell");

        let pgid = child.id().map(|id| id as i32).unwrap_or(0);
        // Give the shell a moment to start the background sleep.
        tokio::time::sleep(Duration::from_millis(300)).await;

        super::unix_process_tree::kill_group(pgid);

        // If the tree was killed, `wait` returns immediately; otherwise it
        // would block for 60 seconds.
        let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .expect("child should finish quickly after group kill")
            .expect("wait should succeed");
        assert!(!status.success());
    }

    /// Windows: a child placed in a job object should exit quickly when the
    /// job is terminated, proving descendant processes are killed.
    #[cfg(windows)]
    #[tokio::test]
    async fn windows_job_object_terminates_tree() {
        use tokio::process::Command;

        let job = super::windows_process_tree::create_job().expect("create job");
        let mut cmd = Command::new("cmd.exe");
        cmd.arg("/C").arg("timeout /t 60 /nobreak");

        let mut child = cmd.spawn().expect("spawn cmd");
        assert!(
            super::windows_process_tree::assign_child(&child, &job),
            "assign_child failed"
        );

        tokio::time::sleep(Duration::from_millis(300)).await;
        super::windows_process_tree::terminate(Some(&job));

        let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .expect("child should finish quickly after job termination")
            .expect("wait should succeed");
        assert!(!status.success());
    }

    #[tokio::test]
    async fn terminal_mcp_lsp_policy_start_process_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();
        let result = super::terminal_start_process_inner(
            "test-id".to_string(),
            "echo hello".to_string(),
            outside_dir.path().to_string_lossy().to_string(),
            outside_dir.path().to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
        let err = result.unwrap_err();
        assert!(
            err.contains("outside workspace root") || err.contains("outside"),
            "unexpected error: {}",
            err
        );
    }

    #[tokio::test]
    async fn terminal_mcp_lsp_policy_start_process_accepts_inside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();
        let cwd_dir = workspace_dir.join("cwd");
        std::fs::create_dir(&cwd_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();
        let result = super::terminal_start_process_inner(
            "test-id".to_string(),
            "echo hello".to_string(),
            workspace_dir.to_string_lossy().to_string(),
            cwd_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await;

        assert!(
            result.is_ok(),
            "expected inside workspace to be accepted: {:?}",
            result
        );
    }

    #[tokio::test]
    async fn terminal_process_started_in_subdirectory_can_be_killed_by_workspace_root() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();
        let cwd_dir = workspace_dir.join("nested");
        std::fs::create_dir(&cwd_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");
        let manager = super::ProcessManager::new();

        let capability = super::terminal_start_process_inner(
            "subdirectory-process".to_string(),
            "echo started".to_string(),
            workspace_dir.to_string_lossy().to_string(),
            cwd_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await
        .expect("process should start");

        super::terminal_kill_process_scoped_inner(
            "subdirectory-process".to_string(),
            workspace_dir.to_string_lossy().to_string(),
            Some(&capability),
            &manager,
            &workspace_state,
        )
        .await
        .expect("workspace-root kill should find a process started in a subdirectory");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn workspace_revocation_kills_background_processes_and_releases_ownership() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state.set(allowed_dir.path()).unwrap();
        let terminal_manager = TerminalManager::new();
        let process_manager = ProcessManager::new();

        let capability = terminal_start_process_inner(
            "workspace-revocation".to_string(),
            "sleep 60".to_string(),
            workspace_dir.to_string_lossy().to_string(),
            workspace_dir.to_string_lossy().to_string(),
            None,
            &process_manager,
            &workspace_state,
        )
        .await
        .expect("process should start");

        let identity = crate::policy::Policy::new(&workspace_dir)
            .unwrap()
            .workspace_root()
            .to_string_lossy()
            .into_owned();
        let revoked = revoke_workspace_resources(&identity, &terminal_manager, &process_manager)
            .expect("workspace revocation should succeed");

        assert_eq!(revoked.terminal_sessions, 0);
        assert_eq!(revoked.background_processes, 1);
        assert_eq!(revoked.capabilities, 1);
        assert!(process_manager
            .authorize_operation(Some(&identity), Some(&capability))
            .is_err());
        assert!(process_manager.reserve_id("workspace-revocation").is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn process_read_and_list_are_workspace_scoped() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let first_dir = allowed_dir.path().join("first");
        let second_dir = allowed_dir.path().join("second");
        std::fs::create_dir_all(&first_dir).unwrap();
        std::fs::create_dir_all(&second_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state.set(allowed_dir.path()).unwrap();
        let manager = ProcessManager::new();

        let first_capability = terminal_start_process_inner(
            "first-process".to_string(),
            "sleep 5".to_string(),
            first_dir.to_string_lossy().to_string(),
            first_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await
        .unwrap();
        let second_capability = terminal_start_process_inner(
            "second-process".to_string(),
            "sleep 5".to_string(),
            second_dir.to_string_lossy().to_string(),
            second_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await
        .unwrap();

        let first_identity = crate::policy::Policy::new(&first_dir)
            .unwrap()
            .workspace_root()
            .to_string_lossy()
            .into_owned();
        let listed = terminal_list_processes_scoped_inner(
            Some(&first_identity),
            Some(&first_capability),
            &manager,
        )
        .await
        .unwrap();
        assert!(listed.contains(&"first-process".to_string()));
        assert!(!listed.contains(&"second-process".to_string()));
        assert!(terminal_read_process_output_scoped_inner(
            "first-process".to_string(),
            Some(&first_identity),
            Some(&second_capability),
            &manager,
        )
        .await
        .is_err());
        let second_identity = crate::policy::Policy::new(&second_dir)
            .unwrap()
            .workspace_root()
            .to_string_lossy()
            .into_owned();
        assert!(terminal_read_process_output_scoped_inner(
            "first-process".to_string(),
            Some(&second_identity),
            Some(&first_capability),
            &manager,
        )
        .await
        .is_err());

        terminal_kill_process_scoped_inner(
            "first-process".to_string(),
            first_dir.to_string_lossy().to_string(),
            Some(&first_capability),
            &manager,
            &workspace_state,
        )
        .await
        .unwrap();
        terminal_kill_process_scoped_inner(
            "second-process".to_string(),
            second_dir.to_string_lossy().to_string(),
            Some(&second_capability),
            &manager,
            &workspace_state,
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn terminal_mcp_lsp_policy_kill_process_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();
        let result = super::terminal_kill_process_scoped_inner(
            "test-id".to_string(),
            outside_dir.path().to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }

    #[tokio::test]
    async fn terminal_mcp_lsp_policy_kill_owned_processes_rejects_outside_workspace() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();
        let result = super::terminal_kill_owned_processes_inner(
            "run-1".to_string(),
            outside_dir.path().to_string_lossy().to_string(),
            &manager,
            &workspace_state,
        )
        .await;

        assert!(result.is_err(), "expected outside workspace to be rejected");
    }

    /// Background processes must be tracked with a process group (Unix) or job
    /// object (Windows) so the whole spawned tree can be terminated together.
    #[tokio::test]
    async fn background_process_group() {
        eprintln!("BG_GROUP: start");
        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();
        let cwd_dir = workspace_dir.join("cwd");
        std::fs::create_dir(&cwd_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();

        #[cfg(unix)]
        let command = "echo done";
        #[cfg(windows)]
        let command = "echo done";

        let capability = super::terminal_start_process_inner(
            "bg-group-test".to_string(),
            command.to_string(),
            workspace_dir.to_string_lossy().to_string(),
            cwd_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await
        .expect("background process should start");

        // Give the shell a moment to start the descendant.
        tokio::time::sleep(Duration::from_millis(300)).await;

        {
            let processes = manager.processes.lock().expect("lock processes");
            let proc = processes
                .get("bg-group-test")
                .expect("process should be registered");

            #[cfg(unix)]
            {
                let pgid = proc.pgid.expect("pgid should be tracked");
                assert!(pgid > 0, "pgid should be positive, got {}", pgid);

                let child_guard = proc.child.lock().expect("lock child");
                let child = child_guard.as_ref().expect("child should exist");
                let child_pid = child.id() as i32;
                // After setpgid(0, 0) the child is the group leader, so its
                // descendants inherit this pgid.
                assert_eq!(
                    pgid, child_pid,
                    "tracked pgid should equal child pid (group leader)"
                );
            }

            #[cfg(windows)]
            {
                let job = proc.job.as_ref().expect("job handle should be tracked");
                assert!(job.is_valid(), "job handle should be valid");
            }
        }

        // Clean up the whole tree.
        let _ = super::terminal_kill_process_scoped_inner(
            "bg-group-test".to_string(),
            workspace_dir.to_string_lossy().to_string(),
            Some(&capability),
            &manager,
            &workspace_state,
        )
        .await;
    }

    /// Regression: killing a background process must terminate its descendant
    /// tree, not just the immediate shell. On Unix this is verified by looking
    /// for a sleep descendant in the tracked process group; on Windows we
    /// verify the tracked job object is valid and that the kill path succeeds.
    #[tokio::test]
    async fn terminal_tree_kill() {
        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();

        #[cfg(unix)]
        let command = "sleep 60";
        #[cfg(windows)]
        let command = "timeout /t 60 /nobreak";

        let capability = super::terminal_start_process_inner(
            "tree-kill-test".to_string(),
            command.to_string(),
            workspace_dir.to_string_lossy().to_string(),
            workspace_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await
        .expect("background process should start");

        // Give the shell a moment to start the descendant.
        tokio::time::sleep(Duration::from_millis(500)).await;

        #[cfg(unix)]
        {
            use std::process::Command as StdCommand;

            let pgid = {
                let processes = manager.processes.lock().expect("lock processes");
                let proc = processes
                    .get("tree-kill-test")
                    .expect("process should be registered");
                proc.pgid.expect("pgid should be tracked")
            };
            assert!(pgid > 0, "pgid should be positive, got {}", pgid);

            let descendant_alive = || {
                let output = StdCommand::new("pgrep")
                    .arg("-g")
                    .arg(pgid.to_string())
                    .arg("sleep")
                    .output()
                    .expect("pgrep");
                output.status.success() && !output.stdout.is_empty()
            };

            assert!(
                descendant_alive(),
                "expected a sleep descendant in pgid {}",
                pgid
            );

            super::terminal_kill_process_scoped_inner(
                "tree-kill-test".to_string(),
                workspace_dir.to_string_lossy().to_string(),
                Some(&capability),
                &manager,
                &workspace_state,
            )
            .await
            .expect("kill process should succeed");

            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            let mut gone = false;
            while std::time::Instant::now() < deadline {
                if !descendant_alive() {
                    gone = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            assert!(gone, "descendant sleep process still alive after tree kill");
        }

        #[cfg(windows)]
        {
            let job_valid = {
                let processes = manager.processes.lock().expect("lock processes");
                let proc = processes
                    .get("tree-kill-test")
                    .expect("process should be registered");
                proc.job.as_ref().map(|j| j.is_valid()).unwrap_or(false)
            };
            assert!(job_valid, "tracked job handle should be valid");

            super::terminal_kill_process_scoped_inner(
                "tree-kill-test".to_string(),
                workspace_dir.to_string_lossy().to_string(),
                Some(&capability),
                &manager,
                &workspace_state,
            )
            .await
            .expect("kill process should succeed");
        }
    }

    /// Regression: background process stdout/stderr buffers must be capped, and
    /// completed entries must be reaped from the registry on read.
    #[cfg(unix)]
    #[tokio::test]
    async fn terminal_bounded_cleanup() {
        fn extract_stdout_len(output: &str) -> usize {
            for (idx, line) in output.lines().enumerate() {
                if line.starts_with("[stderr]")
                    || line.starts_with("[exit_code:")
                    || line.starts_with("[running]")
                    || line.starts_with("[completed]")
                    || line.starts_with("[error:")
                {
                    return output
                        .lines()
                        .take(idx)
                        .map(|l| l.len() + 1)
                        .sum::<usize>()
                        .saturating_sub(1);
                }
            }
            output.len()
        }

        let allowed_dir = tempfile::tempdir().unwrap();
        let workspace_dir = allowed_dir.path().join("workspace");
        std::fs::create_dir(&workspace_dir).unwrap();

        let workspace_state = crate::policy::WorkspaceState::new();
        workspace_state
            .set(allowed_dir.path())
            .expect("set allowed root");

        let manager = super::ProcessManager::new();

        // Produce ~200KB of stdout, well above the 64KiB per-stream cap.
        let command = r#"for i in $(seq 1 20000); do echo "line $i"; done"#;
        super::terminal_start_process_inner(
            "bounded-cleanup-test".to_string(),
            command.to_string(),
            workspace_dir.to_string_lossy().to_string(),
            workspace_dir.to_string_lossy().to_string(),
            None,
            &manager,
            &workspace_state,
        )
        .await
        .expect("background process should start");

        // Wait for the process to finish, draining output as it runs.
        // The read that observes completion also reaps the registry entry,
        // so capture that output instead of reading again.
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let mut final_output = String::new();
        while std::time::Instant::now() < deadline {
            let output = super::terminal_read_process_output_inner(
                "bounded-cleanup-test".to_string(),
                &manager,
            )
            .await
            .unwrap_or_default();
            if output.contains("[exit_code:") || output.contains("[completed]") {
                final_output = output;
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert!(
            !final_output.is_empty(),
            "process should have completed and produced final output"
        );

        let output = final_output;

        let stdout_len = extract_stdout_len(&output);
        assert!(
            stdout_len <= super::BACKGROUND_OUTPUT_CAP + 1024,
            "stdout should be capped near 64KiB, got {} bytes",
            stdout_len
        );

        // Completed process should not be listed as running.
        let running = super::terminal_list_processes_inner(&manager)
            .await
            .expect("list processes should succeed");
        assert!(
            !running.contains(&"bounded-cleanup-test".to_string()),
            "completed process should not be listed as running"
        );

        // Process entry should be reaped from the registry entirely.
        {
            let processes = manager.processes.lock().expect("lock processes");
            assert!(
                !processes.contains_key("bounded-cleanup-test"),
                "completed process entry should be reaped"
            );
        }
    }
}
