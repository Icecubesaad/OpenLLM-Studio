use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_NAMESPACE_COMPONENT_BYTES: usize = 128;
pub const MAX_NAMESPACE_LENGTH: usize = 256;

fn is_safe_namespace_char(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
}

/// Encode one component of the public MCP tool namespace. The readable form
/// is restricted to ASCII identifier characters; every other UTF-8 component
/// is escaped as bytes so separators, control characters, Unicode and path-like
/// names cannot alter the public namespace grammar.
pub fn encode_namespace_component(value: &str) -> String {
    if value.bytes().len() <= MAX_NAMESPACE_COMPONENT_BYTES
        && !value.is_empty()
        && !value.contains("__")
        && value.chars().all(is_safe_namespace_char)
    {
        value.to_string()
    } else {
        format!("~{}", hex::encode(value.as_bytes()))
    }
}

pub fn decode_namespace_component(value: &str) -> Result<String, String> {
    if value.is_empty() || value.len() > MAX_NAMESPACE_LENGTH {
        return Err("MCP namespace component is empty or too long".to_string());
    }
    let Some(encoded) = value.strip_prefix('~') else {
        if value.bytes().len() > MAX_NAMESPACE_COMPONENT_BYTES
            || value.contains("__")
            || !value.chars().all(is_safe_namespace_char)
        {
            return Err("MCP namespace component contains unsafe characters".to_string());
        }
        return Ok(value.to_string());
    };
    if encoded.is_empty() || encoded.len() % 2 != 0 {
        return Err("MCP namespace escape is empty".to_string());
    }
    let bytes = hex::decode(encoded).map_err(|_| "Invalid MCP namespace escape".to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_NAMESPACE_COMPONENT_BYTES {
        return Err("MCP namespace component is too long".to_string());
    }
    let decoded = String::from_utf8(bytes)
        .map_err(|_| "MCP namespace escape is not valid UTF-8".to_string())?;
    if encode_namespace_component(&decoded) != value {
        return Err("MCP namespace escape is not canonical".to_string());
    }
    Ok(decoded)
}

/// Split the exact public namespace into decoded server and tool components.
/// Components containing `__` are already escaped, so an additional separator
/// is malformed rather than ambiguous.
pub fn split_namespaced_tool_name(namespaced_name: &str) -> Result<(String, String), String> {
    let rest = namespaced_name
        .strip_prefix("mcp_")
        .ok_or_else(|| "MCP tool name must start with 'mcp_'".to_string())?;
    if namespaced_name.len() > MAX_NAMESPACE_LENGTH {
        return Err("MCP tool name is too long".to_string());
    }
    let separator = rest
        .find("__")
        .ok_or_else(|| "MCP tool name is missing its server/tool separator".to_string())?;
    let (server, tool) = rest.split_at(separator);
    let tool = &tool[2..];
    if server.is_empty() || tool.is_empty() || tool.contains("__") {
        return Err("MCP tool name contains an invalid namespace component".to_string());
    }
    Ok((
        decode_namespace_component(server)?,
        decode_namespace_component(tool)?,
    ))
}

/// JSON-RPC 2.0 request
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: u64,
    pub method: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

impl JsonRpcRequest {
    pub fn new(id: u64, method: &str, params: Option<Value>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            method: method.to_string(),
            params,
        }
    }
}

/// JSON-RPC 2.0 response
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

/// JSON-RPC 2.0 error
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

/// MCP tool definition returned by tools/list
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolDefinition {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub inputSchema: Value,
}

impl McpToolDefinition {
    pub fn to_openai_tool(&self, server_name: &str) -> Value {
        let ns_name = namespace_tool_name(server_name, &self.name);
        serde_json::json!({
            "type": "function",
            "function": {
                "name": ns_name,
                "description": self.description,
                "parameters": self.inputSchema,
            }
        })
    }
}

pub fn namespace_tool_name(server_name: &str, tool_name: &str) -> String {
    format!(
        "mcp_{}__{}",
        encode_namespace_component(server_name),
        encode_namespace_component(tool_name)
    )
}

/// Fallible namespace constructor used at trust boundaries. The infallible
/// helper remains for existing display-only callers, while discovery and
/// permission checks reject names that cannot fit the canonical grammar.
pub fn try_namespace_tool_name(server_name: &str, tool_name: &str) -> Result<String, String> {
    if server_name.is_empty() || tool_name.is_empty() {
        return Err("MCP namespace components cannot be empty".to_string());
    }
    if server_name.len() > MAX_NAMESPACE_COMPONENT_BYTES
        || tool_name.len() > MAX_NAMESPACE_COMPONENT_BYTES
    {
        return Err("MCP namespace component is too long".to_string());
    }
    let name = namespace_tool_name(server_name, tool_name);
    if name.len() > MAX_NAMESPACE_LENGTH {
        return Err("MCP tool namespace is too long".to_string());
    }
    // Round-trip here rather than trusting the encoder. This also protects
    // future changes to the encoding from creating ambiguous permission keys.
    if split_namespaced_tool_name(&name)? != (server_name.to_string(), tool_name.to_string()) {
        return Err("MCP tool namespace is not reversible".to_string());
    }
    Ok(name)
}

/// MCP initialize result
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpInitializeResult {
    pub protocolVersion: String,
    pub capabilities: McpCapabilities,
    pub serverInfo: McpServerInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpCapabilities {
    #[serde(default)]
    pub tools: Option<Value>,
    #[serde(default)]
    pub resources: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerInfo {
    pub name: String,
    pub version: String,
}

/// Result of tools/list
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolsResult {
    pub tools: Vec<McpToolDefinition>,
}

/// Parameters for tools/call
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolCallParams {
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

/// Result of tools/call
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolCallResult {
    pub content: Vec<McpContentItem>,
    #[serde(default)]
    pub isError: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum McpContentItem {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "resource")]
    Resource { resource: Value },
}

/// MCP notification (no response expected)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcNotification {
    pub jsonrpc: String,
    pub method: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

impl JsonRpcNotification {
    pub fn initialized() -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            method: "notifications/initialized".to_string(),
            params: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn namespace_round_trip_preserves_separator_and_escape_marker() {
        let cases = [
            ("github", "create_issue"),
            ("github__enterprise", "create~issue"),
            ("服务__prod", "工具~__读取"),
        ];
        for (server, tool) in cases {
            let namespaced = namespace_tool_name(server, tool);
            let decoded = split_namespaced_tool_name(&namespaced).unwrap();
            assert_eq!(decoded, (server.to_string(), tool.to_string()));
        }
    }

    #[test]
    fn malformed_namespace_is_rejected() {
        assert!(split_namespaced_tool_name("mcp_server__tool__extra").is_err());
        assert!(split_namespaced_tool_name("mcp_~zz__tool").is_err());
        assert!(split_namespaced_tool_name("mcp_server name__tool").is_err());
        assert!(split_namespaced_tool_name("mcp_~736572766572__tool").is_err());
    }

    #[test]
    fn unsafe_unicode_and_long_names_are_canonical_or_rejected() {
        let namespaced = try_namespace_tool_name("服务/production", "工具 name").unwrap();
        assert!(namespaced.contains('~'));
        assert_eq!(
            split_namespaced_tool_name(&namespaced).unwrap(),
            ("服务/production".to_string(), "工具 name".to_string())
        );
        assert!(
            try_namespace_tool_name(&"x".repeat(MAX_NAMESPACE_COMPONENT_BYTES + 1), "tool")
                .is_err()
        );
    }
}
