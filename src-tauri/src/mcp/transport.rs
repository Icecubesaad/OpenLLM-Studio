use crate::mcp::config::McpServerConfig;
use crate::mcp::protocol::{JsonRpcRequest, JsonRpcResponse};
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

fn next_id() -> u64 {
    NEXT_REQ_ID.fetch_add(1, Ordering::SeqCst)
}

const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

pub struct McpTransport {
    inner: McpTransportInner,
    request_timeout: Duration,
}

enum McpTransportInner {
    Stdio(StdioTransport),
    Sse(SseTransport),
}

impl McpTransport {
    pub fn connect(config: &McpServerConfig) -> Result<Self, String> {
        let request_timeout = DEFAULT_REQUEST_TIMEOUT;

        let inner = match config.transport.as_str() {
            "stdio" => McpTransportInner::Stdio(StdioTransport::spawn(config)?),
            "sse" => McpTransportInner::Sse(SseTransport::new(config)?),
            other => {
                return Err(format!(
                    "Unknown MCP transport: {}. Supported: stdio, sse",
                    other
                ))
            }
        };

        Ok(Self {
            inner,
            request_timeout,
        })
    }

    pub async fn send_request(&mut self, method: &str, params: Option<serde_json::Value>) -> Result<JsonRpcResponse, String> {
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
            }
        }).await;

        match result {
            Ok(response) => response,
            Err(_) => {
                // The blocking stdio read may outlive the timeout; kill the
                // transport so the request cannot stall the agent indefinitely.
                self.shutdown().await;
                Err(format!("MCP request timed out after {:?}", timeout))
            }
        }
    }

    pub async fn send_raw(&mut self, json: String) {
        match &mut self.inner {
            McpTransportInner::Stdio(t) => {
                t.send_raw_async(json).await;
            }
            McpTransportInner::Sse(t) => t.send_raw(json.clone()).await,
        }
    }

    pub async fn shutdown(&mut self) {
        match &mut self.inner {
            McpTransportInner::Stdio(t) => t.shutdown(),
            McpTransportInner::Sse(t) => t.shutdown().await,
        }
    }

    /// M0: snapshot of captured stderr from the stdio child (no-op for SSE).
    pub fn take_stderr_log(&self) -> Vec<String> {
        match &self.inner {
            McpTransportInner::Stdio(t) => t.take_stderr_log(),
            McpTransportInner::Sse(_) => Vec::new(),
        }
    }

    /// M0: clear captured stderr from the stdio child (no-op for SSE).
    pub fn clear_stderr_log(&self) {
        if let McpTransportInner::Stdio(t) = &self.inner {
            t.clear_stderr_log();
        }
    }
}

// ─── Stdio Transport ───

pub struct StdioTransport {
    process: Option<Child>,
    stdin: std::sync::Arc<Mutex<ChildStdin>>,
    stdout: std::sync::Arc<Mutex<BufReader<std::process::ChildStdout>>>,
    // M0: per-server stderr ring buffer (newest lines appended, capped).
    stderr_log: std::sync::Arc<Mutex<Vec<String>>>,
}

