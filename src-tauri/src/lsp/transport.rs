use crate::lsp::protocol::format_lsp_message;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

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

/// Framed LSP transport over stdio.
/// Uses synchronous std::process I/O inside spawn_blocking so that timeouts can
/// safely kill the child without the tokio::process drop issues that caused
/// SIGSEGV crashes in this codebase.
pub struct LspTransport {
    process: Child,
    stdin: Option<ChildStdin>,
    reader: Option<BufReader<std::process::ChildStdout>>,
}

impl LspTransport {
    /// Spawn an LSP server process and perform initialize/initialized handshake.
    pub async fn spawn(command: &str, args: &[String], project_root: &str) -> Result<Self, String> {
        let mut transport = tokio::task::spawn_blocking({
            let command = command.to_string();
            let args = args.to_vec();
            let project_root = project_root.to_string();
            move || spawn_sync(&command, &args, &project_root)
        })
        .await
        .map_err(|e| format!("spawn blocking task panicked: {}", e))??;

        let root_uri = to_file_uri(project_root);
        let init_params = serde_json::json!({
            "processId": null,
            "capabilities": {},
            "workspaceFolders": null,
            "rootUri": root_uri,
        });
        let init_result = tokio::time::timeout(
            Duration::from_secs(30),
            transport.send_request("initialize", Some(init_params)),
        )
        .await
        .map_err(|_| "LSP server initialize timed out after 30s".to_string())?;
        let init_value = init_result?;
        if let Some(err) = init_value.get("error") {
            return Err(format!("LSP initialize error: {}", err));
        }

        transport.send_notification("initialized", None).await?;

        Ok(transport)
    }

    /// Send a JSON-RPC request and wait for the matching response.
    pub async fn send_request(
        &mut self,
        method: &str,
        params: Option<Value>,
    ) -> Result<Value, String> {
        let method = method.to_string();
        let mut stdin = self.stdin.take().ok_or_else(|| "LSP transport stdin unavailable".to_string())?;
        let mut reader = self.reader.take().ok_or_else(|| "LSP transport reader unavailable".to_string())?;
        let method_for_timeout = method.clone();

        let request_fut = tokio::task::spawn_blocking(move || {
            let result = send_request_sync(&mut stdin, &mut reader, &method, params);
            (result, stdin, reader)
        });

        let (result, stdin, reader) = match tokio::time::timeout(Duration::from_secs(10), request_fut).await {
            Ok(Ok(res)) => res,
            Ok(Err(e)) => return Err(format!("spawn blocking task panicked: {}", e)),
            Err(_) => {
                let _ = self.process.kill();
                let _ = self.process.wait();
                return Err(format!("LSP request '{}' timed out after 10s", method_for_timeout));
            }
        };

        self.stdin = Some(stdin);
        self.reader = Some(reader);
        result
    }

    /// Send a notification (no response expected)
    pub async fn send_notification(
        &mut self,
        method: &str,
        params: Option<Value>,
    ) -> Result<(), String> {
        let method = method.to_string();
        let mut stdin = self.stdin.take().ok_or_else(|| "LSP transport stdin unavailable".to_string())?;

        let result = tokio::task::spawn_blocking(move || {
            let result = send_notification_sync(&mut stdin, &method, params);
            (result, stdin)
        })
        .await
        .map_err(|e| format!("spawn blocking task panicked: {}", e))?;

        self.stdin = Some(result.1);
        result.0
    }

    /// Notify the server that a document was opened
    pub async fn did_open(
        &mut self,
        uri: &str,
        language_id: &str,
        text: &str,
    ) -> Result<(), String> {
        let params = serde_json::json!({
            "textDocument": {
                "uri": uri,
                "languageId": language_id,
                "version": 1,
                "text": text,
            }
        });
        self.send_notification("textDocument/didOpen", Some(params)).await
    }

    /// Notify the server that a document was changed
    pub async fn did_change(
        &mut self,
        uri: &str,
        version: i32,
        text: &str,
    ) -> Result<(), String> {
        let params = serde_json::json!({
            "textDocument": {
                "uri": uri,
                "version": version,
            },
            "contentChanges": [
                { "text": text }
            ]
        });
        self.send_notification("textDocument/didChange", Some(params)).await
    }

    /// Notify the server that a document was closed
    pub async fn did_close(&mut self, uri: &str) -> Result<(), String> {
        let params = serde_json::json!({
            "textDocument": { "uri": uri }
        });
        self.send_notification("textDocument/didClose", Some(params)).await
    }

