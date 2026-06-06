use crate::mcp::config::McpServerConfig;
use crate::mcp::protocol::{JsonRpcRequest, JsonRpcResponse};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

fn next_id() -> u64 {
    NEXT_REQ_ID.fetch_add(1, Ordering::SeqCst)
}

/// Transport abstraction for MCP communication
pub enum McpTransport {
    Stdio(StdioTransport),
    Sse(SseTransport),
}

impl McpTransport {
    /// Connect to the MCP server based on config
    pub fn connect(config: &McpServerConfig) -> Result<Self, String> {
        match config.transport.as_str() {
            "stdio" => {
                let transport = StdioTransport::spawn(config)?;
                Ok(McpTransport::Stdio(transport))
            }
            "sse" => {
                let transport = SseTransport::connect(config)?;
                Ok(McpTransport::Sse(transport))
            }
            other => Err(format!("Unknown MCP transport: {}. Supported: stdio, sse", other)),
        }
    }

    /// Send a JSON-RPC request and await the response.
    pub async fn send_request(&mut self, method: &str, params: Option<serde_json::Value>) -> Result<JsonRpcResponse, String> {
        let id = next_id();
        let request = JsonRpcRequest::new(id, method, params);
        match self {
            McpTransport::Stdio(t) => t.send(request),
            McpTransport::Sse(t) => t.send(request).await,
        }
    }

    /// Send a raw JSON string (for notifications that expect no response).
    /// Returns Ok even if the write fails (best-effort for notifications).
    pub fn send_raw(&mut self, json: String) {
        match self {
            McpTransport::Stdio(t) => t.send_raw(json),
            McpTransport::Sse(_) => {} // SSE sends via send()
        }
    }

    /// Gracefully shut down the transport
    pub fn shutdown(&mut self) {
        match self {
            McpTransport::Stdio(t) => t.shutdown(),
            McpTransport::Sse(_) => {} // SSE handles this via drop
        }
    }
}

// ─── Stdio Transport ───

pub struct StdioTransport {
    process: Child,
    stdin: ChildStdin,
    reader: BufReader<std::process::ChildStdout>,
}

impl StdioTransport {
    fn spawn(config: &McpServerConfig) -> Result<Self, String> {
        let mut cmd = Command::new(&config.command);
        cmd.args(&config.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        for (key, val) in &config.env {
            cmd.env(key, val);
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }

        let mut process = cmd.spawn()
            .map_err(|e| format!("Failed to spawn MCP server '{}': {}. Make sure '{}' is installed and available on PATH.", config.name, e, config.command))?;

        let stdin = process.stdin.take()
            .ok_or_else(|| "Failed to capture stdin of MCP process".to_string())?;
        let stdout = process.stdout.take()
            .ok_or_else(|| "Failed to capture stdout of MCP process".to_string())?;

        Ok(Self {
            process,
            stdin,
            reader: BufReader::new(stdout),
        })
    }

    fn send(&mut self, request: JsonRpcRequest) -> Result<JsonRpcResponse, String> {
        let json = serde_json::to_string(&request)
            .map_err(|e| format!("Failed to serialize request: {}", e))?;

        // Write as newline-delimited JSON
        writeln!(self.stdin, "{}", json)
            .map_err(|e| format!("Failed to write to MCP server stdin: {}", e))?;
        self.stdin.flush()
            .map_err(|e| format!("Failed to flush MCP server stdin: {}", e))?;

        // Read response line
        let mut line = String::new();
        self.reader.read_line(&mut line)
            .map_err(|e| format!("Failed to read MCP server response: {}", e))?;

        if line.is_empty() {
            return Err("MCP server closed connection".to_string());
        }

        let response: JsonRpcResponse = serde_json::from_str(&line)
            .map_err(|e| format!("Failed to parse MCP server response '{}': {}", line.trim(), e))?;

        Ok(response)
    }

    fn send_raw(&mut self, json: String) {
        let _ = writeln!(self.stdin, "{}", json);
        let _ = self.stdin.flush();
    }

    fn shutdown(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

// ─── SSE Transport ───

pub struct SseTransport {
    config: McpServerConfig,
    session_url: String,
}

impl SseTransport {
    fn connect(config: &McpServerConfig) -> Result<Self, String> {
        if config.url.is_empty() {
            return Err("SSE transport requires a 'url' in config".to_string());
        }
        Ok(Self {
            config: config.clone(),
            session_url: config.url.clone(),
        })
    }

    async fn send(&mut self, request: JsonRpcRequest) -> Result<JsonRpcResponse, String> {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

        let json = serde_json::to_value(&request)
            .map_err(|e| format!("Failed to serialize request: {}", e))?;

        let response = client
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

        let rpc_response: JsonRpcResponse = serde_json::from_value(body)
            .map_err(|e| format!("Failed to parse JSON-RPC response: {}", e))?;

        Ok(rpc_response)
    }
}
