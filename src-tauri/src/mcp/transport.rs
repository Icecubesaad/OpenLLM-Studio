use crate::mcp::config::McpServerConfig;
use crate::mcp::protocol::{JsonRpcRequest, JsonRpcResponse};
use std::ffi::OsString;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

fn next_id() -> u64 {
    NEXT_REQ_ID.fetch_add(1, Ordering::SeqCst)
}

const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_FRAME_SIZE: usize = 16 * 1024 * 1024;
const MAX_HEADER_SIZE: usize = 64 * 1024;

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    max_size: usize,
) -> Result<Option<Vec<u8>>, String> {
    let mut line = Vec::with_capacity(max_size.min(8 * 1024));
    loop {
        let available = reader
            .fill_buf()
            .map_err(|e| format!("Failed to read MCP server response: {e}"))?;
        if available.is_empty() {
            return Ok((!line.is_empty()).then_some(line));
        }

        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map(|index| index + 1).unwrap_or(available.len());
        if line.len().saturating_add(take) > max_size {
            return Err(format!(
                "MCP response frame exceeds the maximum size of {} bytes",
                max_size
            ));
        }
        line.extend_from_slice(&available[..take]);
        reader.consume(take);
        if newline.is_some() {
            return Ok(Some(line));
        }
    }
}

fn parse_content_length(value: &str) -> Result<usize, String> {
    let length = value
        .trim()
        .parse::<usize>()
        .map_err(|_| "Invalid MCP Content-Length header".to_string())?;
    if length > MAX_FRAME_SIZE {
        return Err(format!(
            "MCP response frame exceeds the maximum size of {} bytes",
            MAX_FRAME_SIZE
        ));
    }
    Ok(length)
}

fn read_response<R: BufRead>(reader: &mut R) -> Result<JsonRpcResponse, String> {
    loop {
        let line = read_bounded_line(reader, MAX_FRAME_SIZE)?
            .ok_or_else(|| "MCP server closed connection".to_string())?;
        if line.iter().all(|byte| byte.is_ascii_whitespace()) {
            continue;
        }

        let text = match std::str::from_utf8(&line) {
            Ok(text) => text.trim(),
            Err(_) => continue,
        };
        if let Some(rest) = text.strip_prefix("Content-Length:") {
            let length = parse_content_length(rest)?;
            let mut header_bytes = line.len();
            loop {
                let header = read_bounded_line(reader, MAX_HEADER_SIZE)?.ok_or_else(|| {
                    "MCP server closed connection in response headers".to_string()
                })?;
                header_bytes = header_bytes.saturating_add(header.len());
                if header_bytes > MAX_HEADER_SIZE {
                    return Err(format!(
                        "MCP response headers exceed the maximum size of {} bytes",
                        MAX_HEADER_SIZE
                    ));
                }
                if header.iter().all(|byte| byte.is_ascii_whitespace()) {
                    break;
                }
            }

            let mut body = vec![0u8; length];
            reader.read_exact(&mut body).map_err(|_| {
                "MCP server closed connection while reading framed body".to_string()
            })?;
            return serde_json::from_slice(&body)
                .map_err(|e| format!("Failed to parse framed MCP response: {}", e));
        }

        if let Ok(response) = serde_json::from_str::<JsonRpcResponse>(text) {
            return Ok(response);
        }
        // Servers occasionally write diagnostics to stdout. Ignore bounded
        // non-JSON lines and continue looking for the next response frame.
    }
}

pub struct McpTransport {
    inner: McpTransportInner,
    request_timeout: Duration,
}

enum McpTransportInner {
    Stdio(StdioTransport),
    Sse(SseTransport),
    Http(StreamableHttpTransport),
}

impl McpTransport {
    #[cfg(test)]
    pub(crate) fn from_stdio_for_test(
        transport: StdioTransport,
        request_timeout: Duration,
    ) -> Self {
        Self {
            inner: McpTransportInner::Stdio(transport),
            request_timeout,
        }
    }

    pub fn connect(config: &McpServerConfig) -> Result<Self, String> {
        Self::connect_inner(config, None)
    }

    pub fn connect_in_workspace(
        config: &McpServerConfig,
        workspace_root: &Path,
    ) -> Result<Self, String> {
        Self::connect_inner(config, Some(workspace_root))
    }

    fn connect_inner(
        config: &McpServerConfig,
        workspace_root: Option<&Path>,
    ) -> Result<Self, String> {
        let request_timeout = DEFAULT_REQUEST_TIMEOUT;

        let inner = match config.transport.as_str() {
            "stdio" => {
                let workspace_root = workspace_root.ok_or_else(|| {
                    "MCP stdio transport requires an active workspace sandbox".to_string()
                })?;
                McpTransportInner::Stdio(StdioTransport::spawn(config, workspace_root)?)
            }
            "sse" => McpTransportInner::Sse(SseTransport::new(config)?),
            "http" => McpTransportInner::Http(StreamableHttpTransport::new(config)?),
            other => {
                return Err(format!(
                    "Unknown MCP transport: {}. Supported: stdio, sse, http",
                    other
                ))
            }
        };

        Ok(Self {
            inner,
            request_timeout,
        })
    }

