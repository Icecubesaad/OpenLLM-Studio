use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command as StdCommand, Stdio};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::Emitter;

use tokio::process::Command as TokioCommand;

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

    if is_test(&tokens) {
        return CommandClass::Test;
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

    if is_oneshot(&tokens) {
        return CommandClass::Oneshot;
    }

    CommandClass::Unknown
}

fn is_dangerous(lower: &str, tokens: &[&str]) -> bool {
    // rm -rf / or rm -rf /* or similar recursive deletion of the root filesystem
    if lower.contains("rm")
        && lower.contains("-rf")
        && (lower.contains(" /") || lower.contains(" /*") || lower.ends_with(" /"))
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

    // Classic bash fork bomb
    if lower.contains(":(){ :|: & };:") {
        return true;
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
    let test_runners = [
        "pytest", "jest", "mocha", "ava", "tap", "vitest", "karma",
    ];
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
        if ["next", "nuxt", "astro", "remix", "gatsby"].contains(&window[0]) && window[1] == "dev"
        {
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
        "git", "curl", "wget", "python", "python3", "node", "ruby", "perl", "cargo", "go",
        "rustc", "bash", "sh", "zsh", "sleep", "date", "whoami", "which", "dirname", "basename",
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

// Platform-specific helpers for terminating an entire spawned process tree.
#[cfg(unix)]
mod unix_process_tree {
    use std::io;
    use std::os::unix::process::CommandExt;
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
        fn is_valid(&self) -> bool {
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
) -> Result<CommandOutput, String> {
    terminal_run_command_inner(command, cwd, max_time_secs, Some(app_handle)).await
}

async fn terminal_run_command_inner(
    command: String,
    cwd: String,
    max_time_secs: Option<u64>,
    app_handle: Option<tauri::AppHandle>,
) -> Result<CommandOutput, String> {
    let run_id = uuid::Uuid::new_v4().to_string();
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

    // Place the child in its own process group/job so we can terminate the
    // whole tree instead of only the immediate shell.
    #[cfg(unix)]
    unix_process_tree::setup(&mut cmd);

    #[cfg(windows)]
    let job = windows_process_tree::create_job();

    let max_time = max_time_secs.unwrap_or(30);

    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn command: {}", e))?;

    let _pid = child.id();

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

    let stdout_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let stderr_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));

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
                            guard.extend_from_slice(&chunk[..n]);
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
                            guard.extend_from_slice(&chunk[..n]);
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

    let stdout = stdout_buf.lock().map_err(|e| e.to_string())?;
    let stderr = stderr_buf.lock().map_err(|e| e.to_string())?;

    let stdout_str = String::from_utf8_lossy(&stdout).to_string();
    let stderr_str = String::from_utf8_lossy(&stderr).to_string();

    let mut truncated = false;
    let mut out_stdout = stdout_str;
    let mut out_stderr = stderr_str;

    if out_stdout.len() > 50_000 {
        out_stdout.truncate(50_000);
        out_stdout.push_str("\n... [output truncated at 50KB]");
        truncated = true;
    }
    if out_stderr.len() > 50_000 {
        out_stderr.truncate(50_000);
        out_stderr.push_str("\n... [stderr truncated at 50KB]");
        truncated = true;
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

struct BackgroundProcess {
    owner_run_id: Option<String>,
    child: Arc<Mutex<Option<Child>>>,
    stdout_buf: Arc<Mutex<String>>,
    stderr_buf: Arc<Mutex<String>>,
}

pub struct ProcessManager {
    processes: Mutex<HashMap<String, BackgroundProcess>>,
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
        }
    }
}

/// Spawn a command in the background and return immediately.
/// Use `terminal_read_process_output` to poll output.
#[tauri::command]
pub async fn terminal_start_process(
    id: String,
    command: String,
    cwd: String,
    owner_run_id: Option<String>,
    manager: tauri::State<'_, ProcessManager>,
) -> Result<(), String> {
    {
        let processes = manager.processes.lock().map_err(|e| e.to_string())?;
        if processes.contains_key(&id) {
            return Err(format!("Process '{}' already exists", id));
        }
    }

    #[cfg(target_os = "windows")]
    let mut child = {
        let mut c = StdCommand::new("cmd.exe");
        c.arg("/C").arg(&command);
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut child = {
        let shell = if which::which("bash").is_ok() { "bash" } else { "sh" };
        let mut c = StdCommand::new(shell);
        c.arg("-c").arg(&command);
        c
    };

    let cwd_path = std::path::PathBuf::from(&cwd);
    if cwd_path.is_dir() {
        child.current_dir(&cwd_path);
    }

    child.stdout(Stdio::piped()).stderr(Stdio::piped());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        child.creation_flags(CREATE_NO_WINDOW);
    }

    let mut spawned = child.spawn().map_err(|e| format!("Failed to spawn process: {}", e))?;

    let stdout = spawned.stdout.take().ok_or_else(|| "No stdout pipe".to_string())?;
    let stderr = spawned.stderr.take().ok_or_else(|| "No stderr pipe".to_string())?;

    let child_arc: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(spawned)));
    let stdout_buf: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let stderr_buf: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));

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
                            b.push_str(&String::from_utf8_lossy(&buf_inner[..n]));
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
                            b.push_str(&String::from_utf8_lossy(&buf_inner[..n]));
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    let process = BackgroundProcess {
        owner_run_id,
        child: child_arc,
        stdout_buf,
        stderr_buf,
    };

    manager
        .processes
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, process);

    Ok(())
}

