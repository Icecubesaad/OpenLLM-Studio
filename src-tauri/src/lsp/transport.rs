use crate::lsp::protocol::format_lsp_message;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_LSP_ID: AtomicU64 = AtomicU64::new(1);

fn next_id() -> u64 {
    NEXT_LSP_ID.fetch_add(1, Ordering::SeqCst)
}

pub fn to_file_uri(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    if normalized.contains(' ') {
        format!("file://{}", normalized.replace(' ', "%20"))
    } else {
        format!("file://{}", normalized)
    }
}

/// Framed LSP transport over stdio
pub struct LspTransport {
    process: Child,
    stdin: ChildStdin,
    reader: BufReader<std::process::ChildStdout>,
}

impl LspTransport {
    /// Spawn an LSP server process
    pub fn spawn(command: &str, args: &[String], project_root: &str) -> Result<Self, String> {
        let mut cmd = Command::new(command);
        cmd.args(args)
            .current_dir(project_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }

        let mut process = cmd.spawn()
            .map_err(|e| format!("Failed to spawn LSP server '{}': {}. Make sure it's installed and on PATH.", command, e))?;

        let stdin = process.stdin.take()
            .ok_or_else(|| "Failed to capture LSP stdin".to_string())?;

        let stdout = process.stdout.take()
            .ok_or_else(|| "Failed to capture LSP stdout".to_string())?;

        let mut transport = Self {
            process,
            stdin,
            reader: BufReader::new(stdout),
        };

        // Send initialize request
        let root_uri = to_file_uri(project_root);
        let init_params = serde_json::json!({
            "processId": null,
            "capabilities": {},
            "workspaceFolders": null,
            "rootUri": root_uri,
        });
        let init_result = transport.send_request("initialize", Some(init_params))?;
        if let Some(err) = init_result.get("error") {
            return Err(format!("LSP initialize error: {}", err));
        }

        // Send initialized notification
        transport.send_notification("initialized", None)?;

        Ok(transport)
    }

    /// Send a JSON-RPC request and wait for the matching response
    pub fn send_request(&mut self, method: &str, params: Option<Value>) -> Result<Value, String> {
        let id = next_id();
        let request = serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        let body = serde_json::to_string(&request)
            .map_err(|e| format!("Serialize error: {}", e))?;

        let framed = format_lsp_message(&body);
        self.stdin.write_all(&framed)
            .map_err(|e| format!("Write to LSP stdin failed: {}", e))?;
        self.stdin.flush()
            .map_err(|e| format!("Flush LSP stdin failed: {}", e))?;

        // Read responses until we find the matching id
        loop {
            let msg = self.read_message()?;
            let parsed: Value = serde_json::from_str(&msg.body)
                .map_err(|e| format!("Parse LSP response error: {}", e))?;

            // Check for responses with our id
            if let Some(resp_id) = parsed.get("id").and_then(|v| v.as_u64()) {
                if resp_id == id {
                    // Check for error
                    if let Some(err) = parsed.get("error") {
                        return Err(format!("LSP error: {}", err));
                    }
                    return Ok(parsed.get("result").cloned().unwrap_or(Value::Null));
                }
            }
            // Otherwise it's a notification or another response — keep reading
        }
    }

    /// Send a notification (no response expected)
    pub fn send_notification(&mut self, method: &str, params: Option<Value>) -> Result<(), String> {
        let notification = serde_json::json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });

        let body = serde_json::to_string(&notification)
            .map_err(|e| format!("Serialize error: {}", e))?;

        let framed = format_lsp_message(&body);
        self.stdin.write_all(&framed)
            .map_err(|e| format!("Write LSP notification failed: {}", e))?;
        self.stdin.flush()
            .map_err(|e| format!("Flush LSP notification failed: {}", e))?;
        Ok(())
    }

    /// Read one LSP message from stdout
    fn read_message(&mut self) -> Result<crate::lsp::protocol::LspMessage, String> {
        let mut content_length: Option<usize> = None;
        loop {
            let mut line = String::new();
            self.reader.read_line(&mut line)
                .map_err(|e| format!("Read LSP header error: {}", e))?;

            let trimmed = line.trim();
            if trimmed.is_empty() {
                break;
            }
            if let Some(val) = trimmed.strip_prefix("Content-Length: ") {
                content_length = val.trim().parse::<usize>().ok();
            }
        }

        let len = content_length
            .ok_or_else(|| "Missing Content-Length in LSP response".to_string())?;

        let mut body = vec![0u8; len];
        self.reader.read_exact(&mut body)
            .map_err(|e| format!("Read LSP body error: {}", e))?;

        let body_str = String::from_utf8(body)
            .map_err(|e| format!("Invalid UTF-8 in LSP response: {}", e))?;

        Ok(crate::lsp::protocol::LspMessage {
            content_length: len,
            body: body_str,
        })
    }

    /// Notify the server that a document was opened
    pub fn did_open(&mut self, uri: &str, language_id: &str, text: &str) -> Result<(), String> {
        let params = serde_json::json!({
            "textDocument": {
                "uri": uri,
                "languageId": language_id,
                "version": 1,
                "text": text,
            }
        });
        self.send_notification("textDocument/didOpen", Some(params))
    }

    /// Notify the server that a document was changed
    pub fn did_change(&mut self, uri: &str, version: i32, text: &str) -> Result<(), String> {
        let params = serde_json::json!({
            "textDocument": {
                "uri": uri,
                "version": version,
            },
            "contentChanges": [
                { "text": text }
            ]
        });
        self.send_notification("textDocument/didChange", Some(params))
    }

    /// Notify the server that a document was closed
    pub fn did_close(&mut self, uri: &str) -> Result<(), String> {
        let params = serde_json::json!({
            "textDocument": { "uri": uri }
        });
        self.send_notification("textDocument/didClose", Some(params))
    }

    /// Shutdown and exit
    pub fn shutdown(&mut self) {
        // Send shutdown request (fire-and-forget)
        let shutdown = serde_json::json!({
            "jsonrpc": "2.0",
            "id": next_id(),
            "method": "shutdown",
            "params": null,
        });
        let body = serde_json::to_string(&shutdown).unwrap_or_default();
        let _ = self.stdin.write_all(&format_lsp_message(&body));
        let _ = self.stdin.flush();

        // Send exit notification
        let exit = serde_json::json!({
            "jsonrpc": "2.0",
            "method": "exit",
            "params": null,
        });
        let body = serde_json::to_string(&exit).unwrap_or_default();
        let _ = self.stdin.write_all(&format_lsp_message(&body));
        let _ = self.stdin.flush();

        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}