    pub async fn send_request(
        &mut self,
        method: &str,
        params: Option<serde_json::Value>,
    ) -> Result<JsonRpcResponse, String> {
        let id = next_id();
        let request = JsonRpcRequest::new(id, method, params);
        let timeout = self.request_timeout;

        let result = tokio::time::timeout(timeout, async {
            match &mut self.inner {
                McpTransportInner::Stdio(t) => {
                    let json = serde_json::to_string(&request)
                        .map_err(|e| format!("Failed to serialize request: {}", e))?;
                    t.send_async(json).await
                }
                McpTransportInner::Sse(t) => t.send(request.clone()).await,
                McpTransportInner::Http(t) => t.send(request.clone()).await,
            }
        })
        .await;

        match result {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(error)) => {
                self.shutdown().await;
                let stderr = self.take_stderr_log();
                Err(with_stderr(self.redact_error(&error), &stderr))
            }
            Err(_) => {
                // The blocking stdio read may outlive the timeout; kill the
                // transport so the request cannot stall the agent indefinitely.
                self.shutdown().await;
                let stderr = self.take_stderr_log();
                Err(with_stderr(
                    self.redact_error(&format!("MCP request timed out after {:?}", timeout)),
                    &stderr,
                ))
            }
        }
    }

    pub async fn send_raw(&mut self, json: String) -> Result<(), String> {
        let result = match &mut self.inner {
            McpTransportInner::Stdio(t) => t.send_raw_async(json).await,
            McpTransportInner::Sse(t) => t.send_raw(json).await,
            McpTransportInner::Http(t) => t.send_raw(json).await,
        };
        match result {
            Ok(()) => Ok(()),
            Err(error) => {
                self.shutdown().await;
                let stderr = self.take_stderr_log();
                Err(with_stderr(self.redact_error(&error), &stderr))
            }
        }
    }

    pub async fn shutdown(&mut self) {
        match &mut self.inner {
            McpTransportInner::Stdio(t) => t.shutdown(),
            McpTransportInner::Sse(t) => t.shutdown().await,
            McpTransportInner::Http(t) => t.shutdown().await,
        }
    }

    /// M0: snapshot of captured stderr from the stdio child (no-op for SSE).
    pub fn take_stderr_log(&self) -> Vec<String> {
        match &self.inner {
            McpTransportInner::Stdio(t) => t.take_stderr_log(),
            McpTransportInner::Sse(_) | McpTransportInner::Http(_) => Vec::new(),
        }
    }

    /// M0: clear captured stderr from the stdio child (no-op for SSE).
    pub fn clear_stderr_log(&self) {
        if let McpTransportInner::Stdio(t) = &self.inner {
            t.clear_stderr_log();
        }
    }

    fn redact_error(&self, error: &str) -> String {
        match &self.inner {
            McpTransportInner::Stdio(transport) => transport.redact_error(error),
            McpTransportInner::Sse(_) | McpTransportInner::Http(_) => error.to_string(),
        }
    }

    /// A stdio child can disappear without the manager receiving an I/O error.
    /// HTTP and legacy SSE transports are connection-less from the manager's
    /// perspective and are therefore considered live until a request fails.
    pub(crate) fn is_alive(&mut self) -> bool {
        match &mut self.inner {
            McpTransportInner::Stdio(transport) => transport.is_process_running(),
            McpTransportInner::Sse(_) | McpTransportInner::Http(_) => true,
        }
    }
}

// ─── Stdio Transport ───

const SAFE_INHERITED_ENV: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "LC_COLLATE",
    "LC_MESSAGES",
    "LC_MONETARY",
    "LC_NUMERIC",
    "LC_TIME",
    "TERM",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "SYSTEMDRIVE",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
];

fn is_safe_inherited_env_key(key: &str) -> bool {
    SAFE_INHERITED_ENV
        .iter()
        .any(|allowed| key.eq_ignore_ascii_case(allowed))
}

/// Replace the host environment instead of inheriting credentials and runtime
/// hooks. Configured MCP values are resolved explicitly after the safe base is
/// installed and are passed directly to the wrapped child (never through a
/// shell expansion).
fn configure_command_environment(
    command: &mut Command,
    config: &McpServerConfig,
) -> Result<Vec<String>, String> {
    let inherited = std::env::vars_os()
        .filter(|(key, _)| key.to_str().map(is_safe_inherited_env_key).unwrap_or(false))
        .collect::<Vec<(OsString, OsString)>>();

    command.env_clear();
    for (key, value) in inherited {
        command.env(key, value);
    }

    let mut redactions = Vec::with_capacity(config.env.len());
    for (key, value) in &config.env {
        crate::secret_vault::validate_mcp_env_key(key)?;
        let resolved = crate::secret_vault::resolve_mcp_env_value(value).map_err(|error| {
            format!(
                "Refusing to launch MCP server '{}' because env '{}': {}",
                config.name, key, error
            )
        })?;
        if !resolved.is_empty() {
            redactions.push(resolved.clone());
        }
        command.env(key, resolved);
    }
    redactions.sort_by_key(|value| std::cmp::Reverse(value.len()));
    redactions.dedup();
    Ok(redactions)
}

fn redact_text(text: &str, secrets: &[String]) -> String {
    secrets.iter().fold(text.to_string(), |redacted, secret| {
        let redacted = redacted.replace(secret, "<REDACTED>");
        // stderr is consumed line-by-line. If an env value contains a line
        // break, redact each visible fragment too so the split value cannot
        // leak across adjacent log lines.
        secret
            .split(|character| matches!(character, '\r' | '\n'))
            .filter(|fragment| !fragment.is_empty())
            .fold(redacted, |redacted, fragment| {
                redacted.replace(fragment, "<REDACTED>")
            })
    })
}

fn redact_line(line: &str, secrets: &[String]) -> String {
    redact_text(line, secrets)
}

#[cfg(unix)]
fn kill_process_tree(process: &mut Child) {
    extern "C" {
        fn killpg(pgid: i32, signal: i32) -> i32;
    }

    // The child is placed in its own process group before spawn. Killing the
    // group also terminates descendants that inherited MCP's stdio pipes.
    unsafe {
        let _ = killpg(process.id() as i32, 9);
    }
    let _ = process.kill();
}

#[cfg(windows)]
fn kill_process_tree(process: &mut Child) {
    // `taskkill /T` is the portable fallback when a Job Object is not
    // available to this small std-process transport.
    if let Ok(mut tree_killer) = Command::new("taskkill")
        .args(["/PID", &process.id().to_string(), "/T", "/F"])
        .spawn()
    {
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        loop {
            match tree_killer.try_wait() {
                Ok(Some(_)) | Err(_) => break,
                Ok(None) if std::time::Instant::now() >= deadline => {
                    let _ = tree_killer.kill();
                    let _ = tree_killer.wait();
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            }
        }
    }
    let _ = process.kill();
}

#[cfg(not(any(unix, windows)))]
fn kill_process_tree(process: &mut Child) {
    let _ = process.kill();
}

fn wait_for_child(process: &mut Child, timeout: Duration) {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match process.try_wait() {
            Ok(Some(_)) | Err(_) => break,
            Ok(None) if std::time::Instant::now() >= deadline => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
        }
    }
}

pub struct StdioTransport {
    process: Option<Child>,
    stdin: std::sync::Arc<Mutex<ChildStdin>>,
    stdout: std::sync::Arc<Mutex<BufReader<std::process::ChildStdout>>>,
    // M0: per-server stderr ring buffer (newest lines appended, capped).
    stderr_log: Arc<Mutex<Vec<String>>>,
    redactions: Vec<String>,
    stderr_thread: Option<std::thread::JoinHandle<()>>,
    stderr_done: Arc<AtomicBool>,
}

