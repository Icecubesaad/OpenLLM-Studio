use serde::{Deserialize, Serialize};

/// LSP message with Content-Length header framing
#[derive(Debug)]
pub struct LspMessage {
    pub content_length: usize,
    pub body: String,
}

/// Parse an LSP message from raw bytes.
/// Returns the message and remaining bytes.
pub fn parse_lsp_message(data: &[u8]) -> Option<(LspMessage, &[u8])> {
    let text = std::str::from_utf8(data).ok()?;
    let header_end = text.find("\r\n\r\n")?;
    let header_part = &text[..header_end];
    let body_start = header_end + 4;

    let content_length = header_part
        .lines()
        .find_map(|line| {
            if let Some(val) = line.strip_prefix("Content-Length: ") {
                val.trim().parse::<usize>().ok()
            } else {
                None
            }
        })?;

    if data.len() < body_start + content_length {
        return None; // not enough data yet
    }

    let body = data[body_start..body_start + content_length].to_vec();
    let body_str = String::from_utf8(body).ok()?;

    let remaining = &data[body_start + content_length..];

    Some((
        LspMessage {
            content_length,
            body: body_str,
        },
        remaining,
    ))
}

/// Serialize an LSP message with Content-Length header
pub fn format_lsp_message(body: &str) -> Vec<u8> {
    format!("Content-Length: {}\r\n\r\n{}", body.len(), body).into_bytes()
}

// ─── LSP Request/Response types (minimal subset for our tools) ───

/// LSP Position
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspPosition {
    pub line: u32,
    pub character: u32,
}

/// LSP Range
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspRange {
    pub start: LspPosition,
    pub end: LspPosition,
}

/// LSP Location
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspLocation {
    pub uri: String,
    pub range: LspRange,
}

/// LSP Symbol Information
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspSymbolInfo {
    pub name: String,
    pub kind: u32,
    pub detail: Option<String>,
    #[serde(default)]
    pub containerName: Option<String>,
    pub location: LspLocation,
}

/// LSP Hover contents
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspHover {
    pub contents: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub range: Option<LspRange>,
}

/// LSP Text Document Identifier
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspTextDocumentIdentifier {
    pub uri: String,
}

/// LSP Text Document Position Params
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspTextDocumentPositionParams {
    pub textDocument: LspTextDocumentIdentifier,
    pub position: LspPosition,
}

/// Workspace symbol params
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspWorkspaceSymbolParams {
    pub query: String,
}

/// Result of textDocument/references
pub type LspReferenceResult = Vec<LspLocation>;

/// Result of textDocument/documentSymbol
pub type LspDocumentSymbolResult = Vec<LspSymbolInfo>;