    /// Shutdown and exit
    pub fn shutdown(&mut self) {
        if let Some(stdin) = self.stdin.as_mut() {
            // Send shutdown request (fire-and-forget)
            let shutdown = serde_json::json!({
                "jsonrpc": "2.0",
                "id": next_id(),
                "method": "shutdown",
                "params": null,
            });
            let body = serde_json::to_string(&shutdown).unwrap_or_default();
            let _ = stdin.write_all(&format_lsp_message(&body));
            let _ = stdin.flush();

            // Send exit notification
            let exit = serde_json::json!({
                "jsonrpc": "2.0",
                "method": "exit",
                "params": null,
            });
            let body = serde_json::to_string(&exit).unwrap_or_default();
            let _ = stdin.write_all(&format_lsp_message(&body));
            let _ = stdin.flush();
        }

        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn spawn_sync(command: &str, args: &[String], project_root: &str) -> Result<LspTransport, String> {
    let wrapped = crate::sandbox::wrap_child_command(command, args, Path::new(project_root))?;
    let mut cmd = Command::new(&wrapped.program);
    cmd.args(&wrapped.args)
        .current_dir(project_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let mut process = cmd.spawn().map_err(|e| {
        format!(
            "Failed to spawn LSP server '{}': {}. Make sure it's installed and on PATH.",
            command, e
        )
    })?;

    let stdin = process
        .stdin
        .take()
        .ok_or_else(|| "Failed to capture LSP stdin".to_string())?;
    let stdout = process
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture LSP stdout".to_string())?;

    Ok(LspTransport {
        process,
        stdin: Some(stdin),
        reader: Some(BufReader::new(stdout)),
    })
}

fn send_request_sync(
    stdin: &mut ChildStdin,
    reader: &mut BufReader<std::process::ChildStdout>,
    method: &str,
    params: Option<Value>,
) -> Result<Value, String> {
    let id = next_id();
    let request = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });

    let body = serde_json::to_string(&request).map_err(|e| format!("Serialize error: {}", e))?;
    let framed = format_lsp_message(&body);
    stdin
        .write_all(&framed)
        .map_err(|e| format!("Write to LSP stdin failed: {}", e))?;
    stdin
        .flush()
        .map_err(|e| format!("Flush LSP stdin failed: {}", e))?;

    loop {
        let msg = read_message_sync(reader)?;
        let parsed: Value = serde_json::from_str(&msg.body)
            .map_err(|e| format!("Parse LSP response error: {}", e))?;

        if let Some(resp_id) = parsed.get("id").and_then(|v| v.as_u64()) {
            if resp_id == id {
                if let Some(err) = parsed.get("error") {
                    return Err(format!("LSP error: {}", err));
                }
                return Ok(parsed.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }
}

fn send_notification_sync(
    stdin: &mut ChildStdin,
    method: &str,
    params: Option<Value>,
) -> Result<(), String> {
    let notification = serde_json::json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
    });

    let body = serde_json::to_string(&notification).map_err(|e| format!("Serialize error: {}", e))?;
    let framed = format_lsp_message(&body);
    stdin
        .write_all(&framed)
        .map_err(|e| format!("Write LSP notification failed: {}", e))?;
    stdin
        .flush()
        .map_err(|e| format!("Flush LSP notification failed: {}", e))?;
    Ok(())
}

fn read_message_sync(
    reader: &mut BufReader<std::process::ChildStdout>,
) -> Result<crate::lsp::protocol::LspMessage, String> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|e| format!("Read LSP header error: {}", e))?;

        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some(val) = trimmed.strip_prefix("Content-Length: ") {
            content_length = val.trim().parse::<usize>().ok();
        }
    }

    let len = content_length.ok_or_else(|| "Missing Content-Length in LSP response".to_string())?;

    let mut body = vec![0u8; len];
    reader
        .read_exact(&mut body)
        .map_err(|e| format!("Read LSP body error: {}", e))?;

    let body_str = String::from_utf8(body)
        .map_err(|e| format!("Invalid UTF-8 in LSP response: {}", e))?;

    Ok(crate::lsp::protocol::LspMessage {
        content_length: len,
        body: body_str,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A mock LSP server that completes initialization and then hangs forever on
    /// the first real request, proving the request timeout kills it.
    #[tokio::test]
    #[ignore = "environment-dependent: requires a working python3 and stable stdio timing; run explicitly with --ignored"]
    async fn lsp_async_timeout() {
        let script = r#"
import sys, json

def send(msg):
    body = json.dumps(msg).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(body)}\r\n\r\n".encode("ascii"))
    sys.stdout.buffer.write(body)
    sys.stdout.buffer.flush()

def read():
    line = sys.stdin.buffer.readline()
    if not line:
        return None
    length = None
    while line.strip():
        if line.lower().startswith(b"content-length:"):
            length = int(line.decode("ascii").split(":", 1)[1].strip())
        line = sys.stdin.buffer.readline()
    if length is None:
        return None
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))

while True:
    req = read()
    if req is None:
        break
    req_id = req.get("id")
    method = req.get("method", "")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"capabilities": {}}})
    elif method == "initialized":
        pass  # notification, no response
    elif method == "shutdown":
        send({"jsonrpc": "2.0", "id": req_id, "result": None})
    else:
        # Hang forever on any real request to exercise the timeout.
        while True:
            import time
            time.sleep(3600)
"#;

        let tmp = tempfile::tempdir().unwrap();
        let mock = tmp.path().join("mock-lsp.py");
        std::fs::write(&mock, script).unwrap();

        let workspace = tmp.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();

        let command = mock.to_string_lossy().to_string();
        let mut transport = LspTransport::spawn("python3", &[command], workspace.to_str().unwrap())
            .await
            .expect("spawn mock LSP server");

        let start = std::time::Instant::now();
        let result = transport.send_request("textDocument/hover", None).await;
        let elapsed = start.elapsed();

        assert!(
            result.is_err() && result.unwrap_err().contains("timed out"),
            "expected a timeout error"
        );
        assert!(
            elapsed < Duration::from_secs(15),
            "request should return quickly on timeout, got {:?}",
            elapsed
        );
    }
}
