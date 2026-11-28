use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Allow,
    Ask,
    Deny,
}

impl Permission {
    pub fn as_str(&self) -> &'static str {
        match self {
            Permission::Allow => "allow",
            Permission::Ask => "ask",
            Permission::Deny => "deny",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PermissionsFile {
    version: u32,
    tools: HashMap<String, String>,
}

fn permissions_path(workspace_root: &str) -> PathBuf {
    let root = PathBuf::from(workspace_root);
    root.join(".openllm").join("permissions.json")
}

fn safe_permissions_path(workspace_root: &str, create_dir: bool) -> Result<PathBuf, String> {
    let root = Path::new(workspace_root)
        .canonicalize()
        .map_err(|e| format!("Invalid workspace root: {}", e))?;
    let openllm = root.join(".openllm");
    match std::fs::symlink_metadata(&openllm) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            return Err(".openllm symlink is not allowed for permissions".to_string());
        }
        Ok(metadata) if !metadata.is_dir() => {
            return Err(".openllm is not a directory".to_string());
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && create_dir => {
            std::fs::create_dir(&openllm)
                .map_err(|e| format!("Failed to create .openllm directory: {}", e))?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(openllm.join("permissions.json"));
        }
        Err(error) => return Err(format!("Unable to inspect .openllm: {}", error)),
    }

    let path = openllm.join("permissions.json");
    if let Ok(metadata) = std::fs::symlink_metadata(&path) {
        if metadata.file_type().is_symlink() {
            return Err("permissions.json symlink is not allowed".to_string());
        }
        if !metadata.is_file() {
            return Err("permissions.json is not a regular file".to_string());
        }
    }
    Ok(path)
}

/// Default permission for a given tool name.
fn default_permission(tool_name: &str) -> &'static str {
    match tool_name {
        // Destructive / external-action tools default to ask
        "run_command" | "delete_path" | "rename_path" | "run_tests" | "apply_patch" | "webfetch" | "websearch" | "task" | "lsp" => "ask",
        // Everything else is allow by default
        _ => "allow",
    }
}

/// Load permissions from `<workspace>/.openllm/permissions.json`.
/// If the file doesn't exist, returns an empty map (caller should use defaults).
pub fn load_permissions(workspace_root: &str) -> Result<HashMap<String, String>, String> {
    let path = safe_permissions_path(workspace_root, false)?;
    if std::fs::symlink_metadata(&path).is_err() {
        return Ok(HashMap::new());
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read permissions file: {}", e))?;
    let parsed: PermissionsFile = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse permissions file: {}", e))?;
    Ok(parsed.tools)
}

/// Save a single tool permission to the file.
pub fn save_permission(
    workspace_root: &str,
    tool_name: String,
    permission: String,
) -> Result<(), String> {
    // Validate permission value
    match permission.as_str() {
        "allow" | "ask" | "deny" => {}
        _ => return Err(format!("Invalid permission value: {}. Must be allow, ask, or deny.", permission)),
    }

    let path = safe_permissions_path(workspace_root, true)?;

    // Load existing or start fresh
    let mut tools = if std::fs::symlink_metadata(&path).is_ok() {
        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read permissions file: {}", e))?;
        let parsed: PermissionsFile = serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse permissions file: {}", e))?;
        parsed.tools
    } else {
        HashMap::new()
    };

    tools.insert(tool_name, permission);

    let file = PermissionsFile {
        version: 1,
        tools,
    };

    let content = serde_json::to_string_pretty(&file)
        .map_err(|e| format!("Failed to serialize permissions: {}", e))?;
    // Write beside the destination and rename into place. This avoids a
    // partially-written policy file and never follows a pre-existing link.
    let parent = path.parent().ok_or("Invalid permissions path")?;
    let temp_path = parent.join(format!(".permissions-{}.tmp", uuid::Uuid::new_v4()));
    let mut temp = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .map_err(|e| format!("Failed to create permissions temp file: {}", e))?;
    if let Err(error) = temp.write_all(content.as_bytes()).and_then(|_| temp.sync_all()) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(format!("Failed to write permissions file: {}", error));
    }
    if let Err(error) = std::fs::rename(&temp_path, &path) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(format!("Failed to replace permissions file: {}", error));
    }
    Ok(())
}

/// Resolve the effective permission for a tool. Uses the stored permission if
/// set, otherwise falls back to the default.
pub fn effective_permission(
    tool_name: &str,
    stored: &HashMap<String, String>,
) -> Permission {
    let raw = stored
        .get(tool_name)
        .map(|s| s.as_str())
        .unwrap_or_else(|| default_permission(tool_name));
    match raw {
        "allow" => Permission::Allow,
        "deny" => Permission::Deny,
        _ => Permission::Ask,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_permissions() {
        assert_eq!(default_permission("read_file"), "allow");
        assert_eq!(default_permission("edit_file"), "allow");
        assert_eq!(default_permission("run_command"), "ask");
        assert_eq!(default_permission("delete_path"), "ask");
        assert_eq!(default_permission("apply_patch"), "ask");
    }

    #[test]
    fn test_effective_permission_defaults() {
        let empty = HashMap::new();
        assert_eq!(effective_permission("read_file", &empty), Permission::Allow);
        assert_eq!(effective_permission("run_command", &empty), Permission::Ask);
        assert_eq!(effective_permission("delete_path", &empty), Permission::Ask);
    }

    #[test]
    fn test_effective_permission_stored() {
        let mut stored = HashMap::new();
        stored.insert("read_file".to_string(), "deny".to_string());
        assert_eq!(effective_permission("read_file", &stored), Permission::Deny);
    }
}