impl StdioTransport {
    fn spawn(config: &McpServerConfig, workspace_root: &Path) -> Result<Self, String> {
        // Pre-flight: check if the command exists
        if let Err(_) = which::which(&config.command) {
            if !(cfg!(target_os = "windows") && config.command == "npx") {
                let hint = match config.command.as_str() {
                    "npx" | "npm" | "node" => "Install Node.js from https://nodejs.org/.",
                    "python" | "python3" => {
                        "Install Python from https://www.python.org/downloads/."
                    }
                    "uv" | "uvx" => "Install uv: https://docs.astral.sh/uv/.",
                    "docker" => "Install Docker Desktop from https://www.docker.com/.",
                    "cargo" => "Install Rust from https://rustup.rs/.",
                    _ => "Make sure it is installed and available on PATH.",
                };
                return Err(format!(
                    "Command '{}' not found on PATH. {} (server: '{}')",
                    config.command, hint, config.name
                ));
            }
        }

        let (mut process, redactions) = Self::try_spawn_command(config, workspace_root, false)
            .or_else(|e| {
                if cfg!(target_os = "windows") && e.kind() == std::io::ErrorKind::NotFound {
                    Self::try_spawn_command(config, workspace_root, true)
                } else {
                    Err(e)
                }
            })
            .map_err(|e| {
                let hint = match config.command.as_str() {
                    "npx" | "npm" | "node" => "Install Node.js from https://nodejs.org/.",
                    "python" | "python3" => {
                        "Install Python from https://www.python.org/downloads/."
                    }
                    "uv" | "uvx" => "Install uv: https://docs.astral.sh/uv/.",
                    "docker" => "Install Docker Desktop from https://www.docker.com/.",
                    "cargo" => "Install Rust from https://rustup.rs/.",
                    _ => "Make sure it is installed and available on PATH.",
                };
                format!(
                    "Failed to spawn MCP server '{}': {}. {} (command: '{}')",
                    config.name, e, hint, config.command
                )
            })?;

        let stdin = match process.stdin.take() {
            Some(stdin) => stdin,
            None => {
                kill_process_tree(&mut process);
                wait_for_child(&mut process, Duration::from_secs(2));
                return Err("Failed to capture stdin of MCP process".to_string());
            }
        };
        let stdout = match process.stdout.take() {
            Some(stdout) => stdout,
            None => {
                kill_process_tree(&mut process);
                wait_for_child(&mut process, Duration::from_secs(2));
                return Err("Failed to capture stdout of MCP process".to_string());
            }
        };
        let stderr = match process.stderr.take() {
            Some(stderr) => stderr,
            None => {
                kill_process_tree(&mut process);
                wait_for_child(&mut process, Duration::from_secs(2));
                return Err("Failed to capture stderr of MCP process".to_string());
            }
        };

        // M0: drain stderr into a bounded ring buffer on a dedicated thread so
        // the transport read loop stays responsive.
        let stderr_log: std::sync::Arc<Mutex<Vec<String>>> =
            std::sync::Arc::new(Mutex::new(Vec::new()));
        let log_for_thread = stderr_log.clone();
        let redactions_for_thread = redactions.clone();
        let done_for_thread = Arc::new(AtomicBool::new(false));
        let done = done_for_thread.clone();
        let stderr_thread = match std::thread::Builder::new()
            .name(format!("mcp-stderr-{}", config.name))
            .spawn(move || {
                use std::io::{BufRead, BufReader};
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if let Ok(mut buf) = log_for_thread.lock() {
                        buf.push(redact_line(&line, &redactions_for_thread));
                        const CAP: usize = 200;
                        if buf.len() > CAP {
                            let overflow = buf.len() - CAP;
                            buf.drain(0..overflow);
                        }
                    }
                }
                done.store(true, Ordering::Release);
            }) {
            Ok(thread) => thread,
            Err(error) => {
                kill_process_tree(&mut process);
                wait_for_child(&mut process, Duration::from_secs(2));
                return Err(format!("Failed to monitor MCP server stderr: {}", error));
            }
        };

        Ok(Self {
            process: Some(process),
            stdin: std::sync::Arc::new(Mutex::new(stdin)),
            stdout: std::sync::Arc::new(Mutex::new(BufReader::new(stdout))),
            stderr_log,
            redactions,
            stderr_thread: Some(stderr_thread),
            stderr_done: done_for_thread,
        })
    }

    /// Take a snapshot of captured stderr lines (M0 per-server diagnostics).
    pub fn take_stderr_log(&self) -> Vec<String> {
        self.stderr_log
            .lock()
            .map(|b| b.clone())
            .unwrap_or_default()
    }

    /// Clear captured stderr lines (call after surfacing them so the UI doesn't
    /// accumulate stale diagnostics across restarts).
    pub fn clear_stderr_log(&self) {
        if let Ok(mut buf) = self.stderr_log.lock() {
            buf.clear();
        }
    }

    fn redact_error(&self, error: &str) -> String {
        redact_text(error, &self.redactions)
    }

    fn try_spawn_command(
        config: &McpServerConfig,
        workspace_root: &Path,
        use_shell: bool,
    ) -> std::io::Result<(Child, Vec<String>)> {
        let (program, args) = if use_shell {
            let mut args = vec!["/c".to_string(), config.command.clone()];
            args.extend(config.args.iter().cloned());
            ("cmd.exe".to_string(), args)
        } else {
            (config.command.clone(), config.args.clone())
        };
        let wrapped = crate::sandbox::wrap_child_command(&program, &args, workspace_root)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::PermissionDenied, error))?;
        let mut cmd = Command::new(&wrapped.program);
        cmd.args(&wrapped.args).current_dir(workspace_root);

        let redactions = configure_command_environment(&mut cmd, config)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidInput, error))?;

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // M0: capture stderr into a per-server log buffer instead of
            // inheriting it (inherited output is invisible to the UI and
            // impossible to surface for diagnostics).
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            unsafe {
                cmd.pre_exec(|| {
                    extern "C" {
                        fn setpgid(pid: i32, pgid: i32) -> i32;
                    }
                    if setpgid(0, 0) == -1 {
                        Err(std::io::Error::last_os_error())
                    } else {
                        Ok(())
                    }
                });
            }
        }

        cmd.spawn().map(|child| (child, redactions))
    }

    pub async fn send_async(&self, request_json: String) -> Result<JsonRpcResponse, String> {
        let stdin_arc = self.stdin.clone();
        let stdout_arc = self.stdout.clone();

        tokio::task::spawn_blocking(move || {
            // Write
            {
                let mut stdin = stdin_arc.lock().map_err(|e| format!("Lock error: {}", e))?;
                use std::io::Write;
                writeln!(stdin, "{}", request_json)
                    .map_err(|e| format!("Failed to write to MCP server stdin: {}", e))?;
                stdin
                    .flush()
                    .map_err(|e| format!("Failed to flush MCP server stdin: {}", e))?;
            }

            // Read a bounded newline-delimited or Content-Length-framed response.
            let mut stdout = stdout_arc
                .lock()
                .map_err(|e| format!("Lock error: {}", e))?;
            read_response(&mut *stdout)
        })
        .await
        .map_err(|e| format!("spawn_blocking error: {}", e))?
    }

    pub async fn send_raw_async(&self, json: String) -> Result<(), String> {
        let stdin_arc = self.stdin.clone();
        tokio::task::spawn_blocking(move || {
            let mut stdin = stdin_arc.lock().map_err(|e| format!("Lock error: {}", e))?;
            use std::io::Write;
            writeln!(stdin, "{}", json)
                .map_err(|e| format!("Failed to write to MCP server stdin: {}", e))?;
            stdin
                .flush()
                .map_err(|e| format!("Failed to flush MCP server stdin: {}", e))
        })
        .await
        .map_err(|e| format!("spawn_blocking error: {}", e))?
    }

    fn shutdown(&mut self) {
        if let Some(mut process) = self.process.take() {
            kill_process_tree(&mut process);
            wait_for_child(&mut process, Duration::from_secs(2));
        }
        if let Some(thread) = self.stderr_thread.take() {
            let deadline = std::time::Instant::now() + Duration::from_millis(500);
            while !self.stderr_done.load(Ordering::Acquire) && std::time::Instant::now() < deadline
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            // A descendant that retained stderr must not make shutdown hang.
            // Dropping the handle detaches the bounded-cleanup reader; it will
            // exit once its inherited pipe is closed.
            if self.stderr_done.load(Ordering::Acquire) {
                let _ = thread.join();
            }
        }
    }

    /// Returns true if the underlying child process is still running.
    fn is_process_running(&mut self) -> bool {
        if let Some(process) = self.process.as_mut() {
            matches!(process.try_wait(), Ok(None))
        } else {
            false
        }
    }

    /// Create a transport around an already-spawned child. Test-only.
    #[cfg(test)]
    pub(crate) fn from_child(mut process: Child) -> Result<Self, String> {
        let stdin = process
            .stdin
            .take()
            .ok_or_else(|| "child has no stdin".to_string())?;
        let stdout = process
            .stdout
            .take()
            .ok_or_else(|| "child has no stdout".to_string())?;
        Ok(Self {
            process: Some(process),
            stdin: std::sync::Arc::new(Mutex::new(stdin)),
            stdout: std::sync::Arc::new(Mutex::new(BufReader::new(stdout))),
            stderr_log: std::sync::Arc::new(Mutex::new(Vec::new())),
            redactions: Vec::new(),
            stderr_thread: None,
            stderr_done: Arc::new(AtomicBool::new(true)),
        })
    }
}

