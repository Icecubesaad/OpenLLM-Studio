use crate::lsp::protocol::{
    LspLocation, LspPosition, LspSymbolInfo, LspTextDocumentIdentifier,
    LspTextDocumentPositionParams, LspWorkspaceSymbolParams,
};
use crate::lsp::transport::{to_file_uri, LspTransport};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspDefinitionResult {
    pub uri: String,
    pub range: LspDefinitionRange,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspDefinitionRange {
    pub start_line: u32,
    pub start_char: u32,
    pub end_line: u32,
    pub end_char: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspReferenceItem {
    pub uri: String,
    pub range: LspDefinitionRange,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspSymbolItem {
    pub name: String,
    pub kind: u32,
    pub detail: Option<String>,
    pub container_name: Option<String>,
    pub uri: String,
    pub range: LspDefinitionRange,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspHoverResult {
    pub contents: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspLanguageInfo {
    pub language: String,
    pub server_command: String,
    pub server_args: Vec<String>,
}

struct LspInstance {
    _root: String,
    transport: Mutex<LspTransport>,
    language: String,
}

pub struct LspManager {
    instances: Mutex<HashMap<String, Arc<LspInstance>>>,
}

impl LspManager {
    pub fn new() -> Self {
        Self {
            instances: Mutex::new(HashMap::new()),
        }
    }

    /// Detect the language and LSP server for a file path.
    pub fn detect_language(file_path: &str) -> LspLanguageInfo {
        let path = Path::new(file_path);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();

        match ext.as_str() {
            "ts" | "tsx" | "js" | "jsx" => LspLanguageInfo {
                language: if matches!(ext.as_str(), "ts" | "tsx") {
                    "typescript".to_string()
                } else {
                    "javascript".to_string()
                },
                server_command: "npx".to_string(),
                server_args: vec![
                    "-y".to_string(),
                    "typescript-language-server".to_string(),
                    "--stdio".to_string(),
                ],
            },
            "py" => LspLanguageInfo {
                language: "python".to_string(),
                server_command: "pylsp".to_string(),
                server_args: vec![],
            },
            "rs" => LspLanguageInfo {
                language: "rust".to_string(),
                server_command: "rust-analyzer".to_string(),
                server_args: vec![],
            },
            "go" => LspLanguageInfo {
                language: "go".to_string(),
                server_command: "gopls".to_string(),
                server_args: vec![],
            },
            _ => LspLanguageInfo {
                language: "plaintext".to_string(),
                server_command: String::new(),
                server_args: vec![],
            },
        }
    }

    fn key(workspace_root: &str, language: &str) -> String {
        format!("{}|{}", workspace_root, language)
    }

    /// Ensure a server is running for the given file and return its instance.
    /// Also re-opens the file with current content so LSP queries operate on fresh data.
    async fn ensure_server(
        &self,
        workspace_root: &str,
        file_path: &str,
    ) -> Result<Arc<LspInstance>, String> {
        let info = Self::detect_language(file_path);
        if info.server_command.is_empty() {
            return Err(format!("No LSP server available for: {}", file_path));
        }

        let key = Self::key(workspace_root, &info.language);
        let mut instances = self.instances.lock().await;

        let uri = to_file_uri(file_path);

        if !instances.contains_key(&key) {
            let mut transport = LspTransport::spawn(
                &info.server_command,
                &info.server_args,
                workspace_root,
            )
            .await?;

            if let Ok(content) = tokio::fs::read_to_string(file_path).await {
                let _ = transport.did_open(&uri, &info.language, &content).await;
            }

            let instance = Arc::new(LspInstance {
                _root: workspace_root.to_string(),
                transport: Mutex::new(transport),
                language: info.language.clone(),
            });
            instances.insert(key.clone(), instance.clone());
            Ok(instance)
        } else {
            let instance = instances
                .get(&key)
                .cloned()
                .ok_or_else(|| "LSP server not found after start".to_string())?;
            let mut transport = instance.transport.lock().await;
            if let Ok(content) = tokio::fs::read_to_string(file_path).await {
                let _ = transport.did_change(&uri, 0, &content).await;
            }
            drop(transport);
            Ok(instance)
        }
    }

    /// Start an LSP server explicitly (e.g., from a Tauri command)
    pub async fn start_server(
        &self,
        workspace_root: &str,
        file_path: &str,
    ) -> Result<String, String> {
        tokio::time::timeout(
            Duration::from_secs(30),
            async {
                let instance = self.ensure_server(workspace_root, file_path).await?;
                Ok(instance.language.clone())
            },
        )
        .await
        .map_err(|_| "LSP server startup timed out after 30s".to_string())?
    }

    /// Stop an LSP server
    pub async fn stop_server(&self, workspace_root: &str, language: &str) -> Result<(), String> {
        let key = Self::key(workspace_root, language);
        let mut instances = self.instances.lock().await;

        if let Some(instance) = instances.remove(&key) {
            let mut transport = instance.transport.lock().await;
            transport.shutdown();
        }
        Ok(())
    }

    /// Go to definition
    pub async fn go_to_definition(
        &self,
        workspace_root: &str,
        file_path: &str,
        line: u32,
        character: u32,
    ) -> Result<Vec<LspDefinitionResult>, String> {
        tokio::time::timeout(
            Duration::from_secs(10),
            async {
                let instance = self.ensure_server(workspace_root, file_path).await?;
                let mut transport = instance.transport.lock().await;
                let uri = to_file_uri(file_path);
                let params = LspTextDocumentPositionParams {
                    textDocument: LspTextDocumentIdentifier { uri: uri.clone() },
                    position: LspPosition { line, character },
                };
                let result = transport
                    .send_request(
                        "textDocument/definition",
                        Some(
                            serde_json::to_value(&params)
                                .map_err(|e| format!("Serialize error: {}", e))?,
                        ),
                    )
                    .await?;
                Self::parse_locations(result)
            },
        )
        .await
        .map_err(|_| "LSP go-to-definition timed out after 10s".to_string())?
    }

    /// Find references
    pub async fn find_references(
        &self,
        workspace_root: &str,
        file_path: &str,
        line: u32,
        character: u32,
    ) -> Result<Vec<LspReferenceItem>, String> {
        tokio::time::timeout(
            Duration::from_secs(10),
            async {
                let instance = self.ensure_server(workspace_root, file_path).await?;
                let mut transport = instance.transport.lock().await;
                let uri = to_file_uri(file_path);
                let params = serde_json::json!({
                    "textDocument": { "uri": uri },
                    "position": { "line": line, "character": character },
                    "context": { "includeDeclaration": true },
                });
                let result = transport
                    .send_request("textDocument/references", Some(params))
                    .await?;
                let locations = Self::parse_locations(result)?;
                Ok(locations
                    .into_iter()
                    .map(|l| LspReferenceItem {
                        uri: l.uri,
                        range: l.range,
                    })
                    .collect())
            },
        )
        .await
        .map_err(|_| "LSP find-references timed out after 10s".to_string())?
    }

    /// Hover
    pub async fn hover(
        &self,
        workspace_root: &str,
        file_path: &str,
        line: u32,
        character: u32,
    ) -> Result<LspHoverResult, String> {
        tokio::time::timeout(
            Duration::from_secs(10),
            async {
                let instance = self.ensure_server(workspace_root, file_path).await?;
                let mut transport = instance.transport.lock().await;
                let uri = to_file_uri(file_path);
                let params = LspTextDocumentPositionParams {
                    textDocument: LspTextDocumentIdentifier { uri: uri.clone() },
                    position: LspPosition { line, character },
                };
                let result = transport
                    .send_request(
                        "textDocument/hover",
                        Some(
                            serde_json::to_value(&params)
                                .map_err(|e| format!("Serialize error: {}", e))?,
                        ),
                    )
                    .await?;

                let contents = result
                    .get("contents")
                    .or_else(|| result.as_object().map(|_| &result))
                    .cloned()
                    .unwrap_or(Value::Null);

                let text = Self::extract_hover_text(&contents);
                Ok(LspHoverResult { contents: text })
            },
        )
        .await
        .map_err(|_| "LSP hover timed out after 10s".to_string())?
    }

    fn extract_hover_text(contents: &Value) -> String {
        match contents {
            Value::String(s) => s.clone(),
            Value::Object(obj) => obj
                .get("value")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            Value::Array(arr) => arr
                .iter()
                .filter_map(|item| match item {
                    Value::String(s) => Some(s.clone()),
                    Value::Object(obj) => {
                        obj.get("value").and_then(|v| v.as_str()).map(|s| s.to_string())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        }
    }

    /// Document symbols
    pub async fn document_symbols(
        &self,
        workspace_root: &str,
        file_path: &str,
    ) -> Result<Vec<LspSymbolItem>, String> {
        tokio::time::timeout(
            Duration::from_secs(10),
            async {
                let instance = self.ensure_server(workspace_root, file_path).await?;
                let mut transport = instance.transport.lock().await;
                let uri = to_file_uri(file_path);
                let params = serde_json::json!({
                    "textDocument": { "uri": uri }
                });
                let result = transport
                    .send_request("textDocument/documentSymbol", Some(params))
                    .await?;
                Self::parse_symbols(result)
            },
        )
        .await
        .map_err(|_| "LSP document-symbols timed out after 10s".to_string())?
    }

    /// Workspace symbols
    pub async fn workspace_symbols(
        &self,
        workspace_root: &str,
        query: &str,
        file_path: &str,
    ) -> Result<Vec<LspSymbolItem>, String> {
        let query = query.to_string();
        tokio::time::timeout(
            Duration::from_secs(10),
            async {
                let instance = self.ensure_server(workspace_root, file_path).await?;
                let mut transport = instance.transport.lock().await;
                let params = LspWorkspaceSymbolParams {
                    query: query.clone(),
                };
                let result = transport
                    .send_request(
                        "workspace/symbol",
                        Some(
                            serde_json::to_value(&params)
                                .map_err(|e| format!("Serialize error: {}", e))?,
                        ),
                    )
                    .await?;
                Self::parse_symbols(result)
            },
        )
        .await
        .map_err(|_| "LSP workspace-symbols timed out after 10s".to_string())?
    }

    fn parse_locations(result: Value) -> Result<Vec<LspDefinitionResult>, String> {
        let locations: Vec<LspLocation> = match result {
            Value::Null => return Ok(Vec::new()),
            Value::Array(arr) => serde_json::from_value(Value::Array(arr))
                .map_err(|e| format!("Parse locations error: {}", e))?,
            Value::Object(_) => {
                let loc: LspLocation = serde_json::from_value(result)
                    .map_err(|e| format!("Parse location error: {}", e))?;
                vec![loc]
            }
            _ => return Ok(Vec::new()),
        };

        Ok(locations
            .into_iter()
            .map(|loc| LspDefinitionResult {
                uri: loc.uri,
                range: LspDefinitionRange {
                    start_line: loc.range.start.line,
                    start_char: loc.range.start.character,
                    end_line: loc.range.end.line,
                    end_char: loc.range.end.character,
                },
            })
            .collect())
    }

    fn parse_symbols(result: Value) -> Result<Vec<LspSymbolItem>, String> {
        let symbols: Vec<LspSymbolInfo> = match result {
            Value::Array(arr) => serde_json::from_value(Value::Array(arr))
                .map_err(|e| format!("Parse symbols error: {}", e))?,
            _ => return Ok(Vec::new()),
        };

        Ok(symbols
            .into_iter()
            .map(|s| LspSymbolItem {
                name: s.name,
                kind: s.kind,
                detail: s.detail,
                container_name: s.containerName,
                uri: s.location.uri,
                range: LspDefinitionRange {
                    start_line: s.location.range.start.line,
                    start_char: s.location.range.start.character,
                    end_line: s.location.range.end.line,
                    end_char: s.location.range.end.character,
                },
            })
            .collect())
    }
}