impl StdioTransport {
    fn spawn(config: &McpServerConfig) -> Result<Self, String> {
        // Pre-flight: check if the command exists
        if let Err(_) = which::which(&config.command) {
            if !(cfg!(target_os = "windows") && config.command == "npx") {
                let hint = match config.command.as_str() {
                    "npx" | "npm" | "node" => "Install Node.js from https://nodejs.org/.",
                    "python" | "python3" => "Install Python from https://www.python.org/downloads/.",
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

        let mut process = Self::try_spawn_command(config, false)
            .or_else(|e| {
                if cfg!(target_os = "windows") && e.kind() == std::io::ErrorKind::NotFound {
                    Self::try_spawn_command(config, true)
                } else {
                    Err(e)
                }
            })
            .map_err(|e| {
                let hint = match config.command.as_str() {
                    "npx" | "npm" | "node" => "Install Node.js from https://nodejs.org/.",
                    "python" | "python3" => "Install Python from https://www.python.org/downloads/.",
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

        let stdin = process.stdin.take()
            .ok_or_else(|| "Failed to capture stdin of MCP process".to_string())?;
        let stdout = process.stdout.take()
            .ok_or_else(|| "Failed to capture stdout of MCP process".to_string())?;
        let stderr = process.stderr.take()
            .ok_or_else(|| "Failed to capture stderr of MCP process".to_string())?;

        // M0: drain stderr into a bounded ring buffer on a dedicated thread so
        // the transport read loop stays responsive.
        let stderr_log: std::sync::Arc<Mutex<Vec<String>>> = std::sync::Arc::new(Mutex::new(Vec::new()));
        let log_for_thread = stderr_log.clone();
        std::thread::spawn(move || {
            use std::io::{BufRead, BufReader};
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut buf) = log_for_thread.lock() {
                    buf.push(line);
                    const CAP: usize = 200;
                    if buf.len() > CAP {
                        let overflow = buf.len() - CAP;
                        buf.drain(0..overflow);
                    }
                }
            }
        });

        Ok(Self {
            process: Some(process),
            stdin: std::sync::Arc::new(Mutex::new(stdin)),
            stdout: std::sync::Arc::new(Mutex::new(BufReader::new(stdout))),
            stderr_log,
        })
    }

    /// Take a snapshot of captured stderr lines (M0 per-server diagnostics).
    pub fn take_stderr_log(&self) -> Vec<String> {
        self.stderr_log.lock().map(|b| b.clone()).unwrap_or_default()
    }

    /// Clear captured stderr lines (call after surfacing them so the UI doesn't
    /// accumulate stale diagnostics across restarts).
    pub fn clear_stderr_log(&self) {
        if let Ok(mut buf) = self.stderr_log.lock() {
            buf.clear();
        }
    }

    fn try_spawn_command(config: &McpServerConfig, use_shell: bool) -> std::io::Result<Child> {
        let mut cmd: Command;
        if use_shell {
            cmd = Command::new("cmd.exe");
            cmd.arg("/c");
            cmd.arg(&config.command);
            cmd.args(&config.args);
        } else {
            cmd = Command::new(&config.command);
            cmd.args(&config.args);
        }

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // M0: capture stderr into a per-server log buffer instead of
            // inheriting it (inherited output is invisible to the UI and
            // impossible to surface for diagnostics).
            .stderr(Stdio::piped());

        for (key, val) in &config.env {
            // M3.1: decrypt any vault-encrypted secret before passing to child.
            let resolved = crate::secret_vault::decrypt(val).unwrap_or_else(|_| val.clone());
            cmd.env(key, resolved);
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }

        cmd.spawn()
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
                stdin.flush()
                    .map_err(|e| format!("Failed to flush MCP server stdin: {}", e))?;
            }

            // Read response — robust framing (M0 hardening):
            //  - skip blank / non-JSON lines (noisy servers)
            //  - support both newline-delimited JSON and Content-Length framing
            let mut stdout = stdout_arc.lock().map_err(|e| format!("Lock error: {}", e))?;
            let mut line = String::new();
            loop {
                line.clear();
                if stdout.read_line(&mut line).map_err(|e| format!("Failed to read MCP server response: {e}"))? == 0 {
                    return Err("MCP server closed connection".to_string());
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                // Content-Length framed body follows the header line.
                if let Some(rest) = trimmed.strip_prefix("Content-Length:") {
                    let len: usize = match rest.trim().parse() {
                        Ok(n) => n,
                        Err(_) => continue, // malformed header; keep scanning
                    };
                    let mut body = vec![0u8; len];
                    if stdout.read_exact(&mut body).is_err() {
                        return Err("MCP server closed connection while reading framed body".to_string());
                    }
                    let response: JsonRpcResponse = serde_json::from_slice(&body)
                        .map_err(|e| format!("Failed to parse framed MCP response: {}", e))?;
                    return Ok(response);
                }
                // Newline-delimited JSON: parse; skip noise lines that aren't valid JSON-RPC.
                match serde_json::from_str::<JsonRpcResponse>(trimmed) {
                    Ok(response) => return Ok(response),
                    Err(_) => continue, // log-worthy noise — ignore and keep reading
                }
            }
        }).await.map_err(|e| format!("spawn_blocking error: {}", e))?
    }

    pub async fn send_raw_async(&self, json: String) {
        let stdin_arc = self.stdin.clone();
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(mut stdin) = stdin_arc.lock() {
                use std::io::Write;
                let _ = writeln!(stdin, "{}", json);
                let _ = stdin.flush();
            }
        }).await;
    }

