pub mod commands;
pub mod config;
pub mod manager;
pub mod protocol;
pub mod transport;

pub use manager::decode_namespace_component;
pub use manager::namespace_tool_name;
pub use manager::split_namespaced_tool_name;
pub use manager::try_namespace_tool_name;
pub use manager::McpDiscoveredTool;
pub use manager::McpManager;
pub use manager::McpServerStatus;
pub use manager::McpStartFailure;
pub use manager::McpStartResult;