impl Drop for StdioTransport {
    fn drop(&mut self) {
        self.shutdown();
    }
}

// ─── SSE Transport ───

fn parse_json_rpc_value(
    value: serde_json::Value,
    expected_id: Option<u64>,
) -> Result<Option<JsonRpcResponse>, String> {
    if let serde_json::Value::Array(values) = value {
        for value in values {
            if let Some(response) = parse_json_rpc_value(value, expected_id)? {
                return Ok(Some(response));
            }
        }
        return Ok(None);
    }

    if !value.is_object() {
        return Err("MCP response is not a JSON-RPC object or batch".to_string());
    }

    // A Streamable HTTP SSE stream may carry server requests or notifications
    // before the response to the client's request. They are not the response
    // this transport is waiting for, so leave them for a future server-message
    // channel rather than treating them as malformed responses.
    if value.get("method").is_some() {
        return Ok(None);
    }

    let response: JsonRpcResponse = serde_json::from_value(value)
        .map_err(|error| format!("Failed to parse MCP JSON-RPC response: {}", error))?;
    if expected_id.is_some_and(|id| response.id != id) {
        return Ok(None);
    }
    Ok(Some(response))
}

fn parse_sse_event(
    event: &str,
    expected_id: Option<u64>,
    saw_event: &mut bool,
) -> Result<Option<JsonRpcResponse>, String> {
    let mut data = Vec::new();
    for line in event.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.starts_with(':') || line.starts_with("event:") || line.starts_with("id:") {
            continue;
        }
        if let Some(value) = line.strip_prefix("data:") {
            data.push(value.strip_prefix(' ').unwrap_or(value).to_string());
        }
    }
    if data.is_empty() {
        return Ok(None);
    }
    let payload = data.join("\n");
    if payload.trim().is_empty() || payload.trim() == "[DONE]" {
        return Ok(None);
    }
    *saw_event = true;
    let value: serde_json::Value = serde_json::from_str(payload.trim())
        .map_err(|error| format!("Failed to parse MCP SSE data: {}", error))?;
    parse_json_rpc_value(value, expected_id)
}

fn parse_sse_response(
    body: &[u8],
    expected_id: Option<u64>,
) -> Result<Option<JsonRpcResponse>, String> {
    let text =
        std::str::from_utf8(body).map_err(|_| "MCP SSE response is not valid UTF-8".to_string())?;
    let mut saw_event = false;
    let mut event = String::new();

    for line in text.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.is_empty() {
            if let Some(response) = parse_sse_event(&event, expected_id, &mut saw_event)? {
                return Ok(Some(response));
            }
            event.clear();
            continue;
        }
        event.push_str(line);
        event.push('\n');
    }

    if let Some(response) = parse_sse_event(&event, expected_id, &mut saw_event)? {
        return Ok(Some(response));
    }
    if saw_event {
        if expected_id.is_none() {
            // Notifications are acknowledged with 202/empty in the normal
            // case, but a server may return an SSE stream containing only
            // notifications. There is no response to select for this call.
            Ok(None)
        } else {
            Err("MCP SSE response did not contain a JSON-RPC response".to_string())
        }
    } else {
        Err("MCP SSE response did not contain an event".to_string())
    }
}

fn parse_http_body(
    content_type: Option<&str>,
    body: &[u8],
    expected_id: Option<u64>,
) -> Result<Option<JsonRpcResponse>, String> {
    if body.is_empty() {
        return Ok(None);
    }
    let content_type = content_type.unwrap_or("").to_ascii_lowercase();
    if content_type.contains("text/event-stream") {
        return parse_sse_response(body, expected_id);
    }

    match serde_json::from_slice::<serde_json::Value>(body) {
        Ok(value) => parse_json_rpc_value(value, expected_id),
        Err(json_error) => parse_sse_response(body, expected_id).map_err(|sse_error| {
            format!("Failed to parse MCP response as JSON ({json_error}) or SSE ({sse_error})")
        }),
    }
}