/// Read buffered output from a background process since the last call.
/// Returns stdout, stderr (if any), plus process status.
#[tauri::command]
pub async fn terminal_read_process_output(
    id: String,
    manager: tauri::State<'_, ProcessManager>,
) -> Result<String, String> {
    let processes = manager.processes.lock().map_err(|e| e.to_string())?;
    let proc = processes
        .get(&id)
        .ok_or_else(|| format!("Process '{}' not found", id))?;

    let stdout = {
        let mut buf = proc.stdout_buf.lock().map_err(|e| e.to_string())?;
        std::mem::take(&mut *buf)
    };
    let stderr = {
        let mut buf = proc.stderr_buf.lock().map_err(|e| e.to_string())?;
        std::mem::take(&mut *buf)
    };

    let mut child_guard = proc.child.lock().map_err(|e| e.to_string())?;
    let status_info = if let Some(child_ref) = child_guard.as_mut() {
        match child_ref.try_wait() {
            Ok(Some(status)) => {
                format!("[exit_code: {}]", status.code().unwrap_or(-1))
            }
            Ok(None) => "[running]".to_string(),
            Err(e) => format!("[error: {}]", e),
        }
    } else {
        "[completed]".to_string()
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

    Ok(result)
}

/// Kill a background process and remove it from the registry.
#[tauri::command]
pub async fn terminal_kill_process(
    id: String,
    manager: tauri::State<'_, ProcessManager>,
) -> Result<(), String> {
    let mut processes = manager.processes.lock().map_err(|e| e.to_string())?;
    if let Some(proc) = processes.remove(&id) {
        let mut child_guard = proc.child.lock().map_err(|e| e.to_string())?;
        if let Some(child_ref) = child_guard.as_mut() {
            let _ = child_ref.kill();
            let _ = child_ref.wait();
        }
    }
    Ok(())
}

/// List all running background process IDs.
#[tauri::command]
pub async fn terminal_list_processes(
    manager: tauri::State<'_, ProcessManager>,
) -> Result<Vec<String>, String> {
    let processes = manager.processes.lock().map_err(|e| e.to_string())?;
    let mut running = Vec::new();
    for (id, proc) in processes.iter() {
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
    run_id: String,
    manager: tauri::State<'_, ProcessManager>,
) -> Result<usize, String> {
    let mut map = manager.processes.lock().map_err(|e| e.to_string())?;
    let owned_ids: Vec<String> = map
        .iter()
        .filter(|(_, p)| p.owner_run_id.as_deref() == Some(run_id.as_str()))
        .map(|(id, _)| id.clone())
        .collect();
    let mut killed = 0usize;
    for id in owned_ids {
        if let Some(proc) = map.remove(&id) {
            if let Ok(mut child_opt) = proc.child.lock() {
                if let Some(mut child) = child_opt.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            killed += 1;
        }
    }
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

    #[test]
    fn classify_dangerous_commands() {
        assert_eq!(classify_command("rm -rf /"), CommandClass::Dangerous);
        assert_eq!(classify_command("dd if=/dev/zero of=/dev/sda"), CommandClass::Dangerous);
        assert_eq!(classify_command(":(){ :|: & };:"), CommandClass::Dangerous);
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
        assert_eq!(classify_command("cargo watch -x run"), CommandClass::LongRunning);
    }

    #[tokio::test]
    async fn terminal_run_command_rejects_dev_server() {
        let result = terminal_run_command_inner("npm run dev".to_string(), ".".to_string(), None, None).await;
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.contains("Server") || err.contains("LongRunning") || err.contains("Watcher"));
        assert!(err.contains("terminal_start_process"));
    }

    #[tokio::test]
    async fn terminal_run_command_runs_oneshot() {
        let result = terminal_run_command_inner("echo hello".to_string(), ".".to_string(), None, None)
            .await
            .expect("echo should succeed");
        assert_eq!(result.exit_code, 0, "result: {:?}", result);
        assert!(result.stdout.contains("hello"), "result: {:?}", result);
    }

    /// Ensure a 35-second sleep is killed and reported as TIMEOUT well before 35s.
    #[cfg(not(target_os = "windows"))]
    #[tokio::test]
    async fn terminal_run_command_sleep_35s_times_out() {
        let start = std::time::Instant::now();
        let result = terminal_run_command_inner("sleep 35".to_string(), ".".to_string(), None, None)
            .await
            .expect("command should return a result");
        let elapsed = start.elapsed();

        assert!(
            elapsed < Duration::from_secs(32),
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
}