    fn shutdown(&mut self) {
        if let Some(mut process) = self.process.take() {
            let _ = process.kill();
            let _ = process.wait();
        }
    }

    /// Returns true if the underlying child process is still running.
    #[cfg(test)]
    fn is_process_running(&mut self) -> bool {
        if let Some(process) = self.process.as_mut() {
            matches!(process.try_wait(), Ok(None))
        } else {
            false
        }
    }

    /// Create a transport around an already-spawned child. Test-only.
    #[cfg(test)]
    fn from_child(mut process: Child) -> Result<Self, String> {
        let stdin = process.stdin.take()
            .ok_or_else(|| "child has no stdin".to_string())?;
        let stdout = process.stdout.take()
            .ok_or_else(|| "child has no stdout".to_string())?;
        Ok(Self {
            process: Some(process),
            stdin: std::sync::Arc::new(Mutex::new(stdin)),
            stdout: std::sync::Arc::new(Mutex::new(BufReader::new(stdout))),
            stderr_log: std::sync::Arc::new(Mutex::new(Vec::new())),
        })
    }
}

// ─── SSE Transport ───

pub struct SseTransport {
    client: reqwest::Client,
    session_url: String,
}

impl SseTransport {
    fn new(config: &McpServerConfig) -> Result<Self, String> {
        if config.url.is_empty() {
            return Err("SSE transport requires a 'url' in config".to_string());
        }
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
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

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

        let base_url = config.url.trim_end_matches('/');
        let sse_url = format!("{}/sse", base_url);

        let response = client
            .get(&sse_url)
            .header("Accept", "text/event-stream")
            .send()
            .await
            .map_err(|e| format!("SSE connect failed: {}", e))?;

        if !response.status().is_success() {
            return Err(format!("SSE endpoint returned HTTP {}", response.status()));
        }

        let body = response.text().await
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

        Ok(Self { client, session_url })
    }

    async fn send(&mut self, request: JsonRpcRequest) -> Result<JsonRpcResponse, String> {
        let json = serde_json::to_value(&request)
            .map_err(|e| format!("Failed to serialize request: {}", e))?;

        let response = self.client
            .post(&self.session_url)
            .json(&json)
            .send()
            .await
            .map_err(|e| format!("SSE request failed: {}", e))?;

        let status = response.status();
        let body: serde_json::Value = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse SSE response: {}", e))?;

        if !status.is_success() {
            return Err(format!("SSE server returned HTTP {}: {}", status.as_u16(), body));
        }

        serde_json::from_value(body)
            .map_err(|e| format!("Failed to parse JSON-RPC response: {}", e))
    }

    async fn send_raw(&mut self, json: String) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&json) {
            let _ = self.client.post(&self.session_url).json(&val).send().await;
        } else {
            let _ = self.client.post(&self.session_url).body(json).send().await;
        }
    }

    async fn shutdown(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    /// A mock MCP server that never responds. Verifies that send_request times
    /// out and kills the child instead of hanging.
    #[tokio::test]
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

        let stdio = StdioTransport::from_child(child)
            .expect("wrap child");
        let mut transport = McpTransport {
            inner: McpTransportInner::Stdio(stdio),
            request_timeout: Duration::from_millis(300),
        };

        let start = std::time::Instant::now();
        let result = transport
            .send_request("tools/list", None)
            .await;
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