fn bounded_http_body(response: &reqwest::Response) -> Result<(), String> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_FRAME_SIZE as u64)
    {
        return Err(format!(
            "MCP HTTP response exceeds the maximum size of {} bytes",
            MAX_FRAME_SIZE
        ));
    }
    Ok(())
}

async fn response_bytes(response: reqwest::Response) -> Result<Vec<u8>, String> {
    use futures_util::StreamExt;

    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|error| format!("Failed to read MCP HTTP response: {}", error))?;
        if body.len().saturating_add(chunk.len()) > MAX_FRAME_SIZE {
            return Err(format!(
                "MCP HTTP response exceeds the maximum size of {} bytes",
                MAX_FRAME_SIZE
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn describe_http_error(status: reqwest::StatusCode, body: &[u8]) -> String {
    let body = String::from_utf8_lossy(body);
    let body = body.trim();
    let body = if body.chars().count() > 4096 {
        body.chars().take(4096).collect::<String>()
    } else {
        body.to_string()
    };
    if body.is_empty() {
        format!("MCP HTTP server returned HTTP {}", status.as_u16())
    } else {
        format!(
            "MCP HTTP server returned HTTP {}: {}",
            status.as_u16(),
            body
        )
    }
}

pub struct SseTransport {
    client: reqwest::Client,
    session_url: String,
}

impl SseTransport {
    fn new(config: &McpServerConfig) -> Result<Self, String> {
        if config.url.is_empty() {
            return Err("SSE transport requires a 'url' in config".to_string());
        }
        // Enforced egress guard — fail before any SSE traffic is emitted.
        crate::egress::ensure_egress_allowed(&config.url).map_err(|e| e.to_string())?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .redirect(crate::egress::egress_checked_redirect_policy())
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
        Ok(Self {
            client,
            session_url: config.url.clone(),
        })
    }

    #[allow(dead_code)]
    pub async fn connect(config: &McpServerConfig) -> Result<Self, String> {
        if config.url.is_empty() {
            return Err("SSE transport requires a 'url' in config".to_string());
        }
        crate::egress::ensure_egress_allowed(&config.url).map_err(|e| e.to_string())?;

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .redirect(crate::egress::egress_checked_redirect_policy())
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

        let base_url = config.url.trim_end_matches('/');
        let sse_url = format!("{}/sse", base_url);
        crate::egress::ensure_egress_allowed(&sse_url).map_err(|e| e.to_string())?;

        let response = client
            .get(&sse_url)
            .header("Accept", "text/event-stream")
            .send()
            .await
            .map_err(|e| format!("SSE connect failed: {}", e))?;

        if !response.status().is_success() {
            return Err(format!("SSE endpoint returned HTTP {}", response.status()));
        }

        let body = response
            .text()
            .await
            .map_err(|e| format!("Failed to read SSE stream: {}", e))?;

        let mut session_url = String::new();
        let mut event_type = String::new();

        for line in body.lines() {
            if line.starts_with("event:") {
                event_type = line["event:".len()..].trim().to_string();
            } else if line.starts_with("data:") && event_type == "endpoint" {
                let endpoint = line["data:".len()..].trim();
                if endpoint.starts_with("http://") || endpoint.starts_with("https://") {
                    session_url = endpoint.to_string();
                } else {
                    session_url = format!("{}{}", base_url, endpoint);
                }
                break;
            }
        }

        if session_url.is_empty() {
            session_url = base_url.to_string();
        }
        // The server-supplied endpoint (or the fallback) is where every
        // subsequent request goes — gate it to prevent an allowlist bypass.
        crate::egress::ensure_egress_allowed(&session_url).map_err(|e| e.to_string())?;

        Ok(Self {
            client,
            session_url,
        })
    }

    async fn send(&mut self, request: JsonRpcRequest) -> Result<JsonRpcResponse, String> {
        let json = serde_json::to_value(&request)
            .map_err(|e| format!("Failed to serialize request: {}", e))?;

        let response = self
            .client
            .post(&self.session_url)
            .header("Accept", "application/json, text/event-stream")
            .json(&json)
            .send()
            .await
            .map_err(|e| format!("SSE request failed: {}", e))?;

        let status = response.status();
        bounded_http_body(&response)?;
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let body = response_bytes(response).await?;
        if !status.is_success() {
            return Err(describe_http_error(status, &body));
        }
        parse_http_body(content_type.as_deref(), &body, Some(request.id))?
            .ok_or_else(|| "SSE server returned an empty response to a request".to_string())
    }

    async fn send_raw(&mut self, json: String) -> Result<(), String> {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&json) {
            let response = self
                .client
                .post(&self.session_url)
                .header("Accept", "application/json, text/event-stream")
                .json(&val)
                .send()
                .await
                .map_err(|e| format!("SSE notification failed: {}", e))?;
            bounded_http_body(&response)?;
            let status = response.status();
            let body = response_bytes(response).await?;
            if !status.is_success() {
                return Err(describe_http_error(status, &body));
            }
        } else {
            let response = self
                .client
                .post(&self.session_url)
                .header("Accept", "application/json, text/event-stream")
                .body(json)
                .send()
                .await
                .map_err(|e| format!("SSE notification failed: {}", e))?;
            bounded_http_body(&response)?;
            let status = response.status();
            let body = response_bytes(response).await?;
            if !status.is_success() {
                return Err(describe_http_error(status, &body));
            }
        }
        Ok(())
    }

    async fn shutdown(&mut self) {}
}

// ─── Streamable HTTP Transport ───

/// MCP's Streamable HTTP transport is deliberately separate from the legacy
/// SSE transport. It uses one POST endpoint, negotiates JSON or SSE per
/// response, and carries the server-issued session id on every request.
pub struct StreamableHttpTransport {
    client: reqwest::Client,
    endpoint: String,
    session_id: Option<String>,
    initialize_payload: Option<serde_json::Value>,
}

struct HttpResponseBody {
    status: reqwest::StatusCode,
    content_type: Option<String>,
    body: Vec<u8>,
}

fn valid_session_id(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

impl StreamableHttpTransport {
    fn new(config: &McpServerConfig) -> Result<Self, String> {
        if config.url.trim().is_empty() {
            return Err("HTTP transport requires a 'url' in config".to_string());
        }
        let url = reqwest::Url::parse(&config.url)
            .map_err(|error| format!("Invalid MCP HTTP URL: {}", error))?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err("MCP HTTP URL must use http or https".to_string());
        }
        // Enforced egress guard — fail before any MCP HTTP traffic is emitted.
        crate::egress::ensure_egress_allowed(&config.url).map_err(|e| e.to_string())?;
        let client = reqwest::Client::builder()
            .timeout(DEFAULT_REQUEST_TIMEOUT)
            .redirect(crate::egress::egress_checked_redirect_policy())
            .build()
            .map_err(|error| format!("Failed to create HTTP client: {}", error))?;
        Ok(Self {
            client,
            endpoint: config.url.clone(),
            session_id: None,
            initialize_payload: None,
        })
    }

    async fn post_json_once(
        &mut self,
        payload: serde_json::Value,
    ) -> Result<HttpResponseBody, String> {
        let mut request = self
            .client
            .post(&self.endpoint)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .json(&payload);
        if let Some(session_id) = self.session_id.as_deref() {
            request = request.header("Mcp-Session-Id", session_id);
        }

        let response = request
            .send()
            .await
            .map_err(|error| format!("MCP HTTP request failed: {}", error))?;
        let status = response.status();
        bounded_http_body(&response)?;
        if let Some(session_id) = response
            .headers()
            .get("Mcp-Session-Id")
            .and_then(|value| value.to_str().ok())
            .filter(|value| valid_session_id(value))
        {
            self.session_id = Some(session_id.to_string());
        } else if response.headers().get("Mcp-Session-Id").is_some() {
            return Err("MCP server returned an invalid Mcp-Session-Id header".to_string());
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let body = response_bytes(response).await?;
        Ok(HttpResponseBody {
            status,
            content_type,
            body,
        })
    }

    fn finish_response(
        response: HttpResponseBody,
        expected_id: Option<u64>,
    ) -> Result<Option<JsonRpcResponse>, String> {
        if !response.status.is_success() {
            return Err(describe_http_error(response.status, &response.body));
        }
        parse_http_body(
            response.content_type.as_deref(),
            &response.body,
            expected_id,
        )
    }

    async fn reinitialize_session(&mut self) -> Result<(), String> {
        let mut payload = self
            .initialize_payload
            .clone()
            .ok_or_else(|| "MCP HTTP session expired before initialization".to_string())?;
        let id = next_id();
        payload["id"] = serde_json::json!(id);
        self.session_id = None;

        let response = self.post_json_once(payload).await?;
        let status = response.status;
        let parsed = Self::finish_response(response, Some(id))?
            .ok_or_else(|| "MCP HTTP server returned an empty initialize response".to_string())?;
        if let Some(error) = parsed.error {
            return Err(format!(
                "MCP initialize error: {} (code {})",
                error.message, error.code
            ));
        }
        if !status.is_success() {
            return Err("MCP HTTP session reinitialization failed".to_string());
        }

        let notification = serde_json::json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        let response = self.post_json_once(notification).await?;
        if !response.status.is_success() {
            return Err(describe_http_error(response.status, &response.body));
        }
        Ok(())
    }

    async fn post_json(
        &mut self,
        payload: serde_json::Value,
        expected_id: Option<u64>,
    ) -> Result<Option<JsonRpcResponse>, String> {
        let had_session = self.session_id.is_some();
        let response = self.post_json_once(payload.clone()).await?;
        if response.status == reqwest::StatusCode::NOT_FOUND
            && had_session
            && self.initialize_payload.is_some()
        {
            // The MCP spec requires a client to create a fresh session after a
            // 404 for a request carrying the old session id, then retry the
            // original message with the new id.
            self.session_id = None;
            self.reinitialize_session().await?;
            return Self::finish_response(self.post_json_once(payload).await?, expected_id);
        }
        Self::finish_response(response, expected_id)
    }

    async fn send(&mut self, request: JsonRpcRequest) -> Result<JsonRpcResponse, String> {
        let payload = serde_json::to_value(&request)
            .map_err(|error| format!("Failed to serialize request: {}", error))?;
        if request.method == "initialize" {
            // Initialization starts a new session and must not carry a stale
            // session header. Keep the request body so a later 404 can recover.
            self.session_id = None;
            self.initialize_payload = Some(payload.clone());
        }
        self.post_json(payload, Some(request.id))
            .await?
            .ok_or_else(|| "MCP HTTP server returned an empty response to a request".to_string())
    }

    async fn send_raw(&mut self, json: String) -> Result<(), String> {
        let payload = serde_json::from_str::<serde_json::Value>(&json)
            .map_err(|error| format!("Failed to serialize MCP notification: {}", error))?;
        // Notifications normally receive 202/empty, but accepting a response
        // keeps this compatible with servers that acknowledge notifications.
        let _ = self.post_json(payload, None).await?;
        Ok(())
    }

    async fn shutdown(&mut self) {
        let Some(session_id) = self.session_id.take() else {
            self.initialize_payload = None;
            return;
        };
        self.initialize_payload = None;
        let close = self
            .client
            .delete(&self.endpoint)
            .header("Mcp-Session-Id", session_id)
            .send();
        let _ = tokio::time::timeout(Duration::from_secs(2), close).await;
    }
}

fn with_stderr(error: String, stderr: &[String]) -> String {
    if stderr.is_empty() {
        error
    } else {
        format!("{}\nMCP server stderr:\n{}", error, stderr.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::Cursor;
    use std::process::{Command, Stdio};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    fn response_json() -> String {
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": { "ok": true }
        })
        .to_string()
    }

    #[test]
    fn stdio_connect_requires_a_workspace_sandbox() {
        let config = McpServerConfig {
            name: "test".to_string(),
            transport: "stdio".to_string(),
            command: "sh".to_string(),
            args: Vec::new(),
            url: String::new(),
            env: std::collections::HashMap::new(),
            marketplace_id: None,
            ..Default::default()
        };
        let error = match McpTransport::connect(&config) {
            Ok(_) => panic!("stdio transport connected without a workspace"),
            Err(error) => error,
        };
        assert!(error.contains("active workspace sandbox"));
    }

    #[test]
    fn oversized_content_length_is_rejected_before_allocation() {
        let input = format!("Content-Length: {}\r\n\r\n", MAX_FRAME_SIZE + 1);
        let error = read_response(&mut Cursor::new(input.into_bytes())).unwrap_err();
        assert!(error.contains("maximum size"), "unexpected error: {error}");
    }

    #[test]
    fn unterminated_response_line_is_bounded() {
        let input = vec![b'x'; MAX_FRAME_SIZE + 1];
        let error = read_response(&mut Cursor::new(input)).unwrap_err();
        assert!(error.contains("maximum size"), "unexpected error: {error}");
    }

    #[test]
    fn content_length_response_consumes_headers_and_body() {
        let body = response_json();
        let input = format!(
            "Content-Length: {}\r\nContent-Type: application/json\r\n\r\n{}",
            body.len(),
            body
        );
        let response = read_response(&mut Cursor::new(input.into_bytes())).unwrap();
        assert_eq!(response.id, 1);
        assert_eq!(response.result.unwrap()["ok"], true);
    }

    #[test]
    fn streamable_http_json_batch_selects_the_requested_response() {
        let body = serde_json::json!([
            { "jsonrpc": "2.0", "method": "notifications/progress", "params": {} },
            { "jsonrpc": "2.0", "id": 7, "result": { "selected": true } },
            { "jsonrpc": "2.0", "id": 8, "result": { "selected": false } }
        ])
        .to_string();

        let response = parse_http_body(Some("application/json"), body.as_bytes(), Some(7))
            .unwrap()
            .expect("matching response");
        assert_eq!(response.id, 7);
        assert_eq!(response.result.unwrap()["selected"], true);
    }

    #[test]
    fn streamable_http_sse_skips_server_messages_before_response() {
        let body = concat!(
            "event: message\n",
            "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\",\"params\":{}}\n\n",
            "event: message\n",
            "data: {\"jsonrpc\":\"2.0\",\"id\":9,\"result\":{\"ok\":true}}\n\n"
        );
        let response = parse_http_body(Some("text/event-stream"), body.as_bytes(), Some(9))
            .unwrap()
            .expect("matching SSE response");
        assert_eq!(response.id, 9);
        assert_eq!(response.result.unwrap()["ok"], true);
    }

    #[test]
    fn streamable_http_notification_sse_without_response_is_accepted() {
        let body = concat!(
            "event: message\n",
            "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\",\"params\":{}}\n\n"
        );
        assert!(
            parse_http_body(Some("text/event-stream"), body.as_bytes(), None)
                .unwrap()
                .is_none()
        );
    }

    async fn read_http_request(
        stream: &mut TcpStream,
    ) -> (String, HashMap<String, String>, serde_json::Value) {
        let mut request = Vec::new();
        loop {
            let mut byte = [0u8; 1];
            stream.read_exact(&mut byte).await.unwrap();
            request.push(byte[0]);
            assert!(request.len() <= 128 * 1024, "request headers are too large");
            if request.ends_with(b"\r\n\r\n") {
                break;
            }
        }
        let header_text = String::from_utf8(request).unwrap();
        let mut lines = header_text.split("\r\n");
        let method = lines.next().unwrap().to_string();
        let mut headers = HashMap::new();
        for line in lines.filter(|line| !line.is_empty()) {
            let (name, value) = line.split_once(':').unwrap();
            headers.insert(name.to_ascii_lowercase(), value.trim().to_string());
        }
        let content_length = headers
            .get("content-length")
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(0);
        let mut body = vec![0u8; content_length];
        if content_length > 0 {
            stream.read_exact(&mut body).await.unwrap();
        }
        let payload = if body.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_slice(&body).unwrap()
        };
        (method, headers, payload)
    }

    async fn write_http_response(
        stream: &mut TcpStream,
        status: &str,
        content_type: Option<&str>,
        session_id: Option<&str>,
        body: &[u8],
    ) {
        let mut response = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        if let Some(content_type) = content_type {
            response.push_str(&format!("Content-Type: {content_type}\r\n"));
        }
        if let Some(session_id) = session_id {
            response.push_str(&format!("Mcp-Session-Id: {session_id}\r\n"));
        }
        response.push_str("\r\n");
        stream.write_all(response.as_bytes()).await.unwrap();
        stream.write_all(body).await.unwrap();
    }

    #[tokio::test]
    async fn streamable_http_performs_post_negotiation_and_session_lifecycle() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let requests_for_server = requests.clone();
        let server = tokio::spawn(async move {
            for request_number in 0..4 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let (request_line, headers, payload) = read_http_request(&mut stream).await;
                requests_for_server.lock().unwrap().push((
                    request_line.clone(),
                    headers.clone(),
                    payload.clone(),
                ));

                match request_number {
                    0 => {
                        assert!(request_line.starts_with("POST "));
                        assert_eq!(
                            headers.get("accept").unwrap(),
                            "application/json, text/event-stream"
                        );
                        assert_eq!(headers.get("content-type").unwrap(), "application/json");
                        assert!(!headers.contains_key("mcp-session-id"));
                        let body = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": payload["id"],
                            "result": { "protocolVersion": "2025-03-26" }
                        });
                        let body = body.to_string();
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            Some("application/json"),
                            Some("session-1"),
                            body.as_bytes(),
                        )
                        .await;
                    }
                    1 => {
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-1");
                        assert_eq!(payload["method"], "notifications/initialized");
                        write_http_response(&mut stream, "202 Accepted", None, None, b"").await;
                    }
                    2 => {
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-1");
                        let body = format!(
                            "event: message\n\
data: {{\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}}\n\n\
event: message\n\
data: {{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"ok\":true}}}}\n\n",
                            payload["id"]
                        );
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            Some("text/event-stream"),
                            None,
                            body.as_bytes(),
                        )
                        .await;
                    }
                    3 => {
                        assert!(request_line.starts_with("DELETE "));
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-1");
                        write_http_response(&mut stream, "202 Accepted", None, None, b"").await;
                    }
                    _ => unreachable!(),
                }
            }
        });

        let config = McpServerConfig {
            name: "http-test".to_string(),
            transport: "http".to_string(),
            command: String::new(),
            args: Vec::new(),
            url: format!("http://{address}/mcp"),
            env: HashMap::new(),
            marketplace_id: None,
            ..Default::default()
        };
        let mut transport = StreamableHttpTransport::new(&config).unwrap();
        let initialized = transport
            .send(JsonRpcRequest::new(
                1,
                "initialize",
                Some(serde_json::json!({})),
            ))
            .await
            .unwrap();
        assert_eq!(initialized.id, 1);
        transport
            .send_raw(
                serde_json::to_string(&crate::mcp::protocol::JsonRpcNotification::initialized())
                    .unwrap(),
            )
            .await
            .unwrap();
        let response = transport
            .send(JsonRpcRequest::new(2, "tools/list", None))
            .await
            .unwrap();
        assert_eq!(response.id, 2);
        assert_eq!(response.result.unwrap()["ok"], true);
        transport.shutdown().await;
        server.await.unwrap();
        assert_eq!(requests.lock().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn streamable_http_reinitializes_after_session_expiry() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for request_number in 0..6 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let (request_line, headers, payload) = read_http_request(&mut stream).await;
                match request_number {
                    0 => {
                        assert!(request_line.starts_with("POST "));
                        assert!(!headers.contains_key("mcp-session-id"));
                        let body = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": payload["id"],
                            "result": {}
                        });
                        let body = body.to_string();
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            Some("application/json"),
                            Some("session-old"),
                            body.as_bytes(),
                        )
                        .await;
                    }
                    1 => {
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-old");
                        write_http_response(&mut stream, "404 Not Found", None, None, b"").await;
                    }
                    2 => {
                        assert!(request_line.starts_with("POST "));
                        assert!(!headers.contains_key("mcp-session-id"));
                        assert_eq!(payload["method"], "initialize");
                        let body = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": payload["id"],
                            "result": {}
                        });
                        let body = body.to_string();
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            Some("application/json"),
                            Some("session-new"),
                            body.as_bytes(),
                        )
                        .await;
                    }
                    3 => {
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-new");
                        assert_eq!(payload["method"], "notifications/initialized");
                        write_http_response(&mut stream, "202 Accepted", None, None, b"").await;
                    }
                    4 => {
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-new");
                        let body = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": payload["id"],
                            "result": { "recovered": true }
                        });
                        let body = body.to_string();
                        write_http_response(
                            &mut stream,
                            "200 OK",
                            Some("application/json"),
                            None,
                            body.as_bytes(),
                        )
                        .await;
                    }
                    5 => {
                        assert!(request_line.starts_with("DELETE "));
                        assert_eq!(headers.get("mcp-session-id").unwrap(), "session-new");
                        write_http_response(&mut stream, "202 Accepted", None, None, b"").await;
                    }
                    _ => unreachable!(),
                }
            }
        });

        let config = McpServerConfig {
            name: "http-recovery".to_string(),
            transport: "http".to_string(),
            command: String::new(),
            args: Vec::new(),
            url: format!("http://{address}/mcp"),
            env: HashMap::new(),
            marketplace_id: None,
            ..Default::default()
        };
        let mut transport = StreamableHttpTransport::new(&config).unwrap();
        transport
            .send(JsonRpcRequest::new(10, "initialize", None))
            .await
            .unwrap();
        let recovered = transport
            .send(JsonRpcRequest::new(11, "tools/list", None))
            .await
            .unwrap();
        assert_eq!(recovered.id, 11);
        assert_eq!(recovered.result.unwrap()["recovered"], true);
        transport.shutdown().await;
        server.await.unwrap();
    }

    #[test]
    fn session_ids_are_restricted_to_visible_ascii() {
        assert!(valid_session_id("session-123"));
        assert!(!valid_session_id(""));
        assert!(!valid_session_id("session\n123"));
        assert!(!valid_session_id("session\u{00e9}"));
    }

    #[test]
    fn resolved_environment_values_are_redacted_from_errors_and_logs() {
        let secret = "configured-secret";
        assert_eq!(
            redact_line(&format!("token={secret}"), &[secret.to_string()]),
            "token=<REDACTED>"
        );
        let multiline = "line-one\nline-two";
        assert_eq!(
            redact_line("line-one", &[multiline.to_string()]),
            "<REDACTED>"
        );
    }

    #[cfg(unix)]
    #[test]
    fn child_environment_isolated_and_configured_values_are_explicit() {
        let mut env = std::collections::HashMap::new();
        env.insert(
            "MCP_CONFIGURED_VALUE".to_string(),
            "configured-secret".to_string(),
        );
        let config = McpServerConfig {
            name: "env-test".to_string(),
            transport: "stdio".to_string(),
            command: "sh".to_string(),
            args: Vec::new(),
            url: String::new(),
            env,
            marketplace_id: None,
            ..Default::default()
        };
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg("env")
            .env("OPENLLM_MCP_INHERITED_SECRET", "must-not-inherit");
        configure_command_environment(&mut command, &config).unwrap();
        let output = command.output().expect("run isolated env probe");
        assert!(output.status.success());
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("MCP_CONFIGURED_VALUE=configured-secret"));
        assert!(!stdout.contains("OPENLLM_MCP_INHERITED_SECRET"));
        assert!(stdout.lines().any(|line| line.starts_with("PATH=")));
    }

    #[test]
    fn invalid_encrypted_env_aborts_before_child_launch() {
        let mut env = std::collections::HashMap::new();
        env.insert(
            "MCP_TOKEN".to_string(),
            format!(
                "{}not-valid-ciphertext",
                crate::secret_vault::ENCRYPTED_PREFIX
            ),
        );
        let config = McpServerConfig {
            name: "vault-test".to_string(),
            transport: "stdio".to_string(),
            command: "sh".to_string(),
            args: Vec::new(),
            url: String::new(),
            env,
            marketplace_id: None,
            ..Default::default()
        };
        let mut command = Command::new("sh");
        let error = configure_command_environment(&mut command, &config).unwrap_err();
        assert!(error.contains("Refusing to launch MCP server"));
        assert!(error.contains("MCP_TOKEN"));
    }

    /// A mock MCP server that never responds. Verifies that send_request times
    /// out and kills the child instead of hanging.
    #[tokio::test]
    #[ignore = "environment-dependent: 300ms stdio timeout is flaky on shared CI hosts; run explicitly with --ignored"]
    async fn mcp_transport_timeout() {
        #[cfg(unix)]
        let mut child = Command::new("sleep")
            .arg("3600")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn mock server");
        #[cfg(windows)]
        let mut child = Command::new("cmd.exe")
            .arg("/C")
            .arg("timeout /t 3600 /nobreak > nul")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn mock server");

        let stdio = StdioTransport::from_child(child).expect("wrap child");
        let mut transport = McpTransport {
            inner: McpTransportInner::Stdio(stdio),
            request_timeout: Duration::from_millis(300),
        };

        let start = std::time::Instant::now();
        let result = transport.send_request("tools/list", None).await;
        let elapsed = start.elapsed();

        assert!(
            result.is_err() && result.unwrap_err().contains("timed out"),
            "expected timeout error"
        );
        assert!(
            elapsed < Duration::from_secs(3),
            "request should return quickly on timeout, got {:?}",
            elapsed
        );

        // Give the kernel a moment to reap the process after kill.
        tokio::time::sleep(Duration::from_millis(200)).await;
        match &mut transport.inner {
            McpTransportInner::Stdio(t) => {
                assert!(
                    !t.is_process_running(),
                    "mock server should be killed after timeout"
                );
            }
            _ => unreachable!(),
        }
    }
}
